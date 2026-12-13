import { DEFAULT_STALL_AFTER_SEC, POLL_INTERVAL_MIN, TICK_ALARM_NAME } from './constants';
import type { Settings } from './types';

export { POLL_INTERVAL_MIN, TICK_ALARM_NAME };

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  stallAfterSec: DEFAULT_STALL_AFTER_SEC,
  experimentalRestart: false,
};

const STORAGE_KEY = 'unstall:settings';

export async function getSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(STORAGE_KEY);
  const saved = stored[STORAGE_KEY] as Partial<Settings> | undefined;
  const merged: Settings = { ...DEFAULT_SETTINGS, ...saved };

  // Guardrails: a corrupted value must never make the watchdog hyperactive.
  if (!Number.isFinite(merged.stallAfterSec) || merged.stallAfterSec < 10) {
    merged.stallAfterSec = DEFAULT_STALL_AFTER_SEC;
  }
  if (merged.debugMaxAttempts !== undefined && !(merged.debugMaxAttempts >= 1)) {
    merged.debugMaxAttempts = undefined;
  }
  if (
    merged.debugBackoffScheduleSec !== undefined &&
    (merged.debugBackoffScheduleSec.length === 0 ||
      merged.debugBackoffScheduleSec.some((s) => !Number.isFinite(s) || s < 1))
  ) {
    merged.debugBackoffScheduleSec = undefined;
  }
  return merged;
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ [STORAGE_KEY]: settings });
}
