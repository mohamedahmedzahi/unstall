import {
  DEFAULT_STALL_AFTER_SEC,
  MAX_ATTEMPTS,
  POLL_INTERVAL_MIN,
  SETTINGS_KEY,
  TICK_ALARM_NAME,
} from './constants';
import type { Settings } from './types';

export { POLL_INTERVAL_MIN, TICK_ALARM_NAME };

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  stallAfterSec: DEFAULT_STALL_AFTER_SEC,
  maxAttempts: MAX_ATTEMPTS,
  experimentalRestart: false,
  autoRestart: true,
};

/** Integer clamp with a fallback for values that are not usable at all. */
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export async function getSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  const saved = stored[SETTINGS_KEY] as Partial<Settings> | undefined;
  const merged: Settings = { ...DEFAULT_SETTINGS, ...saved };

  // Guardrails: a corrupted value must never make the watchdog hyperactive.
  merged.stallAfterSec = clampInt(merged.stallAfterSec, 10, 3600, DEFAULT_STALL_AFTER_SEC);
  merged.maxAttempts = clampInt(merged.maxAttempts, 1, 20, MAX_ATTEMPTS);
  // D45: only an explicit false disables auto-restart; anything corrupted
  // (missing on pre-0.3.3 stores, non-boolean) falls back to ON.
  merged.autoRestart = merged.autoRestart !== false;

  // Debug knobs (test rig): invalid values fall back to "use the constant".
  if (merged.debugMaxAttempts !== undefined) {
    const clamped = clampInt(merged.debugMaxAttempts, 1, 50, 0);
    merged.debugMaxAttempts = clamped > 0 ? clamped : undefined;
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
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
}
