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

import { getSettings, normalizeHost, saveSettings, MAX_HOST_RULES } from '../core/config';
import { backoffMs } from '../core/backoff';
import { applyBadge, computeBadge } from '../core/badge';
import { registerGiveUp, registerRecovery } from '../core/circuit';
import { decide, interruptVerdict } from '../core/detector';
import type { LadderTrigger } from '../core/detector';
import { buildDiagReport, clearDiagLog, diag, flushDiag } from '../core/diaglog';
import { browserDownloads, incognitoAllowedNow, isFirefoxRuntime } from '../core/downloads-api';
import { armTickAlarm, armWakeAlarm } from '../core/heartbeat';
import { buildRestartOptions, CHROME_RESTART_CTX, performAction } from '../core/ladder';
import type { RestartCtx } from '../core/ladder';
import { logger } from '../core/log';
import { classifyInterrupt, filterRelevant, isOpaqueScheme, looksLikeHtml, toView } from '../core/sampler';
import {
  amnesty,
  applyClockJump,
  applyNetSuspect,
  fingerprintMatches,
  heirSeed,
  markAttempt,
  markProgress,
  planBootReconcile,
  reconcileMissing,
  seedTrack,
} from '../core/state';
import { collectStalled, pickProbeTarget } from '../core/status';
import { loadState, readHeartbeat, saveState, writeHeartbeat } from '../core/storage';
import type {
  DownloadItemView,
  LadderAction,
  Settings,
  StatusReport,
  TrackedDownload,
  WatchdogState,
} from '../core/types';
import {
  clockJumpMs,
  DIAGNOSTICS_FILENAME_PREFIX,
  INSTANT_CANCEL_MS,
  MAX_ATTEMPTS,
  NOTE_OFFLINE_SUSPECT,
  OFFLINE_WAKE_MS,
  POLL_INTERVAL_MIN,
  PRUNE_AFTER_MISS_TICKS,
  RECONNECT_SETTLE_MS,
  TICK_ALARM_NAME,
  WAKE_ALARM_NAME,
} from '../core/constants';

const log = logger('background');

function trackedIdSet(state: WatchdogState): Set<number> {
  return new Set(Object.keys(state.downloads).map(Number));
}

/**
 * Serialized state jobs (D51). The tick and every event handler run
 * load→mutate→save cycles on the whole state object; letting them
 * interleave means last-writer-wins on the save. The 2026-12-16 field log
 * caught a boot tick, a net transition and an interrupt delta all firing
 * within the same second — one promise chain, no interleaving, no lost
 * writes. Jobs carry their own error handling; the queue never poisons.
 */
let stateQueue: Promise<unknown> = Promise.resolve();
function enqueueStateJob(job: () => Promise<void>): Promise<void> {
  const run = stateQueue.then(job, job);
  stateQueue = run;
  return run.catch(() => undefined);
}

