/**
 * Unstall background entry — the watchdog loop.
 *
 * MV3 realities that shape this file (see docs/design.md §2):
 *  - the service worker is killed after ~30 s idle, so nothing volatile
 *    survives and listeners must be registered synchronously;
 *  - `downloads.onChanged` does NOT fire on byte progress, so stall
 *    detection must be sampled on a heartbeat;
 *  - `alarms` is the only reliable periodic driver (Firefox floor: 1 min).
 *
 * The pipeline per tick: sample → decide (pure) → act (ladder) → persist.
 * Decisions are pure functions in src/core (unit-tested); this file owns
 * wiring, event translation and the persistence order.
 */

import { getSettings, saveSettings } from '../core/config';
import { backoffMs } from '../core/backoff';
import { applyBadge, computeBadge } from '../core/badge';
import { registerGiveUp, registerRecovery } from '../core/circuit';
import { decide } from '../core/detector';
import { browserDownloads } from '../core/downloads-api';
import { armTickAlarm, armWakeAlarm } from '../core/heartbeat';
import { performAction } from '../core/ladder';
import { logger } from '../core/log';
import { classifyInterrupt, filterRelevant, toView } from '../core/sampler';
import { markAttempt, markProgress, pruneMissing, seedTrack } from '../core/state';
import { collectStalled } from '../core/status';
import { loadState, readHeartbeat, saveState, writeHeartbeat } from '../core/storage';
import type { StatusReport, WatchdogState } from '../core/types';
import {
  MAX_ATTEMPTS,
  POLL_INTERVAL_MIN,
  TICK_ALARM_NAME,
  WAKE_ALARM_NAME,
} from '../core/constants';

const log = logger('background');

function trackedIdSet(state: WatchdogState): Set<number> {
  return new Set(Object.keys(state.downloads).map(Number));
}

