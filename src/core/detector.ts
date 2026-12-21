import { HEIR_GRACE_MS, KICK_STALE_MS, MAX_ATTEMPTS, RUNG3_AFTER_ATTEMPTS } from './constants';
import { domainBlocked } from './circuit';
import { classifyInterrupt, dangerClear, isOpaqueScheme, policyAttemptCap } from './sampler';
import type {
  DomainCircuit,
  DownloadItemView,
  LadderAction,
  Settings,
  TrackedDownload,
} from './types';

export type LadderTrigger = 'paused' | 'stalled' | 'interrupted';

export type Verdict =
  | { kind: 'untracked'; why: 'gone' | 'complete' | 'user-canceled' }
  | { kind: 'ignore'; why: string }
  | { kind: 'progress'; bytes: number }
  | { kind: 'waiting-stall'; msLeft: number }
  | { kind: 'waiting-backoff'; msLeft: number }
  | { kind: 'act'; action: LadderAction; trigger: LadderTrigger }
  | { kind: 'give-up' }
  | { kind: 'hands-off'; reason: 'policy' | 'scheme' };

export interface DecideInput {
  tracked: TrackedDownload;
  /** undefined = not in the sample anymore. */
  item?: DownloadItemView;
  settings: Settings;
  domains: Record<string, DomainCircuit>;
  /** Epoch ms; injected so tests are deterministic. */
  now: number;
  /**
   * I-17 (v0.5.0): running on a Firefox build? Firefox can kill a
   * download that is paused before its first byte (apollo #408), so the
   * 0-byte stalled rung skips the kick there. Defaults to false
   * (Chromium semantics) when the caller doesn't say.
   */
  isFirefox?: boolean;
}

/**
 * Pure decision for one download — the heart of the watchdog.
 * Everything here is a function of the inputs; side effects live in the
 * ladder (src/core/ladder.ts) and the wiring (background.ts).
 */
export function decide(input: DecideInput): Verdict {
  const { tracked, item, settings, domains, now } = input;

  if (!settings.enabled) return { kind: 'ignore', why: 'watchdog-disabled' };
  if (tracked.givenUp) return { kind: 'ignore', why: 'given-up' };
  if (domainBlocked(domains, tracked.host, now)) {
    return { kind: 'ignore', why: 'circuit-open' };
  }

  if (!item || item.state === 'complete') {
    return { kind: 'untracked', why: item ? 'complete' : 'gone' };
  }

  // F7 (v0.3.6): Safe Browsing hold. While danger is anything other than
  // safe/accepted/policy-allowlisted, the browser is holding the file for
  // a USER decision. kick/resume/restart would fight the browser (and the
  // stall detector would eventually "fix" a held download by kicking it);
  // auto-accepting is a security anti-pattern. Unstall steps aside — the
  // popup surfaces it as "needs user action". No time limit: the hold
  // clears the moment the user accepts (danger → accepted) or the browser
  // resolves the scan.
  if (!dangerClear(item.danger)) {
    return { kind: 'ignore', why: 'danger-hold' };
  }

  // Interrupted: only network-ish reasons get a bounded ladder attempt.
  if (item.state === 'interrupted') {
    const cls = classifyInterrupt(item.reason, tracked.heir !== undefined);
    if (cls === 'user') return { kind: 'untracked', why: 'user-canceled' };
    if (cls === 'fatal') return { kind: 'ignore', why: 'fatal-interrupt' };
    // F9 (v0.3.6): blob:/data:/filesystem: downloads are renderer-scoped —
    // nothing the extension re-downloads can ever reproduce them. One
    // verdict, no attempts burned: hand it to the user with the reason.
    if (isOpaqueScheme(item.url)) {
      return { kind: 'hands-off', reason: 'scheme' };
    }
    // F12 (v0.3.6): policy blocks. A SERVER_FORBIDDEN on a restart heir
    // (we re-downloaded without the page's cookies) or a browser security
    // block is not the host being flaky — spending the full 8-attempt
    // budget on it is wrong. Security blocks get zero probes (restarting
    // would re-request the very bytes the browser refused); a forbidden
    // heir gets exactly one — the alternate URL rung (see ladder.ts F8).
    if (cls === 'policy') {
      if (tracked.attempts >= policyAttemptCap(item.reason)) {
        return { kind: 'hands-off', reason: 'policy' };
      }
      return attemptGate(settings, tracked, now, 'restart', 'interrupted');
    }
    // D45: when the browser itself says the download cannot be resumed
    // (canResume=false), or a previous resume actually errored (escalate),
    // rung 1 is a dead end — Chromium rejects resume() with
    // "DownloadItem.canResume must be true". If restarts are allowed at
    // all, go straight to rung 3; that is exactly what Chrome's own UI
    // offers ("Retry") for a non-resumable network failure.
    const restartAllowed = settings.autoRestart || settings.experimentalRestart;
    const resumeIsDeadEnd = item.canResume === false || tracked.escalate === true;
    if (restartAllowed && resumeIsDeadEnd) {
      return attemptGate(settings, tracked, now, 'restart', 'interrupted');
    }
    return attemptGate(settings, tracked, now, 'resume', 'interrupted');
  }

  // Paused: ours mid-kick → wait (unless wedged, D48); the user's → hands
  // off; else a plain resume.
  if (item.paused) {
    if (tracked.wePaused) {
      // D48 kick-staleness rescue: a kick whose resume never materialized
      // (event lost, SW died mid-kick) must not freeze the watchdog. After
      // KICK_STALE_MS we finish the job ourselves with a plain resume.
      const staleSince = tracked.lastActionAt ?? tracked.lastProgressAt;
      if (now - staleSince > KICK_STALE_MS) {
        return attemptGate(settings, tracked, now, 'resume', 'paused');
      }
      return { kind: 'ignore', why: 'kick-in-flight' };
    }
    if (tracked.pausedByUser) return { kind: 'ignore', why: 'user-paused' };
    return attemptGate(settings, tracked, now, 'resume', 'paused');
  }

  // In progress: any forward progress resets the attempt window (D12).
  if (item.bytesReceived > tracked.lastBytes) {
    return { kind: 'progress', bytes: item.bytesReceived };
  }

  // F13 (v0.3.6): heir grace. A freshly restarted download sits at 0 B/s
  // while the "Save as" picker is open (E7 — the global ask-where-to-save
  // setting) or while its first request warms up. Stall-kicking a
  // picker-pending download cannot help, and a failed kick would escalate
  // into cancel-then-re-picker loops. Exempt until the first progress
  // byte (the branch above — progress always wins) or HEIR_GRACE_MS from
  // seeding, whichever comes first.
  if (tracked.heir && now - tracked.heir.seededAt < HEIR_GRACE_MS) {
    return { kind: 'ignore', why: 'heir-grace' };
  }

  const msLeft = settings.stallAfterSec * 1000 - (now - tracked.lastProgressAt);
  if (msLeft > 0) return { kind: 'waiting-stall', msLeft };

    // Stalled. Escalate the ladder within the attempt budget.
    return attemptGate(
      settings,
      tracked,
      now,
      actionFor(tracked, settings, item, input.isFirefox === true),
      'stalled',
    );
}

