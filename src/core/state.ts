import { OFFLINE_SUSPECT_MS, PRUNE_AFTER_MISS_TICKS, STATE_VERSION } from './constants';
import type {
  DownloadItemView,
  LadderAction,
  NetState,
  TrackedDownload,
  WatchdogState,
} from './types';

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
  // F14 (v0.4.0): capture the composite fingerprint at seeding — the
  // startTime + totalBytes pair every later by-ID probe validates against.
  // Absent when the browser reported no startTime (validation fails open).
  if (item.startedAt !== undefined) {
    tracked.fp = { startedAt: item.startedAt, totalBytes: item.totalBytes };
  }
  state.downloads[String(item.id)] = tracked;
  return tracked;
}

/**
 * F-1 (v0.4.2, deep-verification): the seed view for a canary replacement.
 * It deliberately carries NO fingerprint: seedTrack captures the composite
 * fingerprint (F14) from whatever view it is handed, and the old seed —
 * built by spreading the cancelled heir — inherited its startTime. The
 * replacement has a startTime of its own, so the very next tick's
 * fingerprint validation rejected Unstall's own heir (mismatch → delete →
 * re-seed), silently dropping the heir block: the F13 grace anchor, the
 * inherited attempt count and, above all, the F8 canary budget — the
 * one-canary-per-chain bound. With no fingerprint, F14 fails open by its
 * own documented rule (absence is not a signal) and the heir context
 * survives the tick that validates it.
 */
export function heirSeed(newId: number, cancelled: DownloadItemView): DownloadItemView {
  return {
    ...cancelled,
    id: newId,
    state: 'in_progress',
    paused: false,
    bytesReceived: 0,
    startedAt: undefined, // no stale fingerprint — F14 fails open, the heir survives
  };
}

/**
 * F14 (v0.4.0): does the live item still match the bookkeeping we keep for
 * its id? The docs promise ids are persistent across browser sessions —
 * this is the free defense that keeps that a verified fact instead of an
 * assumption: if an id ever resolves to a DIFFERENT download (profile
 * reset, exotic browser, corrupted store), the mismatch is visible and the
 * bookkeeping re-seeds fresh instead of trusting stale counters.
 *
 * Rules: an absent fingerprint fails open (seeded without startTime —
 * like an unreported danger verdict, absence is not a signal); the host
 * must match; the startTime must match exactly (browsers report it
 * consistently once known); totalBytes is a wildcard on either side when
 * unknown (≤ 0, e.g. -1 chunked) — the size legitimately becomes known
 * only after response headers arrive.
 */
export function fingerprintMatches(tracked: TrackedDownload, item: DownloadItemView): boolean {
  if (tracked.fp === undefined) return true;
  if (item.startedAt === undefined) return true; // nothing to validate against
  if (tracked.host !== item.host) return false;
  if (item.startedAt !== tracked.fp.startedAt) return false;
  const a = tracked.fp.totalBytes;
  const b = item.totalBytes;
  if (a > 0 && b > 0 && a !== b) return false;
  return true;
}

/** What reconcileMissing concluded about the absentees (F2). */
export interface ReconcileResult {
  /** Items a by-ID probe found although the bulk snapshot missed them —
   *  handed back so this tick can still decide and act on them. */
  found: DownloadItemView[];
  /** Ids whose bookkeeping was dropped: PRUNE_AFTER_MISS_TICKS consecutive
   *  misses AND the probe confirmed the download is gone. */
  forgotten: number[];
  /** Ids whose probe hit FAILED the F14 fingerprint check: the bookkeeping
   *  was dropped and the id handed back in `found` for a fresh re-seed —
   *  the id resolves to a different download than the one we tracked. */
  mismatched: number[];
}

