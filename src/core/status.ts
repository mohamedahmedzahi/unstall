import { baseName } from './sampler';
import type { DownloadItemView, Settings, StalledItem, WatchdogState } from './types';

/**
 * The needs-attention list: live in-progress downloads whose last byte
 * progress is older than the stall threshold. Pure, and the single source
 * for both the popup's list and the toolbar badge (D26) — they can never
 * disagree about what needs attention.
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
