import { HEARTBEAT_KEY, STATE_KEY, STATE_VERSION } from './constants';
import { logger } from './log';
import { emptyState } from './state';
import type { Heartbeat, WatchdogState } from './types';

const log = logger('storage');

/**
 * Load the persisted watchdog state, tolerating a cold or stale store.
 * An unknown shape (future version, corruption) starts clean — losing
 * bookkeeping is safe; guessing at it is not.
 */
export async function loadState(): Promise<WatchdogState> {
  const stored = await browser.storage.local.get(STATE_KEY);
  const saved = stored[STATE_KEY] as WatchdogState | undefined;
  if (!saved || saved.version !== STATE_VERSION || typeof saved.downloads !== 'object') {
    return emptyState();
  }
  return saved;
}

/**
 * F15 (v0.4.0): storage hygiene — every set is awaited by the caller AND
 * guarded here. A failing storage write must never propagate into the tick
 * pipeline (the job queue would survive it, but one rejected promise in a
 * Promise.all-style chain can skip the work queued after it). The write is
 * still best-effort: if the store refuses it, the next successful save
 * carries the (superset) state again — the state object is always mutated
 * before save, never reconstructed from the store.
 */
export async function saveState(state: WatchdogState): Promise<void> {
  try {
    await browser.storage.local.set({ [STATE_KEY]: state });
  } catch (err) {
    log.warn('saveState failed — state kept in memory, next save retries', err);
  }
}

export async function writeHeartbeat(ok: boolean, note?: string): Promise<void> {
  const beat: Heartbeat = { at: Date.now(), ok, ...(note ? { note } : {}) };
  try {
    await browser.storage.local.set({ [HEARTBEAT_KEY]: beat });
  } catch (err) {
    // F15: a failed heartbeat write must not fail the tick that produced it.
    log.warn('writeHeartbeat failed', err);
  }
}

export async function readHeartbeat(): Promise<Heartbeat | null> {
  const stored = await browser.storage.local.get(HEARTBEAT_KEY);
  return (stored[HEARTBEAT_KEY] as Heartbeat | undefined) ?? null;
}
