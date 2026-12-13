import type { DownloadsApi } from './downloads-api';
import type { DownloadItemView, LadderAction, TrackedDownload } from './types';

export interface LadderResult {
  ok: boolean;
  error?: string;
  /** For restart: the id of the replacement download. */
  newId?: number;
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
        await api.cancel(item.id);
        let newId: number;
        try {
          newId = await api.download({ url: fresh.url, filename: fresh.filename });
        } catch {
          // Some browsers reject a filename on re-download — fall back to
          // letting the browser name it (a "(n)" copy is acceptable here).
          newId = await api.download({ url: fresh.url });
        }
        return { ok: true, newId };
      }
    }
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}
