/** Shared domain types for the watchdog. */

export type DownloadState = 'in_progress' | 'interrupted' | 'complete';

/** The rungs of the resume ladder, least to most invasive. */
export type LadderAction = 'resume' | 'kick' | 'restart';

/** Class of an interrupt reason: how we may respond to it. */
export type InterruptClass = 'recoverable' | 'fatal' | 'user';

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
}

/** Root of everything the watchdog persists. */
export interface WatchdogState {
  version: number;
  downloads: Record<string, TrackedDownload>;
  domains: Record<string, DomainCircuit>;
  stats: WatchdogStats;
  /** Optional: state written by v0.3.2 has no net block — treated as online. */
  net?: NetState;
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
  status: 'stalled' | 'recovering' | 'given-up' | 'paused-by-you';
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
