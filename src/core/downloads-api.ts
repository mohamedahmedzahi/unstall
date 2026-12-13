import { toView } from './sampler';
import type { DownloadItemView } from './types';

/**
 * The slice of the downloads API the watchdog uses. Injected into the
 * ladder so unit tests can simulate a browser without one.
 */
export interface DownloadsApi {
  search(query: Record<string, unknown>): Promise<DownloadItemView[]>;
  pause(id: number): Promise<void>;
  resume(id: number): Promise<void>;
  cancel(id: number): Promise<void>;
  download(options: { url: string; filename?: string }): Promise<number>;
}

/** The real browser implementation (`browser` is auto-imported by WXT). */
export const browserDownloads: DownloadsApi = {
  search: async (query) => {
    const raw = await browser.downloads.search(query as never);
    return (raw as any[]).map(toView);
  },
  pause: (id) => browser.downloads.pause(id) as Promise<void>,
  resume: (id) => browser.downloads.resume(id) as Promise<void>,
  cancel: (id) => browser.downloads.cancel(id) as Promise<void>,
  download: (options) =>
    browser.downloads.download(options as never) as Promise<number>,
};
