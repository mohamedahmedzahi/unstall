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
import { buildDiagReport, clearDiagLog, diag, flushDiag } from '../core/diaglog';
import { browserDownloads } from '../core/downloads-api';
import { armTickAlarm, armWakeAlarm } from '../core/heartbeat';
import { performAction } from '../core/ladder';
import { logger } from '../core/log';
import { classifyInterrupt, filterRelevant, toView } from '../core/sampler';
import {
  amnesty,
  markAttempt,
  markProgress,
  pruneMissing,
  seedTrack,
} from '../core/state';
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

  /**
   * Ids of downloads OUR kick is currently pausing, in this SW life —
   * closes the D48 race where the paused-delta lands before the tick's
   * saveState and would be misattributed to the user (D18).
   */
  const ourPauses = new Set<number>();
  /**
   * Restart loop bound (D45): a replacement download inherits the attempt
   * count of the one it replaces, so a dead URL converges to give-up +
   * circuit breaker instead of restarting forever. Lost on SW death — then
   * only the circuit breaker bounds it, which is enough.
   */
  const restartHeirs = new Map<number, { attempts: number; host: string }>();

  diag('info', 'sw.start', { version: browser.runtime.getManifest().version });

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

  // R1 fast path (D46): if the SW happens to be alive when connectivity
  // flips, sweep immediately instead of waiting for the next alarm (≤1 min).
  // When the SW is dormant the alarm path still catches the transition on
  // the next tick — the event is an optimization, never a dependency.
  try {
    const sw = self as unknown as { addEventListener(type: string, cb: () => void): void };
    sw.addEventListener('online', () => void tick('net-online'));
    sw.addEventListener('offline', () => void tick('net-offline'));
  } catch {
    // Runtimes without worker-scope online/offline events — polling covers it.
  }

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
        if (!state.downloads[String(view.id)]) {
          const tracked = seedTrack(state, view, Date.now());
          // D45 restart inheritance: a replacement download starts with the
          // attempts its predecessor already spent, so restart loops converge.
          const heir = restartHeirs.get(view.id);
          if (heir) {
            tracked.attempts = heir.attempts;
            tracked.host = heir.host;
            restartHeirs.delete(view.id);
            diag('info', 'dl.restarted-seeded', { id: view.id, inheritedAttempts: heir.attempts });
          }
        }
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
    if (message?.type === 'unstall:diaglog') {
      void (async () => {
        try {
          const settings = await getSettings();
          const state = await loadState();
          await flushDiag(); // include everything logged so far
          sendResponse(
            await buildDiagReport(browser.runtime.getManifest().version, settings, state),
          );
        } catch (err) {
          sendResponse({ error: String(err) });
        }
      })();
      return true;
    }
    if (message?.type === 'unstall:diaglog-clear') {
      void clearDiagLog().then(
        () => sendResponse({ ok: true }),
        (err) => sendResponse({ error: String(err) }),
      );
      return true;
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

      // R1 (D46): connectivity transition detection. The persisted net
      // snapshot is what turns "we were offline, now we are not" into an
      // immediate, deliberate recovery sweep instead of business as usual.
      const online = navigator.onLine !== false;
      const net = state.net ?? { online: true, offlineSince: 0 };
      let sweeping = false;
      if (online && !net.online) {
        sweeping = true;
        net.online = true;
        diag('info', 'net.online', {
          wasOfflineMs: net.offlineSince ? now - net.offlineSince : 0,
        });
        net.offlineSince = 0;
      } else if (!online && net.online) {
        net.online = false;
        net.offlineSince = now;
        diag('info', 'net.offline', {});
      }
      state.net = net;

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
      if (!online) {
        // Offline hold (D12): no attempts, no counting, no clock burning.
        await applyBadge(computeBadge(collectStalled(active, state, settings, now), true));
        await finish(state, now, true, 'offline');
        return;
      }

      if (sweeping) {
        // Recovery sweep (D46): the network is back. Whatever stalled or
        // interrupted while WE were offline deserves a fresh ladder budget
        // — the hosts were never given a fair chance. The decide loop below
        // then acts immediately (stall windows matured during the outage).
        diag('info', 'sweep.begin', { relevant: relevant.length });
        for (const item of relevant) {
          const tracked = state.downloads[String(item.id)];
          if (!tracked || tracked.pausedByUser) continue; // D18 still rules
          if (item.state === 'interrupted' && classifyInterrupt(item.reason) !== 'recoverable') {
            continue;
          }
          amnesty(tracked);
          diag('info', 'sweep.amnesty', {
            id: item.id,
            host: tracked.host,
            state: item.state,
            reason: item.reason || undefined,
            canResume: item.canResume,
          });
        }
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
            diag('debug', 'dl.untracked', { id: item.id, why: verdict.why });
            break;

          case 'ignore':
            log.debug(`#${item.id}: ignore (${verdict.why})`);
            diag('debug', 'dl.ignore', { id: item.id, why: verdict.why });
            break;

          case 'progress': {
            const acted = tracked.attempts > 0 || tracked.lastAction !== undefined;
            const action = tracked.lastAction;
            markProgress(tracked, verdict.bytes, now);
            if (acted) {
              state.stats.recovered += 1;
              registerRecovery(state.domains, tracked.host);
              log.info(`#${item.id}: moving again after ${action} — recovered`);
              diag('info', 'dl.recovered', {
                id: item.id,
                host: tracked.host,
                after: action,
                bytes: verdict.bytes,
              });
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
            // D48: guard the kick window — deltas arriving between our
            // pause() and the state save must not be misattributed (D18).
            if (verdict.action === 'kick') ourPauses.add(item.id);
            const result = await performAction(verdict.action, tracked, item, api);
            if (verdict.action === 'kick') ourPauses.delete(item.id);
            markAttempt(
              tracked,
              verdict.action,
              now + backoffMs(tracked.attempts + 1, settings.debugBackoffScheduleSec),
              now,
            );
            state.stats.actions[verdict.action] += 1;
            // D45: a resume that actually errored (Chromium: "DownloadItem
            // .canResume must be true") is a dead end — mark it so the next
            // decision escalates to restart instead of repeating it.
            if (!result.ok && (verdict.action === 'resume' || verdict.action === 'kick')) {
              tracked.escalate = true;
            }
            if (verdict.action === 'kick') {
              // Persist wePaused before more deltas can race the save (D48).
              await saveState(state);
            }
            if (verdict.action === 'restart' && result.newId !== undefined) {
              // Inherit the spent attempts into the replacement (D45 loop bound).
              restartHeirs.set(result.newId, {
                attempts: tracked.attempts,
                host: tracked.host,
              });
              delete state.downloads[String(item.id)]; // replaced by a fresh id
              diag('info', 'dl.restarted', { id: item.id, newId: result.newId });
            }
            const max = settings.debugMaxAttempts ?? settings.maxAttempts ?? MAX_ATTEMPTS;
            log.info(
              `#${item.id}: ${verdict.trigger} → ${verdict.action} ` +
                `(attempt ${tracked.attempts}/${max})` +
                (result.ok ? '' : ` — failed: ${result.error}`),
            );
            diag(result.ok ? 'info' : 'warn', 'dl.act', {
              id: item.id,
              host: tracked.host,
              action: verdict.action,
              trigger: verdict.trigger,
              attempt: tracked.attempts,
              max,
              ok: result.ok,
              error: result.error?.slice(0, 300),
            });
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
            diag('warn', 'dl.giveup', {
              id: item.id,
              host: tracked.host,
              attempts: tracked.attempts,
              circuit: state.domains[tracked.host]?.count ?? 0,
            });
            break;
          }
        }
      }

      // Toolbar badge (D26): one glance at the icon says whether anything
      // needs attention; red once at least one download was given up.
      await applyBadge(computeBadge(collectStalled(active, state, settings, now), true));
      diag('debug', 'tick', {
        trigger,
        online,
        relevant: relevant.length,
        stalled: collectStalled(active, state, settings, now).length,
      });
      await finish(state, now, true);

      // If something is due before the next regular tick, wake up early.
      if (earliestWake < now + POLL_INTERVAL_MIN * 60_000) {
        await armWakeAlarm(Math.max(earliestWake, now + 1000));
      }
    } catch (err) {
      log.error(`tick (${trigger}) failed`, err);
      diag('error', 'tick.error', { trigger, error: String(err).slice(0, 300) });
      await writeHeartbeat(false, String(err));
    } finally {
      ticking = false;
      ourPauses.clear(); // kick windows never outlive their tick (D48)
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
    // Last reliable moment before idle-kill: make the diag ring durable (D47).
    await flushDiag();
  }

  // --- download event translation -------------------------------------------

  /**
   * Translate browser deltas into watchdog bookkeeping. Pauses are the
   * tricky part: a pause we did not flag as ours is treated as the user's
   * (D18) — we would rather miss one system pause than fight a human.
   * Deltas that arrive while one of OUR kicks is mid-flight are skipped
   * entirely (D48): the tick's own bookkeeping is authoritative there, and
   * a stale persisted `wePaused` must not mislabel our pause (or our
   * unpause as a human's attempt-resetting resume).
   */
  async function handleDelta(delta: any): Promise<void> {
    try {
      const id = String(delta.id);
      const numericId = Number(id);

      if (delta.paused?.current === true) {
        if (ourPauses.has(numericId)) {
          diag('debug', 'dl.paused-ours', { id: numericId });
          return; // mid-kick — the tick owns this state transition
        }
        const state = await loadState();
        const tracked = state.downloads[id];
        if (tracked && !tracked.wePaused) {
          tracked.pausedByUser = true;
          await saveState(state);
          log.debug(`#${id}: paused — treating as user action, hands off`);
          diag('info', 'dl.paused-user', { id: numericId, host: tracked.host });
        }
        return;
      }

      if (delta.paused?.current === false) {
        if (ourPauses.has(numericId)) {
          diag('debug', 'dl.resumed-ours', { id: numericId });
          return; // our kick finishing — the tick owns the bookkeeping
        }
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
          diag('info', 'dl.resumed', { id: numericId, by: ours ? 'unstall' : 'user' });
        }
        return;
      }

      if (delta.state?.current === 'complete' || delta.exists?.current === false) {
        const state = await loadState();
        if (state.downloads[id]) {
          delete state.downloads[id];
          await saveState(state);
          diag('info', 'dl.complete', { id: numericId });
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
        diag('info', 'dl.interrupted', {
          id: numericId,
          host: tracked.host,
          reason: item?.reason || undefined,
          canResume: item?.canResume,
          cls,
        });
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
          diag('info', 'dl.retry-took', { id: numericId, host: tracked.host });
        }
      }
    } catch (err) {
      log.error('onChanged failed', err);
      diag('error', 'delta.error', { id: delta?.id, error: String(err).slice(0, 300) });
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
