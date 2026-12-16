import type { DownloadItemView, InterruptClass } from './types';

/** Hostname of a download URL ('(none)' for opaque URLs like blob:). */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname || '(none)';
  } catch {
    return '(invalid)';
  }
}

/** Basename of a path, tolerating Windows and POSIX separators. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * Normalize a raw browser DownloadItem (Chrome or Firefox flavor) into our
 * view. Deliberately loose typing: the two browsers disagree on optional
 * fields, and everything we rely on is validated here.
 */
export function toView(raw: any): DownloadItemView {
  return {
    id: raw.id,
    state: raw.state,
    paused: !!raw.paused,
    bytesReceived: Number(raw.bytesReceived) || 0,
    totalBytes: Number(raw.totalBytes) || 0,
    url: typeof raw.url === 'string' ? raw.url : '',
    host: hostOf(typeof raw.url === 'string' ? raw.url : ''),
    filename: typeof raw.filename === 'string' ? baseName(raw.filename) : undefined,
    // Chrome calls it interruptReason; Firefox calls it error.
    reason: String(raw.interruptReason ?? raw.error ?? ''),
    // Chrome and Firefox both expose canResume; keep undefined when absent.
    canResume: typeof raw.canResume === 'boolean' ? raw.canResume : undefined,
  };
}

/**
 * Which sampled items does the watchdog care about? Everything in progress,
 * plus interrupted downloads we already track (reviving them is our job).
 */
export function filterRelevant(
  items: DownloadItemView[],
  trackedIds: ReadonlySet<number>,
): DownloadItemView[] {
  return items.filter(
    (item) =>
      item.state === 'in_progress' || (item.state === 'interrupted' && trackedIds.has(item.id)),
  );
}

/**
 * Classify an interrupt reason: can a bounded ladder attempt help?
 * Unknown reasons get one bounded attempt; FILE_* and friends do not.
 */
export function classifyInterrupt(reason: string): InterruptClass {
  const r = (reason ?? '').toUpperCase();
  if (r.startsWith('USER_')) return 'user';
  if (r.startsWith('NETWORK_') || r.startsWith('SERVER_') || r === 'CRASH') {
    return 'recoverable';
  }
  if (r === '') return 'recoverable';
  return 'fatal';
}
