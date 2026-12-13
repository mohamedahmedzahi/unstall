import { HEARTBEAT_KEY, STATE_KEY, STATE_VERSION } from './constants';
import { emptyState } from './state';
import type { Heartbeat, WatchdogState } from './types';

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

export async function saveState(state: WatchdogState): Promise<void> {
  await browser.storage.local.set({ [STATE_KEY]: state });
}

export async function writeHeartbeat(ok: boolean, note?: string): Promise<void> {
  const beat: Heartbeat = { at: Date.now(), ok, ...(note ? { note } : {}) };
  await browser.storage.local.set({ [HEARTBEAT_KEY]: beat });
}

export async function readHeartbeat(): Promise<Heartbeat | null> {
  const stored = await browser.storage.local.get(HEARTBEAT_KEY);
  return (stored[HEARTBEAT_KEY] as Heartbeat | undefined) ?? null;
}
