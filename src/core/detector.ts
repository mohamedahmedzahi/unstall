import { KICK_STALE_MS, MAX_ATTEMPTS, RUNG3_AFTER_ATTEMPTS } from './constants';
import { domainBlocked } from './circuit';
import { classifyInterrupt } from './sampler';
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
  | { kind: 'give-up' };

export interface DecideInput {
  tracked: TrackedDownload;
  /** undefined = not in the sample anymore. */
  item?: DownloadItemView;
  settings: Settings;
  domains: Record<string, DomainCircuit>;
  /** Epoch ms; injected so tests are deterministic. */
  now: number;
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

  // Interrupted: only network-ish reasons get a bounded ladder attempt.
  if (item.state === 'interrupted') {
    const cls = classifyInterrupt(item.reason);
    if (cls === 'user') return { kind: 'untracked', why: 'user-canceled' };
    if (cls === 'fatal') return { kind: 'ignore', why: 'fatal-interrupt' };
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

  const msLeft = settings.stallAfterSec * 1000 - (now - tracked.lastProgressAt);
  if (msLeft > 0) return { kind: 'waiting-stall', msLeft };

  // Stalled. Escalate the ladder within the attempt budget.
  return attemptGate(settings, tracked, now, actionFor(tracked, settings), 'stalled');
}

function actionFor(tracked: TrackedDownload, settings: Settings): LadderAction {
  // Experimental rung 3: after RUNG3_AFTER_ATTEMPTS failed kicks (flag on).
  if (settings.experimentalRestart && tracked.attempts + 1 >= RUNG3_AFTER_ATTEMPTS) {
    return 'restart';
  }
  // D45: once a resume actually errored (escalate), more kicks/resumes into
  // the same dead request are pointless — a restart is the only rung left.
  if (settings.autoRestart && tracked.escalate === true) {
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
