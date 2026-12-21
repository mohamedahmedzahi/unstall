import { ADOPT_STARTED_WITHIN_MS, POLICY_ATTEMPT_CAP } from './constants';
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
  // Browsers report startTime as an ISO string (Chrome) or Date-able value
  // (Firefox); keep undefined when absent or unparseable.
  const startedAt = raw.startTime ? new Date(raw.startTime).getTime() : undefined;
  // F20 (v0.4.0): endTime is set once a download completes or fails — the
  // moment that anchors the adoption window. Absent while still live.
  const endedAt = raw.endTime ? new Date(raw.endTime).getTime() : undefined;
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
    // F7 (v0.3.6): Chrome's danger verdict; undefined when not reported
    // (Firefox) — a missing verdict is never a hold.
    danger: typeof raw.danger === 'string' ? raw.danger : undefined,
    // F8 (v0.3.6): the post-redirect URL and MIME type, for the restart
    // URL ladder and the HTML canary. Absent when the browser does not
    // report them (Firefox finalUrl) or before headers arrive (mime).
    finalUrl: typeof raw.finalUrl === 'string' ? raw.finalUrl : undefined,
    mime: typeof raw.mime === 'string' ? raw.mime : undefined,
    // F18 (v0.4.0): private-window download flag (Chrome reports it;
    // Firefox may not). undefined = not reported, never a guess.
    incognito: typeof raw.incognito === 'boolean' ? raw.incognito : undefined,
    // I-4 (v0.5.0): the referrer, for Firefox's Referer-preserving
    // restarts. undefined = not reported. In-memory only (D16) — like
    // url, never persisted.
    referrer: typeof raw.referrer === 'string' ? raw.referrer : undefined,
    // I-3 (v0.6.0): Chrome's initiator field — byExtensionId is the
    // extension that STARTED this download (M-3: initiator, never the
    // canceller), so `=== runtime.id` recognizes our own diagnostics
    // export. Firefox never reports it — the reserved filename prefix is
    // the fallback there. undefined = not reported. In-memory only.
    byExtensionId: typeof raw.byExtensionId === 'string' ? raw.byExtensionId : undefined,
    startedAt: Number.isFinite(startedAt) ? startedAt : undefined,
    endedAt: Number.isFinite(endedAt) ? endedAt : undefined,
  };
}

/**
 * Which sampled items does the watchdog care about? Everything in progress,
 * plus interrupted downloads we already track (reviving them is our job) —
 * and, since D50, interrupted downloads we never tracked: adoption. The
 * 2026-12-16 field log showed a download interrupted while its bookkeeping
 * was missing (state race, SW-death gap, extension reload) is invisible to
 * every recovery path forever. We adopt an untracked interrupted download
 * only when its reason is recoverable AND it FAILED within the adoption
 * window (F20: endTime when the browser reports it, startTime as the
 * backstop — a 30-h marathon download that failed an hour ago is adoptable;
 * one that failed 25 h ago stays untouched), and user cancels are
 * classified out.
 */
export function filterRelevant(
  items: DownloadItemView[],
  trackedIds: ReadonlySet<number>,
  now: number = Date.now(),
): DownloadItemView[] {
  return items.filter((item) => {
    if (item.state === 'in_progress') return true;
    if (item.state !== 'interrupted') return false;
    if (trackedIds.has(item.id)) return true;
    if (classifyInterrupt(item.reason) !== 'recoverable') return false;
    const failedAt = item.endedAt ?? item.startedAt;
    return failedAt !== undefined && now - failedAt <= ADOPT_STARTED_WITHIN_MS;
  });
}

/**
 * F7 (v0.3.6): danger values we may act under. 'safe' and 'accepted' are
 * the documented clear verdicts; 'allowlistedByPolicy' is the enterprise
 * equivalent of accepted (a decision was made by a higher authority).
 * Everything else — file/url/content/uncommon/host/unwanted and the async
 * scanning states — is a hold awaiting a USER decision: we surface it,
 * never act, never call acceptDanger().
 */
const DANGER_CLEAR = new Set(['safe', 'accepted', 'allowlistedByPolicy']);

/** True when the item is not danger-held (or the browser reports no danger). */
export function dangerClear(danger?: string): boolean {
  if (!danger) return true;
  return DANGER_CLEAR.has(danger);
}

/**
 * F9 (v0.3.6): URL schemes whose downloads are tied to the context that
 * created them. A blob:/data:/filesystem: download cannot be re-created
 * by the extension's own download() call — the bytes live in a renderer
 * the SW cannot reach. Never restart these; hand them to the user with a
 * reason instead.
 */
export function isOpaqueScheme(url: string): boolean {
  return /^(blob|data|filesystem):/i.test(url);
}

/**
 * F8 (v0.3.6): does this item look like an HTML document? The restart
 * canary's trigger — a server that answers our extension-context request
 * with a login/error page saves text/html where the file should be.
 */
export function looksLikeHtml(item: Pick<DownloadItemView, 'mime' | 'filename'>): boolean {
  const mime = (item.mime ?? '').toLowerCase();
  if (mime.startsWith('text/html') || mime === 'application/xhtml+xml') return true;
  return /\.(html?|xhtml)$/i.test(item.filename ?? '');
}

/**
 * Classify an interrupt reason: can a bounded ladder attempt help?
 * Unknown reasons get one bounded attempt; FILE_* and friends do not.
 * `heir` adds F12 (v0.3.6) context: a SERVER_FORBIDDEN on a download WE
 * re-created (extension context, no page cookies) is a policy-class
 * refusal — the ladder gets one alternate-URL probe, not 8 attempts.
 */
export function classifyInterrupt(reason: string, heir = false): InterruptClass {
  const r = (reason ?? '').toUpperCase();
  if (r.startsWith('USER_')) return 'user';
  if (SECURITY_BLOCK_REASONS.has(r)) return 'policy';
  if (heir && r === 'SERVER_FORBIDDEN') return 'policy';
  if (r.startsWith('NETWORK_') || r.startsWith('SERVER_') || r === 'CRASH') {
    return 'recoverable';
  }
  if (r === '') return 'recoverable';
  return 'fatal';
}

/**
 * F12 (v0.3.6): browser security blocks — the file itself was refused
 * (Safe Browsing verdict, enterprise DownloadRestrictions, failed security
 * scan). No probe: a restart would re-download the very bytes the browser
 * just refused, which is both pointless and the wrong direction for a
 * security tool. Hands-off immediately, surfaced with a reason.
 */
const SECURITY_BLOCK_REASONS = new Set([
  'FILE_VIRUS_INFECTED',
  'FILE_BLOCKED',
  'FILE_SECURITY_CHECK_FAILED',
]);

/**
 * F12 (v0.3.6): how many total attempts a policy-class interrupt may cost.
 * Security blocks: 0 (never restart). Forbidden heirs: POLICY_ATTEMPT_CAP
 * (the two restart rungs — the second one is the probe).
 */
export function policyAttemptCap(reason: string): number {
  return SECURITY_BLOCK_REASONS.has((reason ?? '').toUpperCase()) ? 0 : POLICY_ATTEMPT_CAP;
}
