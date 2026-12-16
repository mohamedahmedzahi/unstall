import { STATE_VERSION } from './constants';
import type { DownloadItemView, LadderAction, TrackedDownload, WatchdogState } from './types';

/** A clean watchdog state (also the migration fallback). */
export function emptyState(): WatchdogState {
  return {
    version: STATE_VERSION,
    downloads: {},
    domains: {},
    stats: { recovered: 0, givenUp: 0, actions: { resume: 0, kick: 0, restart: 0 } },
    updatedAt: 0,
  };
}

/** Start tracking a download we haven't seen before. */
export function seedTrack(
  state: WatchdogState,
  item: DownloadItemView,
  now: number,
): TrackedDownload {
  const tracked: TrackedDownload = {
    id: item.id,
    host: item.host,
    lastBytes: item.bytesReceived,
    lastProgressAt: now,
    attempts: 0,
    nextAttemptAt: 0,
    pausedByUser: false,
    wePaused: false,
    givenUp: false,
  };
  state.downloads[String(item.id)] = tracked;
  return tracked;
}

/** Drop bookkeeping for downloads that vanished from the manager. */
export function pruneMissing(state: WatchdogState, liveIds: ReadonlySet<number>): void {
  for (const key of Object.keys(state.downloads)) {
    if (!liveIds.has(Number(key))) delete state.downloads[key];
  }
}

/** Reset the no-progress window after bytes moved again (D12 reset rule). */
export function markProgress(tracked: TrackedDownload, bytes: number, now: number): void {
  tracked.lastBytes = bytes;
  tracked.lastProgressAt = now;
  tracked.attempts = 0;
  tracked.nextAttemptAt = 0;
  tracked.wePaused = false;
  tracked.givenUp = false;
  tracked.lastAction = undefined;
  tracked.escalate = false;
}

/** Record a spent ladder attempt and the backoff it earned. */
export function markAttempt(
  tracked: TrackedDownload,
  action: LadderAction,
  nextAttemptAt: number,
  now: number,
): void {
  tracked.attempts += 1;
  tracked.lastAction = action;
  tracked.lastActionAt = now;
  tracked.nextAttemptAt = nextAttemptAt;
}

/**
 * Outage amnesty (D46): connectivity is back — reset the ladder budget for
 * one tracked download. The failures it accumulated happened while OUR
 * network was down; the host was never given a fair chance. Never touches
 * user-paused downloads (D18 still rules).
 */
export function amnesty(tracked: TrackedDownload): void {
  tracked.attempts = 0;
  tracked.nextAttemptAt = 0;
  tracked.escalate = false;
  tracked.givenUp = false;
}
