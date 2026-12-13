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
   * Ladder rung 3 (cancel + re-download from scratch). Off by default:
   * it discards partial bytes, so it must never surprise anyone.
   */
  experimentalRestart: boolean;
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

/** Root of everything the watchdog persists. */
export interface WatchdogState {
  version: number;
  downloads: Record<string, TrackedDownload>;
  domains: Record<string, DomainCircuit>;
  stats: WatchdogStats;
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
