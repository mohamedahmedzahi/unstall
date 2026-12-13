import { describe, expect, it } from 'vitest';
import { performAction } from '../src/core/ladder';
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
