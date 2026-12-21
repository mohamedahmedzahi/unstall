import {
  DEFAULT_RESTART_CAP_MB,
  DEFAULT_STALL_AFTER_SEC,
  MAX_ATTEMPTS,
  POLL_INTERVAL_MIN,
  SETTINGS_KEY,
  TICK_ALARM_NAME,
} from './constants';
import type { Settings } from './types';

export { POLL_INTERVAL_MIN, TICK_ALARM_NAME };

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  stallAfterSec: DEFAULT_STALL_AFTER_SEC,
  maxAttempts: MAX_ATTEMPTS,
  experimentalRestart: false,
  autoRestart: true,
  // I-10 (v0.7.0): the trickle floor is opt-in — zero keeps
  // stall = zero-progress only.
  trickleFloorKbps: 0,
  // I-11 (v0.7.0): the auto-restart size cap. 500 MB default; 0 disables.
  restartCapMb: DEFAULT_RESTART_CAP_MB,
  // I-14 (v0.8.0): per-host rules over the automatic circuit breaker.
  domainBlocked: [],
  domainPinned: [],
  // I-15 (v0.8.0): quiet badge — only interrupt for human decisions.
  quietBadge: false,
};

/** Integer clamp with a fallback for values that are not usable at all. */
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** I-14 (v0.8.0): at most this many hosts per rule list. */
export const MAX_HOST_RULES = 200;

/**
 * I-14 (v0.8.0): normalize pasted input to the bare lowercase hostname —
 * "https://CDN.Example.com/path" → "cdn.example.com". Empty when the input
 * is not a hostname at all. Scheme/userinfo/path/port are stripped; IPv6
 * literals (colons) are intentionally out of scope, matching the hostnames
 * the sampler records.
 */
export function normalizeHost(raw: string): string {
  let s = raw.trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, ''); // scheme
  s = (s.split('/')[0] ?? '').split('?')[0]!.split('#')[0]!;
  s = s.split('@').pop() ?? ''; // userinfo
  s = s.split(':')[0] ?? ''; // port (and any IPv6 oddity)
  const host = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(s);
  return host && s.length <= 253 ? s : '';
}

/** I-14 (v0.8.0): a rule list is hostname-only, deduped, and capped. */
function sanitizeHosts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const host = normalizeHost(raw);
    if (host && !out.includes(host)) out.push(host);
    if (out.length >= MAX_HOST_RULES) break;
  }
  return out;
}

export async function getSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  const saved = stored[SETTINGS_KEY] as Partial<Settings> | undefined;
  const merged: Settings = { ...DEFAULT_SETTINGS, ...saved };

  // Guardrails: a corrupted value must never make the watchdog hyperactive.
  merged.stallAfterSec = clampInt(merged.stallAfterSec, 10, 3600, DEFAULT_STALL_AFTER_SEC);
  merged.maxAttempts = clampInt(merged.maxAttempts, 1, 20, MAX_ATTEMPTS);
  // D45: only an explicit false disables auto-restart; anything corrupted
  // (missing on pre-0.3.3 stores, non-boolean) falls back to ON.
  merged.autoRestart = merged.autoRestart !== false;
  // I-10 (v0.7.0): the trickle floor — 0 (off) to 1024 KB/s; anything
  // unreadable stays off (the conservative default).
  merged.trickleFloorKbps = clampInt(merged.trickleFloorKbps ?? 0, 0, 1024, 0);
  // I-11 (v0.7.0): the restart size cap — 0 (disabled) to 100 GB.
  merged.restartCapMb = clampInt(merged.restartCapMb ?? DEFAULT_RESTART_CAP_MB, 0, 100_000, DEFAULT_RESTART_CAP_MB);
  // I-14 (v0.8.0): host rules — hostname-only, deduped, capped; anything
  // unreadable is an empty list (no rules, the default behavior).
  merged.domainBlocked = sanitizeHosts(merged.domainBlocked);
  merged.domainPinned = sanitizeHosts(merged.domainPinned);
  // I-15 (v0.8.0): only an explicit true is quiet; anything corrupted
  // falls back to the loud default (a missed badge is worse than noise).
  merged.quietBadge = merged.quietBadge === true;

  // Debug knobs (test rig): invalid values fall back to "use the constant".
  if (merged.debugMaxAttempts !== undefined) {
    const clamped = clampInt(merged.debugMaxAttempts, 1, 50, 0);
    merged.debugMaxAttempts = clamped > 0 ? clamped : undefined;
  }
  if (
    merged.debugBackoffScheduleSec !== undefined &&
    (merged.debugBackoffScheduleSec.length === 0 ||
      merged.debugBackoffScheduleSec.some((s) => !Number.isFinite(s) || s < 1))
  ) {
    merged.debugBackoffScheduleSec = undefined;
  }
  return merged;
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
}
