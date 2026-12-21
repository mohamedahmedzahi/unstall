/** Shared domain types for the watchdog. */

export type DownloadState = 'in_progress' | 'interrupted' | 'complete';

/** The rungs of the resume ladder, least to most invasive. */
export type LadderAction = 'resume' | 'kick' | 'restart';

/** Class of an interrupt reason: how we may respond to it. */
export type InterruptClass = 'recoverable' | 'fatal' | 'user' | 'policy';

/**
 * Our normalized, cross-browser view of a browser DownloadItem.
 * Chrome reports interrupt reasons via `interruptReason`, Firefox via `error`.
 * In-memory only: `url` is used at ladder action time and for popup display,
 * but is never written to storage (docs/design.md §5).
 */
export interface DownloadItemView {
  id: number;
  state?: DownloadState;
  paused: boolean;
  bytesReceived: number;
  totalBytes: number;
  url: string;
  /** Hostname only. */
  host: string;
  /** Basename only, for display. */
  filename?: string;
  /** Interrupt reason as reported by Chrome or Firefox ('' if none). */
  reason: string;
  /**
   * Browser-reported resumability (Chrome + Firefox expose `canResume`).
   * undefined = the browser did not report it. When explicitly false on an
   * interrupted download, `resume()` is guaranteed to fail (Chromium errors
   * with "DownloadItem.canResume must be true") — only a restart can help.
   */
  canResume?: boolean;
  /**
   * Chrome's Safe Browsing verdict on the file (DownloadDangerType:
   * file/url/content/uncommon/host/unwanted/safe/accepted/…). undefined =
   * not reported (Firefox). While the value is anything other than
   * safe/accepted/allowlistedByPolicy the browser is holding the download
   * for a USER decision — Unstall never acts and never auto-accepts (F7).
   */
  danger?: string;
  /**
   * The absolute URL this download is being made from, after all redirects
   * (Chrome 54+). A download interrupted before following any redirect
   * reports finalUrl identical to `url` (Chrome) or empty (defensive,
   * Firefox) — the F8 URL ladder skips its finalUrl rung in that case.
   */
  finalUrl?: string;
  /** The file's MIME type, known once response headers arrived (F8 canary). */
  mime?: string;
  /**
   * Epoch ms of the download's startTime (browsers report an ISO string).
   * Anchored the 24 h adoption window before F20; now the backstop when
   * the browser reports no endTime.
   */
  startedAt?: number;
  /**
   * Epoch ms of the download's endTime — set when the download completed
   * or was interrupted ("when the failure happened"). F20 (v0.4.0): the
   * 24 h adoption window anchors on THIS when present, so a download that
   * started 30 h ago but failed 1 h ago is still adoptable (C5: a huge
   * file that fought all night deserves the ladder, not amnesia).
   * undefined while the download is still live.
   */
  endedAt?: number;
  /**
   * true when the download belongs to a private/incognito window (Chrome
   * reports `incognito` on DownloadItem; Firefox may omit it). F18
   * (v0.4.0): surfaced in the popup — such downloads only recover while
   * that window (and the extension's permission for it) exist.
   */
  incognito?: boolean;
  /**
   * The download's referrer URL, when the browser reports one. I-4
   * (v0.5.0): Firefox 70+ accepts a Referer header in
   * downloads.download(), so restarts there can carry the page context
   * (Chrome forbids the header — its restarts stay context-free and the
   * F8 URL ladder covers them). In-memory only, like `url`: never
   * written to storage (docs/design.md §5).
   */
  referrer?: string;
  /**
   * Chrome: the extension that INITIATED this download (M-3: initiator,
   * never the canceller — the field does not mark who canceled it). I-3
   * (v0.6.0): `=== runtime.id` recognizes our own diagnostics export so
   * the watchdog never watches itself. Firefox always reports the field
   * as undefined — the reserved filename prefix is the fallback there.
   * In-memory only, like `url`.
   */
  byExtensionId?: string;
}

