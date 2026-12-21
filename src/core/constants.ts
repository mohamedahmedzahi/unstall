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
 * keeps being retried for a bounded span before we surface a manual action:
 * with the defaults (90 s stall window, MAX_ATTEMPTS 8) that is 90 s plus
 * the first seven entries below (30+60+120+240+480+900+900 s) — ≈47 min in
 * the worst case. The final 900 s entry only applies once the attempt
 * budget is raised past 8. tests/backoff.test.ts pins this arithmetic.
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

/**
 * Adoption window (D50): an untracked interrupted download is only picked
 * up if it began within this long. 24 h matches the product promise ("the
 * file you left running overnight") without reaching into ancient history
 * and surprising anyone with retries of long-dead downloads.
 */
export const ADOPT_STARTED_WITHIN_MS = 24 * 60 * 60 * 1000;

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

/**
 * F2 (v0.3.5): a tracked id must be missing from this many consecutive
 * ticks AND fail a by-ID probe before its bookkeeping is dropped. A single
 * search miss must never cause amnesia — the 2026-12-17 log showed the
 * list queries under-reporting while search({id}) still found the item
 * seconds later.
 */
export const PRUNE_AFTER_MISS_TICKS = 3;

/**
 * F5 (v0.3.5): while offline with anything tracked, re-check connectivity
 * on this cadence. Chrome's alarm floor is 30 s, and net-online events do
 * not wake a dormant MV3 worker — so this alarm chain IS the reconnect
 * detector, collapsing the recovery gap from "next regular tick (≤60 s)"
 * to ~30 s. The chain stops itself once nothing is tracked.
 */
export const OFFLINE_WAKE_MS = 30_000;

/**
 * I-6 (v0.5.0): the stuck-false guard for the offline hold (D12).
 * navigator.onLine can report false for hours on machines whose VPN or
 * virtual adapters confuse the signal while the network actually works
 * (Chromium 338514113 and 586850604; SO 47457357) — a hold that trusts
 * it blindly freezes the ladder forever. After this long a continuous
 * "offline" with downloads still tracked, the tick stops trusting the
 * signal: retries continue, the popup says why, and a genuine recovery
 * (onLine true again) re-arms the hold for the next outage.
 */
export const OFFLINE_SUSPECT_MS = 10 * 60 * 1000;

/**
 * v0.4.1 (field finding 1): the heartbeat note the background writes while
 * the offline hold (D12) is in effect — and the exact string the popup
 * matches to render the amber "Offline — holding" line. v0.4.0 shipped a
 * mismatched pair (background wrote 'offline-hold', the popup compared
 * against 'offline'), so the popup showed a green "Watching" line for the
 * entire offline window. Both sides now import this one constant, making
 * the contract structural; tests/contract.test.ts pins the literal.
 */
export const NOTE_OFFLINE_HOLD = 'offline-hold';

/**
 * I-6 (v0.5.0): the heartbeat note written while the tick keeps working
 * despite navigator.onLine claiming offline (the stuck-false guard,
 * OFFLINE_SUSPECT_MS) — and the exact string the popup matches to render
 * its amber status line. Same contract shape as NOTE_OFFLINE_HOLD: both
 * sides import this one constant and tests/contract.test.ts pins the
 * literal.
 */
export const NOTE_OFFLINE_SUSPECT = 'offline-suspect';

/**
 * I-7 (v0.6.0): a USER_CANCELED arriving within this span of the
 * download's start is logged as an "instant cancel" hint — most often a
 * Save-As dialog losing focus, not a deliberate cancel of a file someone
 * waited for. The hint is phrased as help, never an accusation, and our
 * own restarts are exempt (their instant cancels are picker dismissals,
 * F13).
 */
export const INSTANT_CANCEL_MS = 300;

/**
 * I-3 (v0.6.0): every file Unstall writes itself (the diagnostics export)
 * uses this filename prefix — both the export name and the Firefox-side
 * self-recognition signal (Chrome recognizes its own downloads via
 * byExtensionId; Firefox never reports that field, so the prefix is the
 * portable half). The watchdog never watches a download carrying either.
 */
export const DIAGNOSTICS_FILENAME_PREFIX = 'unstall-diagnostics-';