export default defineBackground(() => {
  const api = browserDownloads;
  /** Re-entry guard: tick and wake alarms can overlap; ticks are not reentrant. */
  let ticking = false;

  // --- lifecycle -----------------------------------------------------------

  browser.runtime.onInstalled.addListener((details) => {
    void (async () => {
      await armTickAlarm();
      const version = browser.runtime.getManifest().version;
      if (details.reason === 'install') {
        await saveSettings(await getSettings()); // seed defaults
        log.info(`v${version} installed — watchdog armed`);
      } else {
        log.info(`updated to v${version}`);
      }
      void tick('install');
    })();
  });

  browser.runtime.onStartup.addListener(() => {
    void armTickAlarm().then(() => tick('startup'));
  });

  void armTickAlarm().then(() => tick('boot'));

  // --- events --------------------------------------------------------------

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === TICK_ALARM_NAME || alarm.name === WAKE_ALARM_NAME) {
      void tick(alarm.name === WAKE_ALARM_NAME ? 'wake' : 'alarm');
    }
  });

  browser.downloads.onCreated.addListener((item: any) => {
    void (async () => {
      try {
        const view = toView(item);
        if (view.state !== 'in_progress') return;
        const state = await loadState();
        if (!state.downloads[String(view.id)]) seedTrack(state, view, Date.now());
        await saveState(state);
      } catch (err) {
        log.error('onCreated failed', err);
      }
    })();
  });

  browser.downloads.onChanged.addListener((delta: any) => {
    void handleDelta(delta);
  });

  browser.downloads.onErased.addListener((id: number) => {
    void (async () => {
      try {
        const state = await loadState();
        if (state.downloads[String(id)]) {
          delete state.downloads[String(id)];
          await saveState(state);
        }
      } catch (err) {
        log.error('onErased failed', err);
      }
    })();
  });

  // --- popup bridge --------------------------------------------------------

  browser.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
    if (message?.type === 'unstall:status') {
      void statusReport().then(sendResponse, (err) => sendResponse({ error: String(err) }));
      return true; // async response
    }
    if (message?.type === 'unstall:toggle-enabled') {
      void (async () => {
        try {
          const settings = await getSettings();
          settings.enabled = !settings.enabled;
          await saveSettings(settings);
          void refreshBadge();
          sendResponse(await statusReport());
        } catch (err) {
          sendResponse({ error: String(err) });
        }
      })();
      return true;
    }
    return undefined;
  });

  // --- the watchdog tick ---------------------------------------------------

  async function tick(trigger: string): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      const now = Date.now();
      const settings = await getSettings();
      const state = await loadState();

      // Sample: in-progress downloads plus interrupted ones we track.
      const active = await api.search({ state: 'in_progress' });
      const interrupted = await api.search({ state: 'interrupted' });
      const relevant = filterRelevant(
        [...active, ...interrupted],
        trackedIdSet(state),
      );
      const live = new Map(relevant.map((item) => [item.id, item]));

      // Sync: start tracking anything new, forget anything gone.
      for (const item of relevant) {
        if (!state.downloads[String(item.id)]) seedTrack(state, item, now);
      }
      pruneMissing(state, new Set(live.keys()));

      if (!settings.enabled) {
        await applyBadge(null);
        await finish(state, now, true, 'paused');
        return;
      }
      if (navigator.onLine === false) {
        // Offline hold (D12): no attempts, no counting, no clock burning.
        await applyBadge(computeBadge(collectStalled(active, state, settings, now), true));
        await finish(state, now, true, 'offline');
        return;
      }

      let earliestWake = Number.POSITIVE_INFINITY;
      for (const item of relevant) {
        const tracked = state.downloads[String(item.id)];
        if (!tracked) continue;
        const verdict = decide({ tracked, item, settings, domains: state.domains, now });

        switch (verdict.kind) {
          case 'untracked':
            delete state.downloads[String(item.id)];
            log.debug(`#${item.id}: untracked (${verdict.why})`);
            break;

          case 'ignore':
            log.debug(`#${item.id}: ignore (${verdict.why})`);
            break;

          case 'progress': {
            const acted = tracked.attempts > 0 || tracked.lastAction !== undefined;
            const action = tracked.lastAction;
            markProgress(tracked, verdict.bytes, now);
            if (acted) {
              state.stats.recovered += 1;
              registerRecovery(state.domains, tracked.host);
              log.info(`#${item.id}: moving again after ${action} — recovered`);
            }
            break;
          }

          case 'waiting-stall':
            earliestWake = Math.min(earliestWake, now + verdict.msLeft);
            break;

          case 'waiting-backoff':
            earliestWake = Math.min(earliestWake, tracked.nextAttemptAt);
            break;

          case 'act': {
            const result = await performAction(verdict.action, tracked, item, api);
            markAttempt(
              tracked,
              verdict.action,
              now + backoffMs(tracked.attempts + 1, settings.debugBackoffScheduleSec),
            );
            state.stats.actions[verdict.action] += 1;
            if (verdict.action === 'restart' && result.newId !== undefined) {
              delete state.downloads[String(item.id)]; // replaced by a fresh id
            }
            const max = settings.debugMaxAttempts ?? settings.maxAttempts ?? MAX_ATTEMPTS;
            log.info(
              `#${item.id}: ${verdict.trigger} → ${verdict.action} ` +
                `(attempt ${tracked.attempts}/${max})` +
                (result.ok ? '' : ` — failed: ${result.error}`),
            );
            break;
          }

          case 'give-up': {
            tracked.givenUp = true;
            state.stats.givenUp += 1;
            registerGiveUp(state.domains, tracked.host, now);
            log.warn(
              `#${item.id}: attempts exhausted — giving up ` +
                `(host ${tracked.host}, circuit ${state.domains[tracked.host]?.count ?? 0})`,
            );
            break;
          }
        }
      }

      // Toolbar badge (D26): one glance at the icon says whether anything
      // needs attention; red once at least one download was given up.
      await applyBadge(computeBadge(collectStalled(active, state, settings, now), true));
      await finish(state, now, true);

      // If something is due before the next regular tick, wake up early.
      if (earliestWake < now + POLL_INTERVAL_MIN * 60_000) {
        await armWakeAlarm(Math.max(earliestWake, now + 1000));
      }
    } catch (err) {
      log.error(`tick (${trigger}) failed`, err);
      await writeHeartbeat(false, String(err));
    } finally {
      ticking = false;
    }
  }

  async function finish(
    state: WatchdogState,
    now: number,
    ok: boolean,
    note?: string,
  ): Promise<void> {
    state.updatedAt = now;
    await saveState(state);
    await writeHeartbeat(ok, note);
  }

  // --- download event translation -------------------------------------------

  /**
   * Translate browser deltas into watchdog bookkeeping. Pauses are the
   * tricky part: a pause we did not flag as ours is treated as the user's
   * (D18) — we would rather miss one system pause than fight a human.
   */
  async function handleDelta(delta: any): Promise<void> {
    try {
      const id = String(delta.id);

      if (delta.paused?.current === true) {
        const state = await loadState();
        const tracked = state.downloads[id];
        if (tracked && !tracked.wePaused) {
          tracked.pausedByUser = true;
          await saveState(state);
          log.debug(`#${id}: paused — treating as user action, hands off`);
        }
        return;
      }

      if (delta.paused?.current === false) {
        const state = await loadState();
        const tracked = state.downloads[id];
        if (tracked) {
          const ours = tracked.wePaused;
          tracked.wePaused = false;
          tracked.pausedByUser = false;
          // Fresh stall window either way: a resume means a request is live.
          tracked.lastProgressAt = Date.now();
          if (!ours) {
            // A human resumed it — their action is ground truth, full reset.
            tracked.attempts = 0;
            tracked.nextAttemptAt = 0;
          }
          await saveState(state);
        }
        return;
      }

      if (delta.state?.current === 'complete' || delta.exists?.current === false) {
        const state = await loadState();
        if (state.downloads[id]) {
          delete state.downloads[id];
          await saveState(state);
        }
        return;
      }

      if (delta.state?.current === 'interrupted') {
        // Reasons live on the item, not reliably in the delta — read fresh.
        const [item] = await api.search({ id: delta.id });
        const state = await loadState();
        const tracked = state.downloads[id];
        if (!tracked) return;
        const cls = classifyInterrupt(item?.reason ?? '');
        if (cls === 'user') {
          delete state.downloads[id];
          await saveState(state);
          return;
        }
        if (cls === 'recoverable') {
          // Keep attempts & backoff (D19): repeated interrupts must converge
          // to give-up, never loop. But give the new request a fresh stall
          // window, and clear any half-finished kick.
          tracked.lastProgressAt = Date.now();
          tracked.wePaused = false;
          await saveState(state);
        }
        // fatal: leave it — the next sample's verdict says "ignore", the
        // browser already surfaced the error to the user.
        return;
      }

      if (delta.state?.current === 'in_progress' && delta.state?.previous === 'interrupted') {
        // A retry took (ours or the user's). Attempts persist on purpose —
        // only actual byte progress resets the window.
        const state = await loadState();
        const tracked = state.downloads[id];
        if (tracked) {
          tracked.lastProgressAt = Date.now();
          tracked.wePaused = false;
          await saveState(state);
        }
      }
    } catch (err) {
      log.error('onChanged failed', err);
    }
  }

  // --- toolbar badge ---------------------------------------------------------

  /** Recompute the badge outside a tick (e.g. right after the popup toggle). */
  async function refreshBadge(): Promise<void> {
    try {
      const settings = await getSettings();
      if (!settings.enabled) {
        await applyBadge(null);
        return;
      }
      const state = await loadState();
      const live = await api.search({ state: 'in_progress' });
      await applyBadge(computeBadge(collectStalled(live, state, settings, Date.now()), true));
    } catch (err) {
      log.debug('badge refresh failed', err);
    }
  }

  // --- status for the popup --------------------------------------------------

  async function statusReport(): Promise<StatusReport> {
    const settings = await getSettings();
    const state = await loadState();
    const live = await api.search({ state: 'in_progress' });
    const now = Date.now();

    const stalled = collectStalled(live, state, settings, now);
    // Only the last few, so the popup stays calm.
    const shown = stalled.slice(0, 5);

    return {
      version: browser.runtime.getManifest().version,
      enabled: settings.enabled,
      heartbeat: await readHeartbeat(),
      watching: live.length,
      needsAttention: stalled.filter((s) => s.status !== 'paused-by-you').length,
      stalled: shown,
      stats: state.stats,
    };
  }
});
