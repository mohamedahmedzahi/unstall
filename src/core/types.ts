/** Shared types for the watchdog. Landed in Phase 0, wired in Phase 1. */

export type DownloadState =
  | 'in_progress'
  | 'interrupted'
  | 'complete'
  | 'paused';

/** One sample of a download, taken on each heartbeat. */
export interface DownloadSnapshot {
  id: number;
  state: DownloadState | string;
  bytesReceived: number;
  totalBytes?: number;
  /** Host only — never the full URL (privacy, see docs/design.md §5). */
  host?: string;
  /** true when the user paused it themselves — we must not touch it. */
  pausedByUser: boolean;
  sampledAt: number;
}

/** The rungs of the resume ladder, least to most invasive. */
export type LadderAction = 'resume' | 'kick' | 'restart';

/** Per-download watchdog bookkeeping (persisted in storage.local). */
export interface TrackedDownload {
  snapshot: DownloadSnapshot;
  /** Ladder attempts in the current no-progress window. */
  attempts: number;
  /** Epoch ms of the last attempt; next attempt allowed after backoff. */
  nextAttemptAt: number;
  /** Epoch ms of the last observed byte progress (resets attempts). */
  lastProgressAt: number;
  /** Most invasive rung used on this download so far. */
  lastAction?: LadderAction;
}

/** User-visible settings (Phase 2 options page; defaults only for now). */
export interface Settings {
  stallAfterSec: number;
  maxAttempts: number;
  backoffScheduleSec: readonly number[];
  skipAttemptsWhileOffline: boolean;
  domainCircuitBreaker: number;
}

/** Root of everything the watchdog persists. */
export interface WatchdogState {
  settings: Settings;
  downloads: Record<number, TrackedDownload>;
  /** Hosts whose circuit is open for this session. */
  openCircuits: string[];
}
