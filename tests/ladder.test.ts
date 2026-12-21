import { describe, expect, it } from 'vitest';
import { buildRestartOptions, performAction } from '../src/core/ladder';
import type { RestartCtx } from '../src/core/ladder';
import type { DownloadsApi } from '../src/core/downloads-api';
import type { DownloadItemView, TrackedDownload } from '../src/core/types';

const tracked = (over: Partial<TrackedDownload> = {}): TrackedDownload => ({
  id: 1,
  host: 'cdn.example',
  lastBytes: 1000,
  lastProgressAt: Date.now() - 200_000,
  attempts: 0,
  nextAttemptAt: 0,
  pausedByUser: false,
  wePaused: false,
  givenUp: false,
  ...over,
});

const item = (over: Partial<DownloadItemView> = {}): DownloadItemView => ({
  id: 1,
  state: 'in_progress',
  paused: false,
  bytesReceived: 1000,
  totalBytes: 10_000,
  url: 'https://cdn.example/f.zip',
  host: 'cdn.example',
  filename: 'f.zip',
  reason: '',
  ...over,
});

function fakeApi(over: Partial<DownloadsApi> = {}): DownloadsApi {
  return {
    search: async () => [item()],
    pause: async () => {},
    resume: async () => {},
    cancel: async () => {},
    download: async () => 42,
    ...over,
  };
}

