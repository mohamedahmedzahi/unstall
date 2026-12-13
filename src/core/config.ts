import {
  BACKOFF_SCHEDULE_SEC,
  DOMAIN_CIRCUIT_BREAKER,
  MAX_ATTEMPTS,
  POLL_INTERVAL_MIN,
  SKIP_ATTEMPTS_WHILE_OFFLINE,
  STALL_AFTER_SEC,
  TICK_ALARM_NAME,
} from './constants';
import type { Settings } from './types';

export { POLL_INTERVAL_MIN, TICK_ALARM_NAME };

export const DEFAULT_SETTINGS: Settings = {
  stallAfterSec: STALL_AFTER_SEC,
  maxAttempts: MAX_ATTEMPTS,
  backoffScheduleSec: BACKOFF_SCHEDULE_SEC,
  skipAttemptsWhileOffline: SKIP_ATTEMPTS_WHILE_OFFLINE,
  domainCircuitBreaker: DOMAIN_CIRCUIT_BREAKER,
};

const STORAGE_KEY = 'unstall:settings';

export async function getSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(STORAGE_KEY);
  const saved = stored[STORAGE_KEY] as Partial<Settings> | undefined;
  return { ...DEFAULT_SETTINGS, ...saved };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ [STORAGE_KEY]: settings });
}
