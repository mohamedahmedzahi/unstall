import { PRUNE_AFTER_MISS_TICKS, STATE_VERSION } from './constants';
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

/** What reconcileMissing concluded about the absentees (F2). */
export interface ReconcileResult {
  /** Items a by-ID probe found although the bulk snapshot missed them —
   *  handed back so this tick can still decide and act on them. */
  found: DownloadItemView[];
  /** Ids whose bookkeeping was dropped: PRUNE_AFTER_MISS_TICKS consecutive
   *  misses AND the probe confirmed the download is gone. */
  forgotten: number[];
}

/**
 * The forget protocol (F2, v0.3.5): forgetting is a two-key decision,
 * never a single miss. Tracked ids absent from the snapshot earn a miss
 * tick — any appearance resets the counter. At PRUNE_AFTER_MISS_TICKS
 * consecutive misses the caller's by-ID probe decides: the 2026-12-17 log
 * showed search({id}) keeps working while the list query under-reports,
 * so a probe hit means "still there, keep the bookkeeping", and only a
 * probe miss means truly gone. The caller logs dl.forgot/dl.probe-found.
 */
export async function reconcileMissing(
  state: WatchdogState,
  liveIds: ReadonlySet<number>,
  probeById: (id: number) => Promise<DownloadItemView | undefined>,
): Promise<ReconcileResult> {
  const due: number[] = [];
  for (const [key, tracked] of Object.entries(state.downloads)) {
    const id = Number(key);
    if (liveIds.has(id)) {
      tracked.missTicks = 0;
      continue;
    }
    tracked.missTicks = (tracked.missTicks ?? 0) + 1;
    if (tracked.missTicks >= PRUNE_AFTER_MISS_TICKS) due.push(id);
  }
  const found: DownloadItemView[] = [];
  const forgotten: number[] = [];
  for (const id of due) {
    const probe = await probeById(id);
    if (probe) {
      const tracked = state.downloads[String(id)];
      if (tracked) tracked.missTicks = 0;
      found.push(probe);
    } else {
      delete state.downloads[String(id)];
      forgotten.push(id);
    }
  }
  return { found, forgotten };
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
 * F11 (v0.3.6): detect a clock jump (OS sleep / lid close) and rebase what
 * slept. Alarms do not fire while the machine is asleep, so the first wake
 * tick sees a tick-to-tick gap far beyond the normal cadence — everything
 * that measures elapsed time aged across the gap.
 *
 * The rebase: every tracked download that made NO byte progress across the
 * gap gets lastProgressAt = now. Without it, the first wake tick reads
 * "90+ s without progress" that the machine spent asleep and stall-kicks a
 * healthy download into a just-woken (hostile) network. Items that DID
 * progress keep their timestamps — the decide loop's progress verdict
 * resets the window anyway. Backoff deadlines are deliberately NOT
 * shifted: they are minimum waits, and one served during sleep has been
 * served (the F10 settle window, not backoff, is what protects a fresh
 * wake). Returns the gap in ms, or null when the cadence looks normal.
 * Pure — the caller logs, persists, and holds acts for the settle window.
 */
export function applyClockJump(
  state: WatchdogState,
  live: ReadonlyMap<number, DownloadItemView>,
  now: number,
  thresholdMs: number,
): number | null {
  const lastTickAt = state.lastTickAt;
  state.lastTickAt = now;
  if (!lastTickAt) return null; // first tick after install/reset — no baseline
  const gap = now - lastTickAt;
  if (gap <= thresholdMs) return null;
  for (const tracked of Object.values(state.downloads)) {
    const item = live.get(tracked.id);
    if (item && item.bytesReceived > tracked.lastBytes) continue; // real progress
    tracked.lastProgressAt = now;
  }
  return gap;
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
