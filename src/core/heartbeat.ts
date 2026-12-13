import { POLL_INTERVAL_MIN, TICK_ALARM_NAME, WAKE_ALARM_NAME } from './constants';

/**
 * Arm the periodic heartbeat. Idempotent: re-creating an alarm resets its
 * timer, so we only create when missing.
 */
export async function armTickAlarm(): Promise<void> {
  if (await browser.alarms.get(TICK_ALARM_NAME)) return;
  await browser.alarms.create(TICK_ALARM_NAME, {
    delayInMinutes: POLL_INTERVAL_MIN,
    periodInMinutes: POLL_INTERVAL_MIN,
  });
}

/**
 * One-shot wake-up, armed when something (a backoff expiry or a stall
 * maturity) is due before the next regular tick. Browsers clamp alarm
 * delays to at least 30 s (Chrome) / 1 min (Firefox) — accepted (D20).
 */
export async function armWakeAlarm(atMs: number, now: number = Date.now()): Promise<void> {
  const minutes = Math.max((atMs - now) / 60000, 0.5);
  await browser.alarms.create(WAKE_ALARM_NAME, { delayInMinutes: minutes });
}