/** User-visible settings. Defaults in config.ts; options page in src/entrypoints/options. */
export interface Settings {
  /** Master switch (popup toggle + options page). */
  enabled: boolean;
  /** A download is "stalled" after this many seconds without byte progress. */
  stallAfterSec: number;
  /** Ladder attempts per no-progress window (counter resets on progress). */
  maxAttempts: number;
  /**
   * Ladder rung 3 (cancel + re-download from scratch) for *stalled*
   * downloads after gentler fixes fail. Off by default: it discards
   * partial bytes, so it must never surprise anyone.
   */
  experimentalRestart: boolean;
  /**
   * Restart automatically when a download failed with a network-class
   * error and the browser says it cannot be resumed (canResume=false, or
   * every resume() attempt errored). On by default (D45): without it the
   * watchdog structurally cannot finish its job — Chrome's own recovery
   * for a non-resumable "Failed - Network error" is a fresh retry too.
   */
  autoRestart: boolean;
  /**
   * Debug knobs — undocumented, used by the test rig (test-rig/README.md)
   * to compress timers. Undefined means "use the constant".
   */
  debugMaxAttempts?: number;
  debugBackoffScheduleSec?: number[];
  /**
   * I-10 (v0.7.0): the zombie-trickle floor in KB/s — a download moving
   * slower than this for a full minute counts as stalled (files under
   * 5 MB are exempt). Opt-in: 0 (the default) keeps stall = zero-progress
   * only, conservative about deliberately-throttled hosts.
   */
  trickleFloorKbps?: number;
  /**
   * I-11 (v0.7.0): files larger than this are never auto-restarted from
   * zero (canResume=false + this size → hands-off with a manual restart
   * button instead). 0 disables the cap. Default 500 MB.
   */
  restartCapMb?: number;
  /**
   * I-14 (v0.8.0): hosts the user explicitly blocked — downloads from
   * these are never managed: not tracked, not listed, never acted on.
   * Hostnames only, like every other host on record (D16 — no URLs).
   */
  domainBlocked?: string[];
  /**
   * I-14 (v0.8.0): hosts exempt from the automatic circuit breaker —
   * their downloads always get the full ladder, even after repeated
   * give-ups. The per-download attempt budget still bounds each one.
   */
  domainPinned?: string[];
  /**
   * I-15 (v0.8.0): light the toolbar badge only when a download needs a
   * USER decision (danger/scheme/policy/size) or was given up — not for
   * stalls the ladder is still working on.
   */
  quietBadge?: boolean;
}

/** What the restart rung chose for a replacement download (F8, v0.3.6). */
export interface HeirInfo {
  /** Epoch ms the heir was seeded — the F13 grace window anchor. */
  seededAt: number;
  /** Which URL rung created it: the original URL or finalUrl. */
  rung: 'url' | 'final';
  /**
   * true when the download we replaced was itself an HTML document — the
   * F8 canary only fires when the ORIGINAL was not (an .html download that
   * restarts as .html is not an error page).
   */
  wasHtml: boolean;
  /** How many canary recoveries this chain already used (bounded to 1). */
  canaryCount: number;
}

