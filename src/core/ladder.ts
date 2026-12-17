import type { DownloadsApi } from './downloads-api';
import { isOpaqueScheme, looksLikeHtml } from './sampler';
import type { DownloadItemView, LadderAction, TrackedDownload } from './types';

export interface LadderResult {
  ok: boolean;
  error?: string;
  /** For restart: the id of the replacement download. */
  newId?: number;
  /** For restart (F8): which URL rung this attempt used. */
  rung?: 'url' | 'final';
  /** For restart (F8): whether the replaced download was itself HTML —
   *  the canary must not fire when the original legitimately was one. */
  wasHtml?: boolean;
}

/**
 * Execute one rung of the resume ladder. All side effects on the browser's
 * download manager live here; `api` is injected so tests can simulate it.
 */
export async function performAction(
  action: LadderAction,
  tracked: TrackedDownload,
  item: DownloadItemView,
  api: DownloadsApi,
): Promise<LadderResult> {
  try {
    switch (action) {
      case 'resume': {
        // Cheapest rung. On an interrupted download, resume() re-requests.
        await api.resume(item.id);
        return { ok: true };
      }
      case 'kick': {
        // Set the flag BEFORE pausing, so our own onChanged handler
        // recognizes this pause as ours, not the user's (D18).
        tracked.wePaused = true;
        try {
          await api.pause(item.id);
        } catch {
          // Already paused or already gone — resume is still worth a try.
        }
        try {
          await api.resume(item.id);
          return { ok: true };
        } catch (err) {
          tracked.wePaused = false;
          return { ok: false, error: String(err) };
        }
      }
      case 'restart': {
        // We never persist URLs (privacy) — fetch the item fresh, now.
        const [fresh] = await api.search({ id: item.id });
        if (!fresh || !fresh.url) return { ok: false, error: 'url-unavailable' };
        // F9 (v0.3.6): blob:/data:/filesystem: URLs are renderer-scoped; a
        // fresh download() from the service worker cannot reproduce them.
        // Refuse BEFORE cancelling anything — the detector also classifies
        // these hands-off; this guard is the belt-and-braces so a routing
        // mistake can never cancel a download we cannot replace.
        if (isOpaqueScheme(fresh.url)) {
          return { ok: false, error: 'scheme-unsupported' };
        }
        // F8 (v0.3.6): the URL ladder. Attempt N restarts from the original
        // URL; attempt N+1 alternates to finalUrl — the redirect target the
        // page context actually used. Extension-initiated downloads lose the
        // page's cookies/Referer (Round2#4), so one rung often 403s or
        // returns an HTML login page while the other works; alternating
        // covers both. The rung only exists when finalUrl is present AND
        // distinct: a download interrupted before following any redirect
        // reports finalUrl === url (or empty) — retrying it via the
        // "finalUrl" rung would burn an identical attempt (review round 2).
        const finalAvailable =
          !!fresh.finalUrl && fresh.finalUrl !== fresh.url && !isOpaqueScheme(fresh.finalUrl);
        const useFinal = finalAvailable && tracked.attempts % 2 === 1;
        const url = useFinal ? fresh.finalUrl! : fresh.url;
        const rung: 'url' | 'final' = useFinal ? 'final' : 'url';
        const wasHtml = looksLikeHtml(fresh);
        await api.cancel(item.id);
        let newId: number;
        try {
          newId = await api.download({ url, filename: fresh.filename });
        } catch {
          // Some browsers reject a filename on re-download — fall back to
          // letting the browser name it (a "(n)" copy is acceptable here).
          newId = await api.download({ url });
        }
        return { ok: true, newId, rung, wasHtml };
      }
    }
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}
