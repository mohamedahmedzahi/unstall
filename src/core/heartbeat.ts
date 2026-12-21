import {
  NOTE_OFFLINE_HOLD,
  NOTE_OFFLINE_SUSPECT,
  POLL_INTERVAL_MIN,
  STALE_HEARTBEAT_MS,
  TICK_ALARM_NAME,
  WAKE_ALARM_NAME,
} from './constants';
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

/**
 * v0.4.1 (field finding 1): is the watchdog in the offline hold (D12)?
 * Pure predicate over the heartbeat — the background writes the note via
 * `finish(…, NOTE_OFFLINE_HOLD)` and the popup asks this function, so both
 * sides share one exported constant instead of two string literals that
 * once drifted apart ('offline-hold' vs 'offline' in v0.4.0 — the popup
 * showed a green "Watching" line through the whole offline window).
 */
export function isOfflineHold(beat: Heartbeat | null): boolean {
  return beat !== null && beat.ok && beat.note === NOTE_OFFLINE_HOLD;
}

/**
 * I-6 (v0.5.0): is the watchdog working despite navigator.onLine
 * claiming offline? The stuck-false guard's display predicate — the
 * background writes the note via `finish(…, NOTE_OFFLINE_SUSPECT)` while
 * it keeps retrying through a signal it no longer trusts (VPN and
 * virtual-adapter machines), and the popup renders its amber line from
 * this test so the two sides can never drift apart (the
 * NOTE_OFFLINE_HOLD contract, v0.4.1 field finding 1).
 */
export function isOfflineSuspect(beat: Heartbeat | null): boolean {
  return beat !== null && beat.ok && beat.note === NOTE_OFFLINE_SUSPECT;
}
