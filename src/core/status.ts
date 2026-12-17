import { baseName, dangerClear } from './sampler';
import type { DownloadItemView, Settings, StalledItem, WatchdogState } from './types';

/**
 * The needs-attention list: live in-progress downloads whose last byte
 * progress is older than the stall threshold, plus every tracked
 * interrupted download (D49: a dead download is attention-worthy the
 * moment it dies, not only once a stall window matures). Pure, and the
 * single source for both the popup's list and the toolbar badge (D26) —
 * they can never disagree about what needs attention.
 */
export function collectStalled(
  live: DownloadItemView[],
  state: WatchdogState,
  settings: Settings,
  now: number,
): StalledItem[] {
  const stalled: StalledItem[] = [];
  for (const item of live) {
    const tracked = state.downloads[String(item.id)];
    if (!tracked) continue;
    // F7 (v0.3.6): a Safe Browsing hold is attention-worthy the moment the
    // browser reports it — no stall window applies, because the fix IS a
    // user decision (accept or discard). Never auto-accept.
    if (!dangerClear(item.danger)) {
      stalled.push({
        id: item.id,
        name: item.filename || baseName(item.url) || tracked.host,
        host: tracked.host,
        status: 'needs-user',
        reason: 'danger',
      });
      continue;
    }
    if (item.state === 'interrupted') {
      // F9/F12 (v0.3.6): hands-off classifications surface with their
      // reason — these are not budget failures, they are "Unstall cannot
      // fix this, here is why".
      if (tracked.handsOff) {
        stalled.push({
          id: item.id,
          name: item.filename || baseName(item.url) || tracked.host,
          host: tracked.host,
          status: 'needs-user',
          reason: tracked.handsOff,
        });
        continue;
      }
      // Dead right now — no stall window applies.
      const status: StalledItem['status'] = tracked.givenUp
        ? 'given-up'
        : tracked.attempts > 0
          ? 'recovering'
          : 'stalled';
      stalled.push({
        id: item.id,
        name: item.filename || baseName(item.url) || tracked.host,
        host: tracked.host,
        status,
      });
      continue;
    }
    if (now - tracked.lastProgressAt <= settings.stallAfterSec * 1000) continue;
    const status: StalledItem['status'] = tracked.givenUp
      ? 'given-up'
      : tracked.pausedByUser
        ? 'paused-by-you'
        : tracked.attempts > 0
          ? 'recovering'
          : 'stalled';
    stalled.push({
      id: item.id,
      name: item.filename || baseName(item.url) || tracked.host,
      host: tracked.host,
      status,
    });
  }
  return stalled.reverse(); // most recently started downloads first
}
