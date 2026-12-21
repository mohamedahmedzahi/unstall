import { toView } from './sampler';
import type { DownloadItemView } from './types';

/**
 * Options for re-creating a download. Only `url` and `filename` are
 * cross-browser; `incognito` (Firefox 57+) associates the re-download
 * with a private browsing session, and `headers` may carry the original
 * Referer on Firefox 70+ (Chrome restricts headers to the XHR allow-list
 * and throws on Referer). Callers assemble these via the ladder's
 * buildRestartOptions() — never inline.
 */
export interface DownloadOptions {
  url: string;
  filename?: string;
  /** Firefox only: run the re-download in the private-browsing session. */
  incognito?: boolean;
  /** Firefox only; the Referer-preserving restart (I-4, v0.5.0). */
  headers?: { name: string; value: string }[];
}

/**
 * The slice of the downloads API the watchdog uses. Injected into the
 * ladder so unit tests can simulate a browser without one.
 */
export interface DownloadsApi {
  search(query: Record<string, unknown>): Promise<DownloadItemView[]>;
  pause(id: number): Promise<void>;
  resume(id: number): Promise<void>;
  cancel(id: number): Promise<void>;
  download(options: DownloadOptions): Promise<number>;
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

/**
 * I-4/I-9 (v0.5.0): is this a Firefox build? The Firefox manifest
 * carries `browser_specific_settings` (the gecko block in wxt.config.ts)
 * and the Chromium one does not — a build-time fact no runtime quirk can
 * flip. Computed once per service-worker life by the caller.
 */
export function isFirefoxRuntime(): boolean {
  try {
    return (
      (browser.runtime.getManifest() as Record<string, unknown>)
        .browser_specific_settings !== undefined
    );
  } catch {
    return false;
  }
}

/**
 * I-9 (v0.5.0): may we re-create downloads inside private windows?
 * Firefox's downloads.download({ incognito: true }) — and any private
 * download at all — requires the user's "Run in Private Windows: Allow".
 * Feature-detected and failing closed: any error or absent API means
 * "no", so a restart falls back to the normal context instead of
 * throwing. Re-checked per restart, because the user can flip the
 * toggle mid-session.
 */
export async function incognitoAllowedNow(): Promise<boolean> {
  try {
    const anyExt = (browser as any).extension;
    if (anyExt && typeof anyExt.isAllowedIncognitoAccess === 'function') {
      return (await anyExt.isAllowedIncognitoAccess()) === true;
    }
  } catch {
    // The query itself failing is a legitimate "no".
  }
  return false;
}
