/**
 * Tunable watchdog constants.
 *
 * These values are decisions, not arbitrary defaults — see WORKLOG.md (D12)
 * for the reasoning. They become user-configurable in Phase 2.
 */

/** Alarm that drives the watchdog heartbeat. */
export const TICK_ALARM_NAME = 'unstall.tick';

/**
 * Heartbeat period in minutes. Chromium allows 0.5, but Firefox's floor is
 * 1 minute — we stay portable and accept ~1 min detection latency.
 */
export const POLL_INTERVAL_MIN = 1;

/** A download is "stalled" after this many seconds without byte progress. */
export const STALL_AFTER_SEC = 90;

/**
 * Max ladder attempts per download within one no-progress window.
 * 8, not 5: flaky links that recover deserve the extra tries. Dead links are
 * still caught quickly by the reset rules below and the circuit breaker.
 */
export const MAX_ATTEMPTS = 8;

/**
 * Seconds to wait before ladder attempt k+1. Caps at 15 min so a long outage
 * keeps being retried for ~1h45m total before we surface a manual action.
 */
export const BACKOFF_SCHEDULE_SEC: readonly number[] = [
  30, 60, 120, 240, 480, 900, 900, 900,
];

/**
 * While `navigator.onLine` is false we hold (don't attempt, don't count):
 * retrying into a dead network only burns attempts.
 */
export const SKIP_ATTEMPTS_WHILE_OFFLINE = true;

/**
 * After this many consecutive exhausted downloads from the same host in one
 * session, stop auto-retrying that host and show a manual action instead.
 */
export const DOMAIN_CIRCUIT_BREAKER = 5;
