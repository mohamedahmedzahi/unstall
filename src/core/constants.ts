/**
 * Tunable watchdog constants.
 *
 * These values are decisions, not arbitrary defaults — see WORKLOG.md (D12)
 * for the reasoning. They become user-configurable in Phase 2.
 */

/** Alarm that drives the watchdog heartbeat. */
export const TICK_ALARM_NAME = 'unstall.tick';

/** One-shot alarm that wakes the watchdog before the next regular tick. */
export const WAKE_ALARM_NAME = 'unstall.wake';

/**
 * Heartbeat period in minutes. Chromium allows 0.5, but Firefox's floor is
 * 1 minute — we stay portable and accept ~1 min detection latency.
 */
export const POLL_INTERVAL_MIN = 1;

/** Default for the `stallAfterSec` setting: seconds without byte progress. */
export const DEFAULT_STALL_AFTER_SEC = 90;

/**
 * Max ladder attempts per download within one no-progress window.
 * 8, not 5: flaky links that recover deserve the extra tries. Dead links are
 * still caught quickly by the reset rules and the circuit breaker.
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
 * After this many exhausted downloads from the same host, stop auto-retrying
 * that host and surface a manual action instead.
 */
export const DOMAIN_CIRCUIT_BREAKER = 5;

/** How long an opened circuit stays open: 24 h, then one probe is allowed. */
export const DOMAIN_CIRCUIT_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * Ladder escalation: the experimental restart rung (3) is only considered
 * from this attempt on — i.e. after three failed kicks. Behind a flag.
 */
export const RUNG3_AFTER_ATTEMPTS = 4;

/** storage.local keys. */
export const SETTINGS_KEY = 'unstall:settings';
export const STATE_KEY = 'unstall:state';
export const HEARTBEAT_KEY = 'unstall:heartbeat';

/** Diagnostic ring-buffer key + capacity (D47). Entries are tiny and PII-free;
 *  1000 ≈ 4–6 h of watchdog history at the ~1/min tick cadence. */
export const DIAGLOG_KEY = 'unstall:diaglog';
export const DIAGLOG_MAX_ENTRIES = 1000;

/**
 * A kick whose resume never materialized is considered wedged after this
 * long — the watchdog then finishes it itself instead of ignoring the
 * download as 'kick-in-flight' forever (D48).
 */
export const KICK_STALE_MS = 10 * 60 * 1000;

/** Bump when the persisted state shape changes (see storage.ts loadState). */
export const STATE_VERSION = 1;