/**
 * D49 — the interrupt fast path. When downloads.onChanged says a download
 * just died with a recoverable reason, the event itself is the trigger:
 * act immediately instead of waiting for the next tick (the 2026-12-16
 * field log showed Chrome flipping a reconnecting download to interrupted
 * ~11 s after the net.online sweep ran — up to a minute of dead time).
 * Same rails as the tick: decide() enforces budget, backoff, circuit
 * breaker and D18. The offline hold (D12) applies — retrying into a dead
 * network only burns attempts.
 */
export function interruptVerdict(
  tracked: TrackedDownload,
  item: DownloadItemView,
  settings: Settings,
  domains: Record<string, DomainCircuit>,
  online: boolean,
  now: number,
): Verdict {
  if (!settings.enabled) return { kind: 'ignore', why: 'watchdog-disabled' };
  if (!online) return { kind: 'ignore', why: 'offline-hold' };
  return decide({ tracked, item, settings, domains, now });
}

function actionFor(
  tracked: TrackedDownload,
  settings: Settings,
  item: DownloadItemView,
  isFirefox: boolean,
): LadderAction {
  // Experimental rung 3: after RUNG3_AFTER_ATTEMPTS failed kicks (flag on).
  if (settings.experimentalRestart && tracked.attempts + 1 >= RUNG3_AFTER_ATTEMPTS) {
    return 'restart';
  }
  // D45: once a resume actually errored (escalate), more kicks/resumes into
  // the same dead request are pointless — a restart is the only rung left.
  if (settings.autoRestart && tracked.escalate === true) {
    return 'restart';
  }
  // I-17 (v0.5.0): Firefox's 0-byte pause hazard. Pausing a download that
  // has yet to receive its first byte can kill it outright on Firefox —
  // apollo-download-manager #408 probed it live: 4 of 5 downloads paused
  // before any bytes arrived ended up USER_CANCELED with canResume:false
  // ("Download cannot be resumed"); only the one with 32 KB already
  // received survived. A stalled 0 B download on Firefox therefore skips
  // the kick rung and goes straight to a clean restart when a restart
  // rung is enabled; with restarts off, the kick stays — it is the only
  // rung the user left us. Chromium has no documented hazard: the kick
  // keeps its cheap chance there.
  if (
    isFirefox &&
    item.bytesReceived === 0 &&
    (settings.autoRestart || settings.experimentalRestart)
  ) {
    return 'restart';
  }
  return 'kick';
}

function attemptGate(
  settings: Settings,
  tracked: TrackedDownload,
  now: number,
  action: LadderAction,
  trigger: LadderTrigger,
): Verdict {
  const max = settings.debugMaxAttempts ?? settings.maxAttempts ?? MAX_ATTEMPTS;
  if (tracked.attempts >= max) return { kind: 'give-up' };
  if (now < tracked.nextAttemptAt) {
    return { kind: 'waiting-backoff', msLeft: tracked.nextAttemptAt - now };
  }
  return { kind: 'act', action, trigger };
}