export default defineBackground(() => {
  const api = browserDownloads;
  /**
   * I-4/I-9 (v0.5.0): the Firefox-only restart capabilities (private-
   * window association, Referer header) are keyed off this build-time
   * fact, computed once per service-worker life.
   */
  const IS_FIREFOX = isFirefoxRuntime();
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
   * F8 (v0.3.6): entries also carry which URL rung created the heir and
   * whether the replaced download was HTML — the canary's context.
   */
  const restartHeirs = new Map<
    number,
    { attempts: number; host: string; rung: 'url' | 'final'; wasHtml: boolean }
  >();

  /** F10 (v0.3.6): sleep helper for the in-tick reconnect settle window. */
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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
      void enqueueStateJob(() => tick('install'));
    })();
  });

  browser.runtime.onStartup.addListener(() => {
    void armTickAlarm().then(() => enqueueStateJob(() => tick('startup')));
  });

  void armTickAlarm().then(() => enqueueStateJob(() => tick('boot')));

  // R1 fast path (D46): if the SW happens to be alive when connectivity
  // flips, sweep immediately instead of waiting for the next alarm (≤1 min).
  // When the SW is dormant the alarm path still catches the transition on
  // the next tick — the event is an optimization, never a dependency.
  try {
    const sw = self as unknown as { addEventListener(type: string, cb: () => void): void };
    sw.addEventListener('online', () => void enqueueStateJob(() => tick('net-online')));
    sw.addEventListener('offline', () => void enqueueStateJob(() => tick('net-offline')));
  } catch {
    // Runtimes without worker-scope online/offline events — polling covers it.
  }

  // --- events --------------------------------------------------------------

  // F19 (v0.4.0): named handlers so the boot-time listener assertion has
  // something to verify (and, in a hypothetical future regression,
  // something to re-attach). Registration stays synchronous in this same
  // callback — the audit's Round1#3 verification — the assert is the
  // regression guard that keeps it true.
  const onAlarm = (alarm: any) => {
    if (alarm.name === TICK_ALARM_NAME || alarm.name === WAKE_ALARM_NAME) {
      void enqueueStateJob(() =>
        tick(alarm.name === WAKE_ALARM_NAME ? 'wake' : 'alarm'),
      );
    }
  };

  const onCreated = (item: any) => {
    void enqueueStateJob(() => seedIfNew(item));
  };

  const onChanged = (delta: any) => {
    void enqueueStateJob(() => handleDelta(delta));
  };

  const onErased = (id: number) => {
    void enqueueStateJob(() => eraseTracked(id));
  };

  browser.alarms.onAlarm.addListener(onAlarm);
  browser.downloads.onCreated.addListener(onCreated);
  browser.downloads.onChanged.addListener(onChanged);
  browser.downloads.onErased.addListener(onErased);

  /**
   * F19 (v0.4.0): the listener-race regression guard. Normally a no-op —
   * the four handlers above are attached synchronously. It exists so a
   * future refactor that breaks that invariant fails LOUDLY (a diag error
   * + immediate re-attach) instead of silently dropping events, which is
   * exactly the class the audit verified we do not have (Round1#3).
   */
  function assertListeners(): void {
    const reattach: Array<() => void> = [];
    const missing: string[] = [];
    try {
      if (!browser.alarms.onAlarm.hasListener(onAlarm)) {
        missing.push('alarms.onAlarm');
        reattach.push(() => browser.alarms.onAlarm.addListener(onAlarm));
      }
      if (!browser.downloads.onCreated.hasListener(onCreated)) {
        missing.push('downloads.onCreated');
        reattach.push(() => browser.downloads.onCreated.addListener(onCreated));
      }
      if (!browser.downloads.onChanged.hasListener(onChanged)) {
        missing.push('downloads.onChanged');
        reattach.push(() => browser.downloads.onChanged.addListener(onChanged));
      }
      if (!browser.downloads.onErased.hasListener(onErased)) {
        missing.push('downloads.onErased');
        reattach.push(() => browser.downloads.onErased.addListener(onErased));
      }
    } catch {
      // A runtime without hasListener — nothing to assert, nothing to fix.
      return;
    }
    if (missing.length === 0) return;
    diag('error', 'boot.listeners', {
      missing: missing.join(','),
      note: 'reattaching now',
    });
    for (const attach of reattach) attach();
  }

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
    if (message?.type === 'unstall:probe-resume') {
      // F16 (v0.4.0): the A8 field test kit. One-shot diagnostic: attempt a
      // real resume() on a real interrupted download and report the
      // VERBATIM result — the error string is the payload (it verifies, in
      // the field, the exact scope of Chromium's resume restrictions —
      // 436887350 and the "Secure Enterprise Browser" note — so escalation
      // tuning stays fact-based). Purely diagnostic: no attempt counting,
      // no state mutation — only the diag entry and the response.
      void (async () => {
        try {
          const state = await loadState();
          const all = await api.search({ limit: 0, orderBy: ['-startTime'] });
          const id =
            typeof message.id === 'number' ? message.id : pickProbeTarget(all, state);
          if (id === undefined) {
            diag('info', 'dl.probe-resume', { note: 'no interrupted download to probe' });
            sendResponse({ ok: false, error: 'no-interrupted-download' });
            return;
          }
          let ok = true;
          let error: string | undefined;
          try {
            await api.resume(id);
          } catch (err) {
            ok = false;
            error = String(err);
          }
          diag(ok ? 'info' : 'warn', 'dl.probe-resume', {
            id,
            ok,
            error: error?.slice(0, 300),
          });
          sendResponse({ ok, id, error });
        } catch (err) {
          sendResponse({ error: String(err) });
        }
      })();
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
    if (message?.type === 'unstall:force-restart') {
      // I-11 (v0.7.0): the size-capped download's manual escape hatch.
      // The user's explicit click overrides the cap ONCE — through the
      // exact rails the tick uses (applyVerdict: budget, heir bookkeeping,
      // stats, diag), so an override is indistinguishable from a ladder
      // restart everywhere except the note.
      void (async () => {
        try {
          const id = Number(message.id);
          if (!Number.isInteger(id)) {
            sendResponse({ ok: false, error: 'bad-id' });
            return;
          }
          const [item] = await api.search({ id });
          const state = await loadState();
          const tracked = state.downloads[String(id)];
          if (!item || !tracked) {
            sendResponse({ ok: false, error: 'not-found' });
            return;
          }
          tracked.handsOff = undefined;
          tracked.givenUp = false;
          const settings = await getSettings();
          await applyVerdict(state, tracked, item, 'restart', 'interrupted', settings, Date.now());
          await saveState(state);
          diag('info', 'dl.force-restart', {
            id,
            host: tracked.host,
            note: 'user-initiated (size-cap override)',
          });
          sendResponse({ ok: true, id });
        } catch (err) {
          sendResponse({ error: String(err) });
        }
      })();
      return true;
    }
    if (message?.type === 'unstall:block-host') {
      // I-14 (v0.8.0): the attention list's per-host opt-out. The host
      // joins the blocked list; from the next tick on, its downloads are
      // not tracked, not listed and never acted on (the options page
      // manages the list afterwards).
      void (async () => {
        try {
          const host = normalizeHost(typeof message.host === 'string' ? message.host : '');
          if (!host) {
            sendResponse({ ok: false, error: 'bad-host' });
            return;
          }
          const settings = await getSettings();
          const rules = settings.domainBlocked ?? [];
          let blocked = rules;
          if (!rules.includes(host)) {
            blocked = [...rules, host].slice(0, MAX_HOST_RULES);
            settings.domainBlocked = blocked;
            await saveSettings(settings);
          }
          diag('info', 'rules.blocked', {
            host,
            count: blocked.length,
            note: 'popup action',
          });
          void refreshBadge();
          sendResponse({ ok: true, host });
        } catch (err) {
          sendResponse({ error: String(err) });
        }
      })();
      return true;
    }
    return undefined;
  });

  // --- I-15 (v0.8.0): keyboard shortcuts -----------------------------------

  /**
   * The `commands` manifest key is declarative — no permission, and users
   * can remap both shortcuts in the browser's own extension settings.
   * _execute_action/_execute_browser_action opens the popup natively; the
   * only command we handle is the watchdog toggle. It runs the exact same
   * rails as the popup's toggle switch, with one addition: visible badge
   * feedback, because a shortcut that silently disables the watchdog would
   * look like breakage hours later.
   */
  browser.commands.onCommand.addListener((command: string) => {
    if (command !== 'toggle-watchdog') return;
    void (async () => {
      try {
        const settings = await getSettings();
        settings.enabled = !settings.enabled;
        await saveSettings(settings);
        log.info(`watchdog ${settings.enabled ? 'resumed' : 'paused'} (keyboard shortcut)`);
        diag('info', 'command.toggle', { enabled: settings.enabled });
        if (settings.enabled) {
          // A short 'on' flash, then the honest recomputed state (the SW
          // outlives this timer by far — the 30 s idle budget restarts on
          // the event). Pausing needs no flash: the badge vanishing IS
          // the off state (D26).
          await applyBadge({ text: 'on', color: 'amber' });
          setTimeout(() => void refreshBadge(), 2500);
        } else {
          await refreshBadge();
        }
      } catch (err) {
        log.error('toggle-watchdog command failed', err);
      }
    })();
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
        net.onlineSince = now; // F10: the settle window anchors here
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

      // I-6 (v0.5.0): the stuck-false guard. After OFFLINE_SUSPECT_MS of
      // continuous "offline" with downloads still tracked, navigator.onLine
      // is more likely lying (VPN/virtual-adapter machines: Chromium
      // 338514113, 586850604) than the network being down for good — stop
      // holding and let the ladder work; the popup gets the suspect note.
      if (applyNetSuspect(net, online, Object.keys(state.downloads).length, now)) {
        diag('warn', 'net.offline-suspect', {
          heldMs: now - net.offlineSince,
          note: 'ignoring the offline signal — retries continue',
        });
      }

      // Sample (F1, v0.3.5): ONE unfiltered snapshot. The 2026-12-17 log
      // proved the state-filtered searches can under-report — a tracked
      // interrupted download vanished from both queries while search({id})
      // still found it seconds later. The snapshot that drives every
      // decision is now a single complete query with explicit limit and
      // order; all state classification happens client-side in
      // filterRelevant.
      const all = await api.search({ limit: 0, orderBy: ['-startTime'] });
      const relevant = filterRelevant(all, trackedIdSet(state));
      const live = new Map(relevant.map((item) => [item.id, item]));

      // F6: the decider for the next field log. Raw per-tick counts make a
      // search under-report (ip+int < tracked) visible at a glance, and
      // separate it from a state flicker or a lost erase event.
      diag('debug', 'tick.sample', {
        trigger,
        all: all.length,
        ip: all.filter((i) => i.state === 'in_progress').length,
        int: all.filter((i) => i.state === 'interrupted').length,
        done: all.filter((i) => i.state === 'complete').length,
        tracked: Object.keys(state.downloads).length,
        relevant: relevant.length,
      });

      // F11 (v0.3.6): clock jump (OS sleep / lid close). Alarms do not fire
      // while the machine sleeps — the first wake tick sees the whole gap
      // at once. Stall windows are rebased so sleep time is never mistaken
      // for a stall (the short-lid-close hole: 120 s asleep > 90 s stall
      // window → false kick on a healthy download), and the acts of this
      // tick hold for the reconnect settle window below — a just-woken
      // network is as hostile as a just-reconnected one. Threshold ≤ the
      // stall window per the audit invariant; the sweep itself still runs
      // (amnesty is exactly what post-sleep items need) — only its acting
      // waits out the settle, replacing the plan's "skip the sweep once"
      // with something that cannot strand the D46 recovery.
      const jumpGapMs = applyClockJump(state, live, now, clockJumpMs(settings.stallAfterSec));
      const clockJumped = jumpGapMs !== null;
      if (clockJumped) {
        diag('warn', 'clock.jump', { gapMs: jumpGapMs, note: 'stall windows rebased' });
      }

      // Sync: start tracking anything new, forget anything gone. An
      // interrupted newcomer is an ADOPTION (D50) — it failed while we
      // weren't watching (state race, SW-death gap, reload) and deserves
      // the same ladder as anything else.
      // F14 (v0.4.0): the composite fingerprint. The docs promise ids are
      // persistent across sessions; this is the free defense that turns
      // that promise into a verified fact — an id that resolves to a
      // DIFFERENT download re-seeds fresh bookkeeping instead of trusting
      // counters earned by some other file.
      for (const item of relevant) {
        const existing = state.downloads[String(item.id)];
        if (existing && !fingerprintMatches(existing, item)) {
          delete state.downloads[String(item.id)];
          diag('warn', 'dl.fingerprint-reseed', {
            id: item.id,
            host: existing.host,
            note: 'id resolved to a different download — bookkeeping re-seeded',
          });
        }
        if (!state.downloads[String(item.id)]) {
          // I-14 (v0.8.0): a blocked host is never managed — never even
          // start tracking it (no attention, no bookkeeping, no ladder).
          if ((settings.domainBlocked ?? []).includes(item.host)) continue;
          const tracked = seedTrack(state, item, now);
          if (item.state === 'interrupted') {
            diag('info', 'dl.adopted', {
              id: item.id,
              host: tracked.host,
              reason: item.reason || undefined,
              canResume: item.canResume,
            });
          }
        }
      }

      // F19 (v0.4.0): boot reconciliation pass. A persisted wePaused flag
      // means OUR kick was mid-flight when the SW died — the pause half
      // landed, the resume half never did. D48's rescue handles it after
      // 10 min; the boot tick is the moment we KNOW the resume was lost,
      // so we finish those kicks now. The listener assertion rides the
      // same pass (the one moment per SW life where "are we actually wired
      // up" is worth verifying).
      if (trigger === 'boot' || trigger === 'startup' || trigger === 'install') {
        assertListeners();
        const resumeIds = planBootReconcile(state, live);
        for (const id of resumeIds) {
          try {
            await api.resume(id);
            diag('info', 'boot.reconcile', { id, resumed: true });
          } catch (err) {
            // Not paused anymore / already gone — the flag is cleared
            // either way; the ladder owns the item from here.
            diag('warn', 'boot.reconcile', {
              id,
              resumed: false,
              error: String(err).slice(0, 300),
            });
          }
        }
      }
      // F4 (v0.3.5): observe completions. The old state-filtered sample
      // never included 'complete', so a tracked download that finished was
      // silently pruned — no recovered stat, no log line. The onChanged
      // fast path is the primary detector; this pass is the tick backstop
      // that also credits the ladder's win.
      for (const item of all) {
        if (item.state !== 'complete') continue;
        const tracked = state.downloads[String(item.id)];
        if (tracked) creditCompletion(state, tracked, item);
      }

      // F2 (v0.3.5): the forget protocol — absent ids earn a miss tick;
      // PRUNE_AFTER_MISS_TICKS consecutive misses plus a failed by-ID
      // probe means gone. Probe hits rejoin this tick's relevant set, so
      // the under-reporting the 2026-12-17 log caught can never strand a
      // download again.
      const reconcile = await reconcileMissing(
        state,
        new Set(live.keys()),
        async (id) => {
          const [item] = await api.search({ id });
          return item;
        },
        fingerprintMatches, // F14: probe hits must still be OUR download
      );
      for (const id of reconcile.forgotten) {
        diag('warn', 'dl.forgot', {
          id,
          misses: PRUNE_AFTER_MISS_TICKS,
          note: 'probe confirmed gone',
        });
      }
      for (const id of reconcile.mismatched) {
        // F14 (v0.4.0): the probe found a DIFFERENT download under a tracked
        // id — the stale bookkeeping is already dropped; re-seed now so the
        // decide loop below can act on it this very tick (adoption rules
        // would otherwise hide an old-but-different interrupted item).
        const item = reconcile.found.find((found) => found.id === id);
        if (item && (item.state === 'in_progress' || item.state === 'interrupted')) {
          const fresh = seedTrack(state, item, now);
          diag('warn', 'dl.fingerprint-reseed', {
            id,
            host: fresh.host,
            note: 'probe found a different download under this id',
          });
        }
      }
      for (const item of reconcile.found) {
        const tracked = state.downloads[String(item.id)];
        if (item.state === 'complete' && tracked) {
          creditCompletion(state, tracked, item);
          continue;
        }
        if (
          !live.has(item.id) &&
          (item.state === 'in_progress' || item.state === 'interrupted')
        ) {
          relevant.push(item);
          live.set(item.id, item);
        }
        diag('warn', 'dl.probe-found', {
          id: item.id,
          state: item.state,
          note: 'snapshot missed it; by-ID probe found it',
        });
      }

      if (!settings.enabled) {
        await applyBadge(null);
        await finish(state, now, true, 'paused');
        diag('debug', 'tick', { trigger, online, relevant: relevant.length, note: 'paused' });
        return;
      }
      if (!online && !net.suspect) {
        // Offline hold (D12): no attempts, no counting, no clock burning.
        // (I-6: a stuck-false signal stops reaching here once suspect.)
        await applyBadge(
          computeBadge(collectStalled(relevant, state, settings, now), true, settings.quietBadge === true),
        );
        await finish(state, now, true, 'offline-hold');
        // F5 (v0.3.5): while offline with anything tracked, keep a ~30 s
        // alarm chain running — net-online events do not wake a dormant
        // worker, so this chain is what collapses the reconnect gap from
        // "next regular tick (≤60 s)" to ~30 s. It stops itself once the
        // last tracked download is gone.
        if (Object.keys(state.downloads).length > 0) {
          await armWakeAlarm(now + OFFLINE_WAKE_MS);
        }
        diag('debug', 'tick', { trigger, online, relevant: relevant.length, note: 'offline-hold' });
        return;
      }

      if (sweeping) {
        // Recovery sweep (D46): the network is back. F3 (v0.3.5): the sweep
        // no longer trusts the bulk snapshot for what to revive — it probes
        // every tracked id by ID (the call that kept working in the
        // 2026-12-17 log while the list query under-reported) and merges
        // whatever it finds into this tick's relevant set before the
        // amnesty pass. Whatever stalled or interrupted while WE were
        // offline deserves a fresh ladder budget — the hosts were never
        // given a fair chance. The decide loop below then acts immediately
        // (stall windows matured during the outage).
        for (const key of Object.keys(state.downloads)) {
          const id = Number(key);
          if (live.has(id)) continue;
          const [item] = await api.search({ id });
          if (!item) continue;
          if (item.state === 'complete') {
            const tracked = state.downloads[String(id)];
            if (tracked) creditCompletion(state, tracked, item);
            continue;
          }
          if (item.state !== 'in_progress' && item.state !== 'interrupted') continue;
          // F14 (v0.4.0): the sweep's probe gets the same fingerprint
          // validation as the forget protocol — a hit under a tracked id
          // that is no longer OUR download re-seeds instead of amnestying
          // stale counters onto a stranger.
          const tracked = state.downloads[String(id)];
          if (tracked && !fingerprintMatches(tracked, item)) {
            delete state.downloads[String(id)];
            const fresh = seedTrack(state, item, now);
            diag('warn', 'dl.fingerprint-reseed', {
              id,
              host: fresh.host,
              note: 'sweep probe found a different download under this id',
            });
          }
          relevant.push(item);
          live.set(item.id, item);
          diag('warn', 'sweep.probe-found', { id, state: item.state });
        }
        diag('info', 'sweep.begin', {
          relevant: relevant.length,
          tracked: Object.keys(state.downloads).length,
        });
        for (const item of relevant) {
          const tracked = state.downloads[String(item.id)];
          if (!tracked || tracked.pausedByUser) continue; // D18 still rules
          if (
            item.state === 'interrupted' &&
            classifyInterrupt(item.reason, tracked.heir !== undefined) !== 'recoverable'
          ) {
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

      // F10 (v0.3.6): the reconnect settle window. The first seconds after
      // the network returns (or the machine wakes) are hostile — DHCP/DNS
      // still settling, captive portals redirecting, half-open sockets
      // dying. An act fired into that window re-interrupts with
      // NETWORK_CHANGED and burns budget. We sleep the remainder (≤2 s,
      // inside a live SW — well under any idle-kill budget) and this same
      // tick then acts on a settled network. When the SW was dormant and
      // the transition tick runs late, the window is long past and no
      // sleep happens.
      if (sweeping || clockJumped) {
        const anchor = sweeping ? (net.onlineSince ?? now) : now;
        const elapsed = now - anchor;
        if (elapsed < RECONNECT_SETTLE_MS) {
          const waitMs = RECONNECT_SETTLE_MS - elapsed;
          diag('info', 'net.settle', { trigger, waitMs });
          await sleep(waitMs);
        }
      }

      let earliestWake = Number.POSITIVE_INFINITY;
      for (const item of relevant) {
        const tracked = state.downloads[String(item.id)];
        if (!tracked) continue;

        // F8 (v0.3.6): the HTML canary. A restart heir that turns out to be
        // an HTML document, while the download it replaced was not one,
        // means the server answered our extension-context request with a
        // login/error page — the bytes being saved are not the file.
        // Cancel, advance to the alternate URL rung (once), else hands-off.
        if (
          tracked.heir &&
          !tracked.heir.wasHtml &&
          looksLikeHtml(item) &&
          item.state === 'in_progress'
        ) {
          await handleCanary(state, tracked, item, settings, now);
          continue;
        }

        // I-17: the Firefox 0-byte kick guard needs the build identity.
        const verdict = decide({
          tracked,
          item,
          settings,
          domains: state.domains,
          now,
          isFirefox: IS_FIREFOX,
        });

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
            // I-10 (v0.7.0): maintain the trickle-rate anchor — decide()
            // computed the verdict; the caller owns the mutation. A healthy
            // (or first-ever, or post-regression) window rolls to (now,
            // bytes); a trickle verdict leaves it frozen so the ladder's
            // attempt budget converges instead of being reset by the very
            // crawl it is judging.
            if (verdict.rollRateWindow) {
              tracked.rateWindowAt = now;
              tracked.rateWindowBytes = verdict.bytes;
            }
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
            await applyVerdict(state, tracked, item, verdict.action, verdict.trigger, settings, now);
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

          case 'hands-off': {
            // F9/F12 (v0.3.6): not a budget failure — Unstall structurally
            // cannot fix this one (renderer-scoped URL / policy block).
            // Same terminal semantics as give-up (no further attempts), but
            // surfaced with its reason instead of counted as exhaustion.
            tracked.givenUp = true;
            tracked.handsOff = verdict.reason;
            log.warn(`#${item.id}: hands-off (${verdict.reason}) — user action needed`);
            diag('warn', 'dl.hands-off', {
              id: item.id,
              host: tracked.host,
              reason: verdict.reason,
              attempts: tracked.attempts,
            });
            break;
          }
        }
      }

      // Toolbar badge (D26): one glance at the icon says whether anything
      // needs attention; red once at least one download was given up.
      // Interrupted downloads count too (D49) — dead is the loudest kind
      // of "needs attention" there is.
      const attention = collectStalled(relevant, state, settings, now);
      await applyBadge(computeBadge(attention, true, settings.quietBadge === true));
      diag('debug', 'tick', {
        trigger,
        online,
        relevant: relevant.length,
        stalled: attention.length,
      });
      // I-6: still "offline" per navigator.onLine but acting anyway — say so
      // in the popup instead of showing a green "Watching" line.
      await finish(state, now, true, online ? undefined : NOTE_OFFLINE_SUSPECT);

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

  /**
   * I-4/I-9 (v0.5.0): the restart context for the current machine.
   * Chromium has neither Firefox capability, so it gets the constant
   * back instantly; Firefox re-answers the private-window question each
   * time, because the user can flip "Allow in Private Windows" while a
   * chain is mid-flight — failing closed falls back to the normal
   * context, never a throw.
   */
  async function restartCtx(): Promise<RestartCtx> {
    if (!IS_FIREFOX) return CHROME_RESTART_CTX;
    return { isFirefox: true, incognitoAllowed: await incognitoAllowedNow() };
  }

  /**
   * Execute one ladder verdict and all of its bookkeeping — shared verbatim
   * by the tick and the interrupt fast path (D49), so an event-driven
   * attempt and a tick-driven attempt are indistinguishable in rails,
   * stats and the diag log.
   */
  async function applyVerdict(
    state: WatchdogState,
    tracked: TrackedDownload,
    item: DownloadItemView,
    action: LadderAction,
    trigger: LadderTrigger,
    settings: Settings,
    now: number,
  ): Promise<void> {
    // D48: guard the kick window — deltas arriving between our pause() and
    // the state save must not be misattributed (D18).
    if (action === 'kick') ourPauses.add(item.id);
    // I-4/I-9 (v0.5.0): restarts carry the Firefox context (private
    // window + Referer); the other rungs need none.
    const ctx = action === 'restart' ? await restartCtx() : CHROME_RESTART_CTX;
    const result = await performAction(action, tracked, item, api, ctx);
    if (action === 'kick') ourPauses.delete(item.id);
    markAttempt(
      tracked,
      action,
      now + backoffMs(tracked.attempts + 1, settings.debugBackoffScheduleSec),
      now,
    );
    state.stats.actions[action] += 1;
    // D45: a resume that actually errored (Chromium: "DownloadItem.canResume
    // must be true") is a dead end — mark it so the next decision escalates
    // to restart instead of repeating it.
    if (!result.ok && (action === 'resume' || action === 'kick')) {
      tracked.escalate = true;
    }
    if (action === 'kick') {
      // Persist wePaused before more deltas can race the save (D48).
      await saveState(state);
    }
    if (action === 'restart' && result.newId !== undefined) {
      // Inherit the spent attempts into the replacement (D45 loop bound),
      // plus the F8 context: which URL rung this restart used and whether
      // the replaced download was itself HTML — the canary compares the
      // heir's mime against that when it arrives.
      restartHeirs.set(result.newId, {
        attempts: tracked.attempts,
        host: tracked.host,
        rung: result.rung ?? 'url',
        wasHtml: result.wasHtml ?? false,
      });
      delete state.downloads[String(item.id)]; // replaced by a fresh id
      diag('info', 'dl.restarted', {
        id: item.id,
        newId: result.newId,
        rung: result.rung ?? 'url',
      });
    }
    const max = settings.debugMaxAttempts ?? settings.maxAttempts ?? MAX_ATTEMPTS;
    log.info(
      `#${item.id}: ${trigger} → ${action} (attempt ${tracked.attempts}/${max})` +
        (result.ok ? '' : ` — failed: ${result.error}`),
    );
    diag(result.ok ? 'info' : 'warn', 'dl.act', {
      id: item.id,
      host: tracked.host,
      action,
      trigger,
      attempt: tracked.attempts,
      max,
      ok: result.ok,
      error: result.error?.slice(0, 300),
    });
  }

  /**
   * F4 (v0.3.5): a tracked download that finished. Credits the recovery
   * when the ladder acted for it (attempts spent, no progress observed
   * since — the completion IS the proof the action worked), always logs,
   * always cleans up. The old state-filtered sample never observed
   * 'complete', so a finished download was silently pruned: no recovered
   * stat, no log line.
   */
  function creditCompletion(
    state: WatchdogState,
    tracked: TrackedDownload,
    item: DownloadItemView,
  ): void {
    const acted = tracked.attempts > 0 || tracked.lastAction !== undefined;
    if (acted) {
      state.stats.recovered += 1;
      registerRecovery(state.domains, tracked.host);
    }
    diag('info', 'dl.complete', { id: item.id, host: tracked.host, credited: acted });
    delete state.downloads[String(item.id)];
  }

  /**
   * F8 (v0.3.6): the HTML canary tripped — a restart heir is turning into
   * an HTML document while the download it replaced was not one. The server
   * answered our extension-context request (no page cookies/Referer) with
   * a login or error page; those bytes are not the file. Cancel the heir,
   * then advance to the alternate URL rung exactly once per chain —
   * bounded like every other recovery, never a loop. URLs are read from
   * the live item, never persisted (D16).
   */
  async function handleCanary(
    state: WatchdogState,
    tracked: TrackedDownload,
    item: DownloadItemView,
    settings: Settings,
    now: number,
  ): Promise<void> {
    const heir = tracked.heir;
    diag('warn', 'dl.canary', {
      id: item.id,
      host: tracked.host,
      mime: item.mime || undefined,
      rung: heir?.rung,
      canaryCount: heir?.canaryCount ?? 0,
    });
    // Stop saving an HTML page as the file.
    try {
      await api.cancel(item.id);
    } catch (err) {
      log.debug(`canary cancel failed for #${item.id}`, err);
    }
    delete state.downloads[String(item.id)];

    // Bounded advance: one canary recovery per chain, and only while the
    // restart rungs are enabled at all.
    if (!heir || heir.canaryCount > 0) {
      diag('warn', 'dl.canary-hands-off', { id: item.id, host: tracked.host, note: 'canary budget spent' });
      return;
    }
    if (!(settings.autoRestart || settings.experimentalRestart)) {
      diag('warn', 'dl.canary-hands-off', { id: item.id, host: tracked.host, note: 'restart disabled' });
      return;
    }
    // The alternate rung: the other URL of the pair the ladder alternates,
    // taken from the live item (url ↔ finalUrl; distinct and restartable).
    let alternate: string | undefined;
    if (heir.rung === 'url') {
      alternate =
        item.finalUrl && item.finalUrl !== item.url && !isOpaqueScheme(item.finalUrl)
          ? item.finalUrl
          : undefined;
    } else {
      alternate = isOpaqueScheme(item.url) ? undefined : item.url;
    }
    if (!alternate) {
      diag('warn', 'dl.canary-hands-off', {
        id: item.id,
        host: tracked.host,
        note: 'no distinct alternate URL',
      });
      return;
    }
    try {
      // I-4/I-9 (v0.5.0): same restart context as the ladder's rung — a
      // private-window or Referer-gated original deserves the same
      // context on its canary recovery.
      const newId = await api.download(buildRestartOptions(alternate, item, await restartCtx()));
      // F-1 (v0.4.2): seed the replacement WITHOUT the cancelled heir's
      // fingerprint — the stale startedAt made the next tick's F14
      // validation reject and re-seed our own heir, dropping the canary
      // budget (D80).
      const fresh = seedTrack(state, heirSeed(newId, item), now);
      fresh.attempts = tracked.attempts + 1; // the canary recovery spends one
      fresh.host = tracked.host;
      fresh.heir = {
        seededAt: now,
        rung: heir.rung === 'url' ? 'final' : 'url',
        wasHtml: heir.wasHtml,
        canaryCount: heir.canaryCount + 1,
      };
      state.stats.actions.restart += 1;
      diag('info', 'dl.canary-restart', {
        id: item.id,
        newId,
        rung: fresh.heir.rung,
        inheritedAttempts: fresh.attempts,
      });
    } catch (err) {
      diag('warn', 'dl.canary-hands-off', {
        id: item.id,
        host: tracked.host,
        error: String(err).slice(0, 300),
      });
    }
  }

  /**
   * I-3 (v0.6.0): is this download one Unstall itself created (the
   * diagnostics export)? Chrome: byExtensionId === runtime.id — the
   * field's real semantics, the extension that INITIATED the download
   * (M-3: initiator, never the canceller). Firefox: the reserved
   * filename prefix (the field never reports a value there). The
   * watchdog never watches itself.
   */
  function isOwnDownload(view: DownloadItemView): boolean {
    if (view.byExtensionId === browser.runtime.id) return true;
    return (view.filename ?? '').startsWith(DIAGNOSTICS_FILENAME_PREFIX);
  }

  /** onCreated body (D51): seed new in-progress downloads into the state. */
  async function seedIfNew(item: any): Promise<void> {
    try {
      const view = toView(item);
      if (view.state !== 'in_progress') return;
      // I-3 (v0.6.0): our own diagnostics export is not a download to
      // watch — seeding it would only pollute the attention list (and
      // the badge) with the very file the user just saved.
      if (isOwnDownload(view)) return;
      // I-14 (v0.8.0): blocked hosts are never tracked (event path —
      // the tick's seed loop mirrors this).
      if ((await getSettings()).domainBlocked?.includes(view.host)) return;
      const state = await loadState();
      if (!state.downloads[String(view.id)]) {
        const tracked = seedTrack(state, view, Date.now());
        // D45 restart inheritance: a replacement download starts with the
        // attempts its predecessor already spent, so restart loops converge.
        const heir = restartHeirs.get(view.id);
        if (heir) {
          tracked.attempts = heir.attempts;
          tracked.host = heir.host;
          // F13 (v0.3.6): the heir record — grace-window anchor (seededAt)
          // and canary context (rung, wasHtml) — persisted so a later SW
          // life still knows this download replaced one of ours.
          tracked.heir = {
            seededAt: Date.now(),
            rung: heir.rung,
            wasHtml: heir.wasHtml,
            canaryCount: 0,
          };
          restartHeirs.delete(view.id);
          diag('info', 'dl.restarted-seeded', {
            id: view.id,
            inheritedAttempts: heir.attempts,
            rung: heir.rung,
          });
        }
      }
      await saveState(state);
    } catch (err) {
      log.error('onCreated failed', err);
    }
  }

  /** onErased body (D51): the user removed a download — forget it, log it. */
  async function eraseTracked(id: number): Promise<void> {
    try {
      const state = await loadState();
      const tracked = state.downloads[String(id)];
      if (tracked) {
        delete state.downloads[String(id)];
        await saveState(state);
        // F13 (v0.3.6): an erased heir is a dismissed Save-As picker (or a
        // user cleanup) — the chain ends cleanly, nothing stays wedged.
        diag('info', 'dl.erased', { id, heir: tracked.heir ? true : undefined });
      }
      restartHeirs.delete(id);
    } catch (err) {
      log.error('onErased failed', err);
    }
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

      // F6 (v0.3.5): every delta leaves a trace. The 09:01:30-class wakes
      // stayed unexplained because property-only deltas fell through
      // every branch silently — the next log must show which keys changed.
      diag('debug', 'dl.delta', {
        id: numericId,
        keys: Object.keys(delta ?? {})
          .filter((k) => k !== 'id')
          .join(','),
        state: delta.state?.current,
        paused: delta.paused?.current,
      });

      // F7 (v0.3.6): danger transitions leave a trace — a Safe Browsing
      // hold is attention-worthy, and the next field log must show when
      // it started and when (if) the user resolved it.
      if (delta.danger?.current) {
        diag('info', 'dl.danger', { id: numericId, danger: delta.danger.current });
      }

      if (delta.paused?.current === true) {
        if (ourPauses.has(numericId)) {
          diag('debug', 'dl.paused-ours', { id: numericId });
          return; // mid-kick — the tick owns this state transition
        }
        const state = await loadState();
        const tracked = state.downloads[id];
        if (tracked && !tracked.wePaused) {
          // F10 (v0.3.6): inside the reconnect settle window, an unflagged
          // pause may be the browser reacting to the network transition
          // (C7/D18 caution) rather than a human — log it, but do not lock
          // the download away from us. Outside the window, the attribution
          // rules are unchanged.
          const net = state.net;
          const inSettle =
            net?.online === true &&
            net.onlineSince !== undefined &&
            Date.now() - net.onlineSince < RECONNECT_SETTLE_MS;
          if (inSettle) {
            diag('info', 'dl.paused-caution', { id: numericId, host: tracked.host });
            return;
          }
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
        if (!tracked) return; // adoption (D50) picks it up on the next tick
        const cls = classifyInterrupt(item?.reason ?? '', tracked.heir !== undefined);
        diag('info', 'dl.interrupted', {
          id: numericId,
          host: tracked.host,
          reason: item?.reason || undefined,
          canResume: item?.canResume,
          cls,
        });
        if (cls === 'user') {
          // I-7 (v0.6.0): a USER_CANCELED within INSTANT_CANCEL_MS of the
          // download's start is logged as a HINT — most often the Save-As
          // dialog losing focus, not a deliberate cancel of a file someone
          // waited for. Our own restarts are exempt (their instant cancels
          // are picker dismissals, F13); the exclusion runs on our own
          // bookkeeping (heir + restartHeirs), which is cross-browser.
          const ageMs =
            item && item.startedAt !== undefined ? Date.now() - item.startedAt : undefined;
          if (
            item?.reason === 'USER_CANCELED' &&
            ageMs !== undefined &&
            ageMs <= INSTANT_CANCEL_MS &&
            !restartHeirs.has(numericId) &&
            tracked.heir === undefined
          ) {
            diag('info', 'dl.instant-cancel', { id: numericId, host: tracked.host, ageMs });
          }
          delete state.downloads[id];
          await saveState(state);
          diag('info', 'dl.user-canceled', { id: numericId });
          return;
        }
        if (cls === 'policy') {
          // F12 (v0.3.6): policy blocks are surfaced, not fast-pathed — the
          // tick's decide() applies the (tiny) policy budget and hands off
          // with the reason; there is nothing time-critical to outrun here.
          await saveState(state);
          return;
        }
        if (cls === 'recoverable') {
          // Keep attempts & backoff (D19): repeated interrupts must converge
          // to give-up, never loop. But give the new request a fresh stall
          // window, and clear any half-finished kick.
          tracked.lastProgressAt = Date.now();
          tracked.wePaused = false;

          // D49 — the interrupt IS the trigger, not just a log line. The
          // 2026-12-16 field log showed the gap this closes: Chrome flips a
          // reconnecting download to interrupted ~11 s after the net.online
          // sweep ran, and the next regular tick is up to a minute out.
          // Act NOW, through the exact same rails the tick uses — decide()
          // enforces budget, backoff, circuit breaker and D18;
          // applyVerdict does the rest.
          // I-6 (v0.5.0): suspect-aware — a stuck-false signal must not
          // hold the fast path either; the tick's applyNetSuspect owns
          // the flag, this only honors it.
          const online = navigator.onLine !== false || state.net?.suspect === true;
          if (!online) {
            // Offline hold (D12): the net.online sweep and the ticks will
            // act on it once connectivity is back — and the F5 alarm chain
            // makes "back" visible within ~30 s instead of ≤60 s.
            diag('info', 'interrupt-held-offline', { id: numericId, host: tracked.host });
            await saveState(state);
            await armWakeAlarm(Date.now() + OFFLINE_WAKE_MS);
            return;
          }
          // F10 (v0.3.6): the transition window. Either the navigator
          // reports online while our persisted net snapshot still says
          // offline (the transition has not been observed — the sweep tick
          // will see it), or the observed transition is younger than the
          // settle window. Acting in either state is exactly what burns
          // attempts on NETWORK_CHANGED seconds after a reconnect: hold,
          // let the sweep tick act once settled (30 s wake chain at worst).
          const believedOnline =
            state.net?.online !== false || state.net?.suspect === true;
          const settled =
            state.net?.onlineSince === undefined ||
            Date.now() - state.net.onlineSince >= RECONNECT_SETTLE_MS;
          if (!believedOnline || !settled) {
            diag('info', 'net.settle-hold', {
              id: numericId,
              host: tracked.host,
              why: !believedOnline ? 'transition-unseen' : 'settle-window',
            });
            await saveState(state);
            await armWakeAlarm(Date.now() + OFFLINE_WAKE_MS);
            return;
          }
          if (!item) {
            // The item vanished between the delta and the fresh read
            // (erased mid-flight) — nothing to decide on.
            await saveState(state);
            return;
          }
          const settings = await getSettings();
          const now = Date.now();
          const verdict = interruptVerdict(
            tracked,
            item,
            settings,
            state.domains,
            online,
            now,
          );
          if (verdict.kind === 'act') {
            await applyVerdict(state, tracked, item, verdict.action, verdict.trigger, settings, now);
            await saveState(state);
            // If the next attempt is due before the regular tick, wake early.
            if (
              tracked.nextAttemptAt > now &&
              tracked.nextAttemptAt < now + POLL_INTERVAL_MIN * 60_000
            ) {
              await armWakeAlarm(tracked.nextAttemptAt);
            }
          } else {
            await saveState(state);
          }
          return;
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
        return;
      }

      if (delta.mime?.current || delta.filename?.current) {
        // F8 (v0.3.6): the canary's trigger. mime/filename land once response
        // headers arrive; a restart heir that turns out to be HTML, while
        // the download it replaced was not, is an error page being saved as
        // the file — cancel and advance before the user gets a broken file.
        const [item] = await api.search({ id: numericId });
        if (item && item.state === 'in_progress' && looksLikeHtml(item)) {
          const state = await loadState();
          const tracked = state.downloads[id];
          if (tracked?.heir && !tracked.heir.wasHtml) {
            const settings = await getSettings();
            await handleCanary(state, tracked, item, settings, Date.now());
            await saveState(state);
            return;
          }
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
      const { relevant } = await sampleRelevant(state);
      await applyBadge(
        computeBadge(
          collectStalled(relevant, state, settings, Date.now()),
          true,
          settings.quietBadge === true,
        ),
      );
    } catch (err) {
      log.debug('badge refresh failed', err);
    }
  }

  /** One complete snapshot (F1, v0.3.5), classified client-side — what the
   *  badge and the popup should both be looking at (D49: dead downloads count). */
  async function sampleRelevant(
    state: WatchdogState,
  ): Promise<{ active: DownloadItemView[]; relevant: DownloadItemView[] }> {
    const all = await api.search({ limit: 0, orderBy: ['-startTime'] });
    return {
      active: all.filter((item) => item.state === 'in_progress'),
      relevant: filterRelevant(all, trackedIdSet(state)),
    };
  }

  // --- status for the popup --------------------------------------------------

  async function statusReport(): Promise<StatusReport> {
    const settings = await getSettings();
    const state = await loadState();
    const { active, relevant } = await sampleRelevant(state);
    const now = Date.now();

    const stalled = collectStalled(relevant, state, settings, now);
    // Only the last few, so the popup stays calm.
    const shown = stalled.slice(0, 5);

    return {
      version: browser.runtime.getManifest().version,
      enabled: settings.enabled,
      heartbeat: await readHeartbeat(),
      watching: active.length,
      // F17: picker-pending heirs are narration, not attention — the count
      // matches the badge (D29: the two views cannot disagree).
      needsAttention: stalled.filter(
        (s) => s.status !== 'paused-by-you' && s.status !== 'picker-pending',
      ).length,
      stalled: shown,
      stats: state.stats,
      profile: await profileContext(),
    };
  }

  /**
   * F18 (v0.4.0): the profile context for the popup. "Is this extension
   * allowed in private windows?" decides whether incognito downloads can
   * ever be watched — surfaced instead of guessed. Feature-detected: the
   * query is not exposed by every runtime (WXT polyfills it on Firefox;
   * Chrome exposes it on the deprecated `extension` namespace) — an
   * absent answer stays absent, never a default.
   */
  async function profileContext(): Promise<{ incognitoAllowed?: boolean }> {
    try {
      const anyExt = (browser as any).extension;
      if (anyExt && typeof anyExt.isAllowedIncognitoAccess === 'function') {
        const allowed = await anyExt.isAllowedIncognitoAccess();
        return { incognitoAllowed: !!allowed };
      }
    } catch {
      // The query itself failing is a legitimate "cannot say".
    }
    return {};
  }
});
