import { POLL_INTERVAL_MIN, STALE_HEARTBEAT_MS, TICK_ALARM_NAME, WAKE_ALARM_NAME } from './constants';
import type { Heartbeat } from './types';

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

/**
 * F15 (v0.4.0): has the heartbeat been silent long enough that the popup
 * should say so? B3 — an extension the browser suspended and failed to
 * restart, an alarm that never re-armed — leaves the heartbeat frozen at
 * its last tick while the user believes downloads are being watched. Five
 * missed regular ticks is wedged, not busy. A missing heartbeat is NOT
 * stale (the popup has its own "waiting for the first heartbeat" state),
 * and a failed tick refreshes `at` too — a failing watchdog is a live one.
 */
export function isHeartbeatStale(beat: Heartbeat | null, now: number = Date.now()): boolean {
  return beat !== null && now - beat.at > STALE_HEARTBEAT_MS;
}