describe('performAction', () => {
  it('resume only resumes', async () => {
    const calls: string[] = [];
    const t = tracked();
    const res = await performAction(
      'resume',
      t,
      item(),
      fakeApi({
        resume: async () => {
          calls.push('resume');
        },
      }),
    );
    expect(res.ok).toBe(true);
    expect(calls).toEqual(['resume']);
    expect(t.wePaused).toBe(false);
  });

  it('kick flags itself BEFORE pausing (D18 pause attribution)', async () => {
    const order: string[] = [];
    const t = tracked();
    const res = await performAction(
      'kick',
      t,
      item(),
      fakeApi({
        pause: async () => {
          order.push('pause');
          if (!t.wePaused) throw new Error('wePaused must be set before pause()');
        },
        resume: async () => {
          order.push('resume');
        },
      }),
    );
    expect(res.ok).toBe(true);
    expect(order).toEqual(['pause', 'resume']);
  });

  it('kick survives a pause error (already paused or gone)', async () => {
    const res = await performAction(
      'kick',
      tracked(),
      item(),
      fakeApi({
        pause: async () => {
          throw new Error('already paused');
        },
      }),
    );
    expect(res.ok).toBe(true);
  });

  it('kick reports a failed resume and clears the flag', async () => {
    const t = tracked();
    const res = await performAction(
      'kick',
      t,
      item(),
      fakeApi({
        resume: async () => {
          throw new Error('resume rejected');
        },
      }),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('resume rejected');
    expect(t.wePaused).toBe(false);
  });

  it('restart cancels and re-downloads from the fresh URL', async () => {
    const calls: string[] = [];
    const res = await performAction(
      'restart',
      tracked(),
      item(),
      fakeApi({
        cancel: async (id) => {
          calls.push(`cancel:${id}`);
        },
        download: async (options) => {
          calls.push(`download:${options.url}:${options.filename ?? ''}`);
          return 42;
        },
      }),
    );
    expect(res.ok).toBe(true);
    expect(res.newId).toBe(42);
    expect(calls).toEqual(['cancel:1', 'download:https://cdn.example/f.zip:f.zip']);
  });

  it('restart falls back to a nameless download when the filename is rejected', async () => {
    const res = await performAction(
      'restart',
      tracked(),
      item(),
      fakeApi({
        download: async (options) => {
          if (options.filename) throw new Error('invalid filename');
          return 7;
        },
      }),
    );
    expect(res.ok).toBe(true);
    expect(res.newId).toBe(7);
  });

  it('restart fails cleanly when the URL is unavailable', async () => {
    const res = await performAction(
      'restart',
      tracked(),
      item(),
      fakeApi({ search: async () => [] }),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toBe('url-unavailable');
  });
});

describe('performAction restart — F8/F9 (v0.3.6)', () => {
  const itemWithFinal = () => item({ finalUrl: 'https://cdn.example/real.zip' });

  it('alternates: even attempts restart from url, odd from a distinct finalUrl', async () => {
    const calls: string[] = [];
    const res1 = await performAction('restart', tracked(), itemWithFinal(), fakeApi({
      search: async () => [itemWithFinal()],
      download: async (o) => {
        calls.push(o.url);
        return 42;
      },
    }));
    expect(res1.rung).toBe('url');
    expect(calls).toEqual(['https://cdn.example/f.zip']);

    const res2 = await performAction('restart', tracked({ attempts: 1 }), itemWithFinal(), fakeApi({
      search: async () => [itemWithFinal()],
      download: async (o) => {
        calls.push(o.url);
        return 43;
      },
    }));
    expect(res2.rung).toBe('final');
    expect(calls).toEqual(['https://cdn.example/f.zip', 'https://cdn.example/real.zip']);
  });

  it('skips the finalUrl rung when it is missing or identical — the DNS-failure case', async () => {
    // Interrupted before following any redirect: finalUrl === url (Chrome)
    // or empty. Retrying it as the "finalUrl" rung would burn an identical
    // attempt (review round 2's guard).
    for (const finalUrl of [undefined, 'https://cdn.example/f.zip']) {
      const res = await performAction('restart', tracked({ attempts: 1 }), item(), fakeApi({
        search: async () => [item({ finalUrl })],
        download: async (o) => o.url.length, // truthy id
      }));
      expect(res.ok).toBe(true);
      expect(res.rung).toBe('url');
    }
  });

  it('reports the replaced download’s HTML-ness for the canary', async () => {
    const res = await performAction('restart', tracked(), item(), fakeApi({
      search: async () => [item({ mime: 'text/html', filename: 'page.html' })],
      download: async () => 42,
    }));
    expect(res.wasHtml).toBe(true);

    const res2 = await performAction('restart', tracked(), item(), fakeApi({
      search: async () => [item({ mime: 'application/zip' })],
      download: async () => 43,
    }));
    expect(res2.wasHtml).toBe(false);
  });

  it('never restarts an opaque-scheme download — and never cancels it either (F9)', async () => {
    const calls: string[] = [];
    const res = await performAction('restart', tracked(), item(), fakeApi({
      search: async () => [item({ url: 'blob:https://example.com/uuid' })],
      cancel: async () => {
        calls.push('cancel');
      },
      download: async () => {
        calls.push('download');
        return 42;
      },
    }));
    expect(res.ok).toBe(false);
    expect(res.error).toBe('scheme-unsupported');
    expect(calls).toEqual([]); // refusing must not destroy the download
  });
});

describe('buildRestartOptions — I-4/I-9 (v0.5.0): the Firefox restart context', () => {
  const ctx = (over: Partial<RestartCtx> = {}): RestartCtx => ({
    isFirefox: false,
    incognitoAllowed: false,
    ...over,
  });

  it('Chromium restarts stay minimal: url + flat filename only', () => {
    const opts = buildRestartOptions(
      'https://cdn.example/f.zip',
      { filename: 'f.zip', incognito: true, referrer: 'https://example.com/page' },
      ctx(),
    );
    expect(opts).toEqual({ url: 'https://cdn.example/f.zip', filename: 'f.zip' });
  });

  it('Firefox preserves the private-window context when allowed there', () => {
    const opts = buildRestartOptions(
      'https://cdn.example/f.zip',
      { filename: 'f.zip', incognito: true },
      ctx({ isFirefox: true, incognitoAllowed: true }),
    );
    expect(opts.incognito).toBe(true);
  });

  it('Firefox without private-window access restarts in the normal context — fail soft, never a throw', () => {
    const opts = buildRestartOptions(
      'https://cdn.example/f.zip',
      { filename: 'f.zip', incognito: true },
      ctx({ isFirefox: true, incognitoAllowed: false }),
    );
    expect(opts.incognito).toBeUndefined();
  });

  it('Firefox carries the original Referer (MDN: allowed there since 70)', () => {
    const opts = buildRestartOptions(
      'https://cdn.example/f.zip',
      { filename: 'f.zip', referrer: 'https://example.com/page' },
      ctx({ isFirefox: true }),
    );
    expect(opts.headers).toEqual([{ name: 'Referer', value: 'https://example.com/page' }]);
  });

  it('no referrer → no headers', () => {
    const opts = buildRestartOptions(
      'https://cdn.example/f.zip',
      { filename: 'f.zip' },
      ctx({ isFirefox: true, incognitoAllowed: true }),
    );
    expect(opts.headers).toBeUndefined();
  });
});

describe('performAction restart — I-4/I-9 (v0.5.0)', () => {
  it('passes the Firefox context through to download()', async () => {
    const seen: any[] = [];
    const full = item({ incognito: true, referrer: 'https://example.com/page' });
    const res = await performAction(
      'restart',
      tracked(),
      full,
      fakeApi({
        search: async () => [full],
        download: async (options) => {
          seen.push(options);
          return 42;
        },
      }),
      { isFirefox: true, incognitoAllowed: true },
    );
    expect(res.ok).toBe(true);
    expect(seen[0]).toEqual({
      url: 'https://cdn.example/f.zip',
      filename: 'f.zip',
      incognito: true,
      headers: [{ name: 'Referer', value: 'https://example.com/page' }],
    });
  });

  it('the nameless fallback keeps the context — only the filename is dropped', async () => {
    const seen: any[] = [];
    const full = item({ incognito: true, referrer: 'https://example.com/page' });
    const res = await performAction(
      'restart',
      tracked(),
      full,
      fakeApi({
        search: async () => [full],
        download: async (options) => {
          if (options.filename) throw new Error('invalid filename');
          seen.push(options);
          return 7;
        },
      }),
      { isFirefox: true, incognitoAllowed: true },
    );
    expect(res.ok).toBe(true);
    expect(res.newId).toBe(7);
    expect(seen[0].filename).toBeUndefined();
    expect(seen[0].incognito).toBe(true);
    expect(seen[0].headers).toEqual([{ name: 'Referer', value: 'https://example.com/page' }]);
  });
});