/** Per-download watchdog bookkeeping (persisted in storage.local). */
export interface TrackedDownload {
  id: number;
  /** Hostname only — never the full URL (privacy, docs/design.md §5). */
  host: string;
  /** Last sampled bytesReceived — the baseline for progress detection. */
  lastBytes: number;
  /** Epoch ms of the last observed byte progress (resets attempts). */
  lastProgressAt: number;
  /** Ladder attempts in the current no-progress window. */
  attempts: number;
  /** Epoch ms before which the next ladder attempt must not fire. */
  nextAttemptAt: number;
  /** true when the user paused it themselves — we must not touch it. */
  pausedByUser: boolean;
  /** true while OUR kick is mid-flight (we paused, resume pending). */
  wePaused: boolean;
  /** true once attempts are exhausted — leave it to the human. */
  givenUp: boolean;
  /** Most invasive rung used on this download so far. */
  lastAction?: LadderAction;
  /** Epoch ms of the last ladder action (kick-staleness rescue, D48). */
  lastActionAt?: number;
  /**
   * true once a resume actually errored (e.g. Chromium's canResume
   * refusal): further resume attempts are pointless — escalate (D45).
   */
  escalate?: boolean;
  /**
   * Consecutive ticks this id was absent from the snapshot (F2, v0.3.5).
   * Forgetting requires PRUNE_AFTER_MISS_TICKS misses plus a failed by-ID
   * probe — a single under-reporting search must never cause amnesia.
   */
  missTicks?: number;
  /**
   * Composite fingerprint captured at seeding (F14, v0.4.0): the item's
   * startTime (epoch ms) and totalBytes. Stored WITHOUT the URL (D16 —
   * host is already on the record, and URLs are never persisted). Every
   * by-ID probe hit is validated against it: the docs say ids are
   * persistent across sessions, but if an id ever points at a DIFFERENT
   * download (profile reset, exotic browser, corruption), the mismatch
   * re-seeds fresh bookkeeping instead of trusting stale counters.
   * Absent when the browser reported no startTime at seeding time —
   * validation then fails open, like an unreported danger verdict.
   */
  fp?: { startedAt: number; totalBytes: number };
  /**
   * Set while this download is a restart heir: it replaces a download we
   * cancelled and re-downloaded (D45). Carries the F8 URL-ladder context
   * (rung, original HTML-ness, canary budget) and anchors the F13 grace
   * window. Cleared with the record itself (complete / erased / replaced).
   */
  heir?: HeirInfo;
  /**
   * Why this download was handed back to the user instead of being given
   * up on budget: 'policy' (F12), 'scheme' (F9) or 'size' (I-11, v0.7.0 —
   * over the restart size cap). Set once, then the popup surfaces the
   * reason; no further ladder attempts either way. 'size' is the only one
   * with an escape hatch: the popup's manual restart button.
   */
  handsOff?: 'policy' | 'scheme' | 'size';
  /**
   * I-10 (v0.7.0): the rolling rate-measurement anchor — when this window
   * is TRICKLE_WINDOW_MS old, decide() compares the byte delta against the
   * trickle floor. Rolled forward whenever the rate is healthy (or no
   * window exists yet); frozen while a trickle verdict is acting, so the
   * ladder converges to give-up instead of being reset by slow progress.
   */
  rateWindowAt?: number;
  rateWindowBytes?: number;
}

/** Circuit-breaker bookkeeping for one host. */
export interface DomainCircuit {
  count: number;
  /** Epoch ms after which the circuit half-opens (one probe allowed). */
  until: number;
}

/** Lifetime counters, shown in the popup. */
export interface WatchdogStats {
  /** Downloads that started moving again after we acted. */
  recovered: number;
  /** Downloads we gave up on (attempts exhausted). */
  givenUp: number;
  /** Ladder actions executed, per rung. */
  actions: Record<LadderAction, number>;
}

/** Connectivity snapshot persisted with the state (R1 recovery sweep, D46). */
export interface NetState {
  /** Last connectivity the tick observed (navigator.onLine). */
  online: boolean;
  /** Epoch ms when the watchdog first saw the network go down (0 = online). */
  offlineSince: number;
  /**
   * Epoch ms of the offline → online transition we observed (F10, v0.3.6).
   * The first ladder acts after a reconnect wait out RECONNECT_SETTLE_MS
   * from this moment; absent/0 = long settled.
   */
  onlineSince?: number;
  /**
   * I-6 (v0.5.0): true while the tick ignores the offline signal —
   * navigator.onLine has claimed offline for longer than
   * OFFLINE_SUSPECT_MS with downloads still tracked (the VPN/virtual-
   * adapter stuck-false mode), so the ladder keeps working instead of
   * holding forever. Cleared the moment onLine reports true again.
   */
  suspect?: boolean;
}

