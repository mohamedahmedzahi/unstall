import type { StalledItem } from './types';

/** Badge to draw on the toolbar icon; null = clear it. */
export interface BadgeState {
  text: string;
  color: 'amber' | 'red';
}

const AMBER = '#f0b429';
const RED = '#ef5350';

/**
 * Pure badge decision (D26): count downloads that need attention (excluding
 * ones the user paused themselves), amber while we are still working on
 * them, red once at least one was given up — or needs a USER decision
 * (F7/F9/F12, v0.3.6: danger hold, unrecoverable scheme, policy block);
 * those are at least as urgent as a give-up. A paused watchdog shows nothing.
 *
 * F17 (v0.4.0): 'picker-pending' heirs (a restart waiting for its first
 * byte or the Save-As picker) are INFORMATIONAL — they are deliberately
 * being waited on, so they do not light the badge; the popup still lists
 * them so the state is narrated.
 */
export function computeBadge(
  stalled: StalledItem[],
  enabled: boolean,
  /**
   * I-15 (v0.8.0): quiet mode — the badge lights only for downloads a
   * human must decide about ('needs-user') or that were given up on.
   * Stalls the ladder is still working on stay silent; the popup still
   * narrates them (this is a badge filter, not an attention filter).
   */
  quiet = false,
): BadgeState | null {
  if (!enabled) return null;
  const attention = stalled.filter(
    (s) => s.status !== 'paused-by-you' && s.status !== 'picker-pending',
  );
  const shown = quiet
    ? attention.filter((s) => s.status === 'needs-user' || s.status === 'given-up')
    : attention;
  if (shown.length === 0) return null;
  return {
    text: shown.length > 9 ? '9+' : String(shown.length),
    color:
      shown.some((s) => s.status === 'given-up' || s.status === 'needs-user')
        ? 'red'
        : 'amber',
  };
}

/**
 * Apply the badge to the toolbar icon. Feature-detects `action` (MV3) vs
 * `browserAction` (Firefox MV2). The badge is cosmetic — a failure here
 * must never break or delay a tick.
 */
export async function applyBadge(badge: BadgeState | null): Promise<void> {
  const action = (browser as any).action ?? (browser as any).browserAction;
  if (!action) return;
  try {
    if (!badge) {
      await action.setBadgeText({ text: '' });
      return;
    }
    await action.setBadgeText({ text: badge.text });
    await action.setBadgeBackgroundColor({ color: badge.color === 'red' ? RED : AMBER });
  } catch {
    // Badge problems must never break the watchdog.
  }
}
