import { MAX_ATTEMPTS, RUNG3_AFTER_ATTEMPTS } from './constants';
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
    return attemptGate(settings, tracked, now, 'resume', 'interrupted');
  }

  // Paused: ours mid-kick → wait; the user's → hands off; else a plain resume.
  if (item.paused) {
    if (tracked.wePaused) return { kind: 'ignore', why: 'kick-in-flight' };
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
  // Rung 3 only when the flag is on AND the gentle rungs already failed.
  if (settings.experimentalRestart && tracked.attempts + 1 >= RUNG3_AFTER_ATTEMPTS) {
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