/**
 * I-10 (v0.7.0): the zombie-trickle window. A download whose bytes still
 * move — but slower than the user's opt-in floor — only counts as
 * stalled once a full window of sustained slowness has been observed.
 * 60 s matches the plan's spec (conservative about throttled hosts).
 */
export const TRICKLE_WINDOW_MS = 60_000;

/**
 * I-10 (v0.7.0): files below this size are exempt from the trickle floor
 * — small downloads finish (or die) fast enough that the classic stall
 * detector already covers them, and 5 MB at 10 KB/s is still just ~8 min.
 */
export const TRICKLE_MIN_FILE_BYTES = 5 * 1024 * 1024;

/**
 * I-11 (v0.7.0): the default auto-restart size cap. A file larger than
 * this is never restarted from zero AUTOMATICALLY (partial bytes lost,
 * metered connections burned) — the popup offers a manual restart button
 * instead. 0 disables the cap. The default matches the plan's promoted
 * spec (metered-connection protection).
 */
export const DEFAULT_RESTART_CAP_MB = 500;

/**
 * F10 (v0.3.6): after the offline → online transition (or a wake from
 * sleep), the first ladder act waits this long. A freshly reconnected
 * network is not a working network: DHCP/DNS/route state still settles,
 * captive portals redirect, half-open sockets fail. An immediate resume()
 * re-interrupts with NETWORK_CHANGED and burns budget for nothing — the
 * 2026-12-16/17 field logs both show failures within seconds of the
 * transition. ~2 s inside a live SW (the tick sleeps it out) is the
 * observed settle time; the regular tick cadence covers the dormant case.
 */
export const RECONNECT_SETTLE_MS = 2_000;

/**
 * F11 (v0.3.6): the tick-to-tick gap above which we treat the clock as
 * having jumped (OS sleep / lid close — alarms do not fire while the
 * machine sleeps, so the first wake tick sees the whole gap at once).
 *
 * The invariant (audit review round 2): any gap large enough to FAKE a
 * stall must be treated as a jump — CLOCK_JUMP_MS ≤ STALL_MS. At the
 * default settings (90 s stall, 60 s tick) both formulas agree on 90 s.
 * The floor keeps a normal alarm cadence (tick + scheduler jitter) from
 * looking like a jump; when a user sets a stall window shorter than the
 * tick cadence the floor wins — such a window could never be honored
 * anyway, and treating every tick as a jump would disable stall
 * detection entirely.
 */
export const CLOCK_JUMP_FLOOR_MS = POLL_INTERVAL_MIN * 60_000 + 15_000;

/** F11 (v0.3.6): the clock-jump threshold for a given stall setting. */
export function clockJumpMs(stallAfterSec: number): number {
  return Math.max(stallAfterSec * 1000, CLOCK_JUMP_FLOOR_MS);
}

/**
 * F13 (v0.3.6): a freshly restarted download is exempt from stall-kicks
 * until its first progress byte or this long, whichever comes first. With
 * the global "Ask where to save each file" setting, a restart heir sits at
 * 0 B/s while the picker is open (E7) — kicking a picker-pending download
 * cannot help, and a failed kick escalates into a cancel-then-re-picker
 * loop. 5 min covers a distracted user without hiding a genuinely hung
 * restart for long (the grace ends, then the normal 90 s window applies).
 */
export const HEIR_GRACE_MS = 5 * 60_000;

/**
 * F12 (v0.3.6): attempt cap for policy-classified interrupts that deserve
 * a probe. A SERVER_FORBIDDEN on a restart heir means we re-downloaded
 * without the page's cookies/Referer and the server refused — exactly one
 * probe (the alternate URL rung) is worth trying before hands-off. Cap 2 =
 * the two restart rungs (url, finalUrl); the first restart is attempt 1.
 * Browser security blocks (virus / blocked / security-check) get cap 0 —
 * see policyAttemptCap() in sampler.ts.
 */
export const POLICY_ATTEMPT_CAP = 2;

/**
 * F15 (v0.4.0): the popup calls the heartbeat stale after this long without
 * a tick — 5 missed regular ticks at the 1 min cadence means the watchdog
 * is wedged or the SW cannot restart (B3), not merely busy. The warning is
 * display-only; the alarms remain the actual driver.
 */
export const STALE_HEARTBEAT_MS = 5 * POLL_INTERVAL_MIN * 60_000;

/** Bump when the persisted state shape changes (see storage.ts loadState). */
export const STATE_VERSION = 1;