/**
 * The forget protocol (F2, v0.3.5): forgetting is a two-key decision,
 * never a single miss. Tracked ids absent from the snapshot earn a miss
 * tick — any appearance resets the counter. At PRUNE_AFTER_MISS_TICKS
 * consecutive misses the caller's by-ID probe decides: the 2026-12-17 log
 * showed search({id}) keeps working while the list query under-reports,
 * so a probe hit means "still there, keep the bookkeeping", and only a
 * probe miss means truly gone. The caller logs dl.forgot/dl.probe-found.
 *
 * F14 (v0.4.0): a probe hit is only "still there" if the item still
 * matches the tracked fingerprint — otherwise the bookkeeping is dropped
 * (the id belongs to a different download now) and the item is returned
 * via `found` + `mismatched` so the caller re-seeds it fresh. Callers that
 * have no fingerprint can pass no predicate and get the v0.3.5 behavior.
 */
export async function reconcileMissing(
  state: WatchdogState,
  liveIds: ReadonlySet<number>,
  probeById: (id: number) => Promise<DownloadItemView | undefined>,
  matches: (tracked: TrackedDownload, item: DownloadItemView) => boolean = () => true,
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
  const mismatched: number[] = [];
  for (const id of due) {
    const probe = await probeById(id);
    if (!probe) {
      delete state.downloads[String(id)];
      forgotten.push(id);
      continue;
    }
    const tracked = state.downloads[String(id)];
    if (tracked && !matches(tracked, probe)) {
      // F14: the id resolves to a different download — drop the stale
      // bookkeeping and hand the item back for a fresh seed.
      delete state.downloads[String(id)];
      mismatched.push(id);
      found.push(probe);
      continue;
    }
    if (tracked) tracked.missTicks = 0;
    found.push(probe);
  }
  return { found, forgotten, mismatched };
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

/**
 * I-6 (v0.5.0): the stuck-false guard for the offline hold (D12).
 * navigator.onLine can stay false for hours on VPN/virtual-adapter
 * machines while the network works (Chromium 338514113, 586850604) — a
 * hold that trusts it blindly freezes the ladder forever. After
 * OFFLINE_SUSPECT_MS of continuous "offline" with downloads still
 * tracked, we stop trusting the signal and the caller treats the
 * network as up (the attempt budget and circuit breaker still bound
 * the cost of acting into a genuinely dead network). A genuine
 * recovery — onLine true again — clears the flag, re-arming the hold
 * for the next outage.
 *
 * Mutates `net` in place (like every state helper); returns true only
 * on the transition itself, so the caller logs the trip exactly once.
 */
export function applyNetSuspect(
  net: NetState,
  online: boolean,
  trackedCount: number,
  now: number,
): boolean {
  if (online) {
    if (net.suspect) net.suspect = false;
    return false;
  }
  if (net.suspect) return false;
  if (
    net.offlineSince > 0 &&
    now - net.offlineSince >= OFFLINE_SUSPECT_MS &&
    trackedCount > 0
  ) {
    net.suspect = true;
    return true;
  }
  return false;
}

/**
 * F19 (v0.4.0): the boot reconciliation plan. A persisted `wePaused` flag
 * means OUR kick was mid-flight when the service worker died (or the
 * browser restarted) — the pause half landed, the resume half never did.
 * D48's in-decision rescue handles them after KICK_STALE_MS (10 min), but
 * the SW boot is the moment we KNOW the resume was lost: finish those
 * kicks now instead of letting a download sit wedged for ten minutes.
 *
 * Pure planner: walks the tracked records, clears `wePaused` on every
 * planned id, and returns the ids that still need the resume half
 * (live AND paused in the browser). Callers execute the resumes and log
 * `boot.reconcile`; ids whose item is absent, unpaused or interrupted
 * need nothing further — the normal ladder owns them from here.
 */
export function planBootReconcile(
  state: WatchdogState,
  live: ReadonlyMap<number, DownloadItemView>,
): number[] {
  const resumeIds: number[] = [];
  for (const [key, tracked] of Object.entries(state.downloads)) {
    if (!tracked.wePaused) continue;
    tracked.wePaused = false;
    const id = Number(key);
    const item = live.get(id);
    if (item?.paused) resumeIds.push(id);
  }
  return resumeIds;
}
