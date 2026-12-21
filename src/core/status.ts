import { HEIR_GRACE_MS } from './constants';
import { baseName, dangerClear, isOpaqueScheme } from './sampler';
import type { DownloadItemView, Settings, StalledItem, WatchdogState } from './types';

/**
 * The needs-attention list: live in-progress downloads whose last byte
 * progress is older than the stall threshold, plus every tracked
 * interrupted download (D49: a dead download is attention-worthy the
 * moment it dies, not only once a stall window matures). Pure, and the
 * single source for both the popup's list and the toolbar badge (D26) —
 * they can never disagree about what needs attention.
 *
 * F17/F18 (v0.4.0): in-grace restart heirs surface as 'picker-pending'
 * (informational — the badge excludes them), and every item carries the
 * private-window flag for the popup to show.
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
    // I-14 (v0.8.0): a blocked host is never managed — it must not light
    // the badge or the attention list either (D26/D29: the two views
    // cannot disagree with the ladder's own 'domain-blocked' ignore).
    if ((settings.domainBlocked ?? []).includes(tracked.host)) continue;
    const incognito = item.incognito === true ? { incognito: true } : {};
    // I-8 (v0.7.0): plain http(s) links carry the URL for the popup's
    // curl/aria2c escape hatch. Opaque schemes are page-tied — a CLI copy
    // is useless there (F9), and in-memory-only means D16 still holds.
    const withUrl =
      item.url && !isOpaqueScheme(item.url)
        ? { url: item.url }
        : {};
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
        ...incognito,
        ...withUrl,
      });
      continue;
    }
    if (item.state === 'interrupted') {
      // I-1/I-7 (v0.6.0): the raw reason for the popup's plain-English
      // line — and, for a 403 whose source page is known, the "open the
      // page that started it" out.
      const interrupt = {
        ...(item.reason ? { interruptReason: item.reason } : {}),
        ...(item.reason === 'SERVER_FORBIDDEN' && item.referrer
          ? { referrer: item.referrer }
          : {}),
      };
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
          ...incognito,
          ...withUrl,
          ...interrupt,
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
        ...incognito,
        ...withUrl,
        ...interrupt,
      });
      continue;
    }
    if (now - tracked.lastProgressAt <= settings.stallAfterSec * 1000) continue;
    // F13/F17 (v0.4.0): a restart heir inside its grace window is sitting
    // at 0 B/s most likely because the "Ask where to save" picker is open
    // — kicking it cannot help and the pickers must not be fought. The
    // decide() side already exempts it; the display side now says what it
    // IS instead of showing a misleading "stalled" pill.
    if (tracked.heir && now - tracked.heir.seededAt < HEIR_GRACE_MS) {
      stalled.push({
        id: item.id,
        name: item.filename || baseName(item.url) || tracked.host,
        host: tracked.host,
        status: 'picker-pending',
        ...incognito,
      });
      continue;
    }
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
      ...incognito,
      ...withUrl,
    });
  }
  return stalled.reverse(); // most recently started downloads first
}

/**
 * F16 (v0.4.0): which download should the resume probe target? Preference:
 * a TRACKED interrupted download (we know its host and history — the
 * report line gains context), then any other interrupted item in the
 * snapshot; undefined when nothing interrupted exists to probe. Pure —
 * the background performs the probe and the popup just shows what came
 * back.
 *
 * v0.4.1 (field finding 3): NEWEST first, both tiers. v0.4.0 sorted
 * oldest-first, so the field probe's first press hit an ancient dead
 * download (#383, weeks old) instead of the one the user was actually
 * looking at (#948, seconds old) and returned Chromium's refusal about a
 * file they had never seen. The newest interrupted download is the one a
 * human pressing the button means.
 */
export function pickProbeTarget(
  live: DownloadItemView[],
  state: WatchdogState,
): number | undefined {
  const trackedInterrupted = live
    .filter((item) => item.state === 'interrupted' && state.downloads[String(item.id)])
    .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  if (trackedInterrupted.length > 0) return trackedInterrupted[0]!.id;
  const anyInterrupted = live
    .filter((item) => item.state === 'interrupted')
    .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return anyInterrupted[0]?.id;
}