/** Root of everything the watchdog persists. */
export interface WatchdogState {
  version: number;
  downloads: Record<string, TrackedDownload>;
  domains: Record<string, DomainCircuit>;
  stats: WatchdogStats;
  /** Optional: state written by v0.3.2 has no net block — treated as online. */
  net?: NetState;
  /**
   * Epoch ms of the last completed tick (F11, v0.3.6). A tick-to-tick gap
   * beyond the clock-jump threshold means the machine slept — stall
   * windows are rebased on wake so sleep time is never mistaken for a
   * stall. Absent on first run (nothing to compare against).
   */
  lastTickAt?: number;
  updatedAt: number;
}

/** Heartbeat record — proof of life for the popup. */
export interface Heartbeat {
  at: number;
  ok: boolean;
  note?: string;
}

/** One entry of the popup's "needs attention" list. */
export interface StalledItem {
  id: number;
  name: string;
  host: string;
  status:
    | 'stalled'
    | 'recovering'
    | 'given-up'
    | 'paused-by-you'
    | 'needs-user'
    /**
     * F13/F17 (v0.4.0): a restart heir inside its grace window at 0 B/s —
     * most likely the "Ask where to save" picker is open. Informational:
     * excluded from the badge count, shown in the popup with guidance.
     */
    | 'picker-pending';
  /**
   * When status is 'needs-user': why Unstall stepped aside — 'danger' (F7:
   * Safe Browsing hold), 'scheme' (F9: blob/data download), 'policy' (F12:
   * forbidden / security block) or 'size' (I-11, v0.7.0: over the restart
   * cap). Rendered as the pill label + hint.
   */
  reason?: 'danger' | 'scheme' | 'policy' | 'size';
  /** true when the download lives in a private/incognito window (F18). */
  incognito?: boolean;
  /**
   * The download's URL, attached whenever it is a plain http(s) link
   * (I-8, v0.7.0) — the popup offers curl/aria2c copy actions for
   * stalled and handed-off downloads. blob:/data:/filesystem: links are
   * page-tied and never carry it. In-memory only, exactly like the
   * referrer: sent to the popup, never persisted (D16).
   */
  url?: string;
  /**
   * The raw interrupt reason, set while the item is interrupted (I-1,
   * v0.6.0). The popup translates it through reasonKey(); codes outside
   * the map display as-is. The copyable report keeps the raw code.
   */
  interruptReason?: string;
  /**
   * The download's referrer, set only when the server refused the
   * request (SERVER_FORBIDDEN) and the page that started it is known
   * (I-7, v0.6.0) — the popup offers to open that page (tabs.create,
   * no permission). In-memory only, like `url` on the view: sent to the
   * popup, never persisted (D16).
   */
  referrer?: string;
}

/** Payload the background answers the popup with. */
export interface StatusReport {
  version: string;
  enabled: boolean;
  heartbeat: Heartbeat | null;
  watching: number;
  needsAttention: number;
  stalled: StalledItem[];
  stats: WatchdogStats;
  /**
   * F18 (v0.4.0): the profile context the popup is looking from —
   * `incognitoAllowed` is undefined when the browser does not expose the
   * query (feature-detected, never a guess).
   */
  profile?: { incognitoAllowed?: boolean };
}

/** Diagnostic log levels (D47). */
export type DiagLevel = 'debug' | 'info' | 'warn' | 'error';

/** One diagnostic event — the extension's black-box flight recorder. */
export interface DiagEntry {
  /** Epoch ms. */
  t: number;
  level: DiagLevel;
  /** Dotted event name, e.g. 'dl.act' or 'net.online'. */
  event: string;
  /** Small, PII-free context (ids, hosts, byte counts, error strings). */
  data?: Record<string, unknown>;
}

/** Payload the background answers the popup's diagnostics request with. */
export interface DiagReport {
  version: string;
  generatedAt: number;
  entries: DiagEntry[];
  /** Pre-rendered plain-text report (what "Copy diagnostics" copies). */
  report: string;
}
