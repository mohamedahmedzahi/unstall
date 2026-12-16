import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIAGLOG_KEY, DIAGLOG_MAX_ENTRIES } from '../src/core/constants';
import { DEFAULT_SETTINGS } from '../src/core/config';
import { emptyState, seedTrack } from '../src/core/state';
import { renderDiagReport } from '../src/core/diaglog';
import type { DiagEntry, DownloadItemView } from '../src/core/types';

/** Minimal storage.local stub — a plain in-memory map (config.test.ts style). */
const store = new Map<string, unknown>();

/** Fresh module per test: the diaglog keeps in-memory state (the buffer). */
let diaglog: typeof import('../src/core/diaglog');

beforeEach(async () => {
  store.clear();
  (globalThis as any).browser = {
    storage: {
      local: {
        get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) store.set(k, v);
        },
        remove: async (key: string) => {
          store.delete(key);
        },
      },
    },
  };
  vi.resetModules();
  diaglog = await import('../src/core/diaglog');
});

afterEach(() => {
  delete (globalThis as any).browser;
});

describe('diaglog ring buffer (D47)', () => {
  it('persists entries after a flush and reads them back exactly once', async () => {
    diaglog.diag('info', 'sw.start', { version: '0.3.3' });
    diaglog.diag('warn', 'dl.act', { id: 12, action: 'kick', ok: false, error: 'canResume' });
    await diaglog.flushDiag();
    const entries = await diaglog.getDiagEntries();
    expect(entries.map((e) => e.event)).toEqual(['sw.start', 'dl.act']);
    expect(entries[0]!.level).toBe('info');
    expect(entries[0]!.data?.version).toBe('0.3.3');
    expect(entries[1]!.data?.id).toBe(12);
    // A second read must not double-count after the buffer was persisted.
    expect((await diaglog.getDiagEntries()).length).toBe(2);
  });

  it('caps the ring at DIAGLOG_MAX_ENTRIES, keeping the newest', async () => {
    for (let i = 0; i < DIAGLOG_MAX_ENTRIES + 40; i++) {
      diaglog.diag('debug', 'tick', { i });
    }
    await diaglog.flushDiag();
    const entries = await diaglog.getDiagEntries();
    expect(entries.length).toBe(DIAGLOG_MAX_ENTRIES);
    expect((entries[0]!.data as { i: number }).i).toBe(40); // oldest survivor
    expect((entries[entries.length - 1]!.data as { i: number }).i).toBe(
      DIAGLOG_MAX_ENTRIES + 39,
    );
  });

  it('merges entries across SW lives (stored + current buffer)', async () => {
    // A previous SW life persisted one entry.
    const old: DiagEntry = { t: 1, level: 'info', event: 'stored.old' };
    store.set(DIAGLOG_KEY, [old]);
    // This SW life logged a new one; read merges both, oldest first.
    diaglog.diag('info', 'a.first');
    const entries = await diaglog.getDiagEntries();
    expect(entries.map((e) => e.event)).toEqual(['stored.old', 'a.first']);
  });

  it('clears both the store and the buffer', async () => {
    diaglog.diag('info', 'x');
    await diaglog.flushDiag();
    await diaglog.clearDiagLog();
    expect(await diaglog.getDiagEntries()).toEqual([]);
    expect(store.has(DIAGLOG_KEY)).toBe(false);
  });
});

describe('renderDiagReport (D47)', () => {
  const item = (over: Partial<DownloadItemView> = {}): DownloadItemView => ({
    id: 12,
    state: 'interrupted',
    paused: false,
    bytesReceived: 4096,
    totalBytes: 65536,
    url: 'https://cdn.example/big.zip',
    host: 'cdn.example',
    filename: 'big.zip',
    reason: 'NETWORK_FAILED',
    canResume: false,
    ...over,
  });

  it('renders settings, net state, tracked downloads and log lines', () => {
    const state = emptyState();
    state.net = { online: true, offlineSince: 0 };
    seedTrack(state, item(), 1_000_000_000);
    const tracked = state.downloads['12']!;
    tracked.attempts = 3;
    tracked.escalate = true;
    tracked.lastAction = 'kick';

    const text = renderDiagReport(
      '0.3.3',
      { ...DEFAULT_SETTINGS, autoRestart: true },
      state,
      [
        { t: 1_000_000_000, level: 'info', event: 'net.online', data: { wasOfflineMs: 95_000 } },
        {
          t: 1_000_000_100,
          level: 'warn',
          event: 'dl.act',
          data: { id: 12, action: 'kick', ok: false, error: 'DownloadItem.canResume must be true' },
        },
      ],
    );

    expect(text).toContain('Unstall v0.3.3');
    expect(text).toContain('autoRestart=true');
    expect(text).toContain('net: online');
    expect(text).toContain('#12 cdn.example');
    expect(text).toContain('attempts=3 (escalated)');
    expect(text).toContain('net.online wasOfflineMs=95000');
    expect(text).toContain('error=DownloadItem.canResume must be true');
    // privacy: full URLs and filenames never appear in the report
    expect(text).not.toContain('https://');
    expect(text).not.toContain('big.zip');
  });

  it('renders the offline duration while offline', () => {
    const state = emptyState();
    state.net = { online: false, offlineSince: 1_000_000_000 };
    const text = renderDiagReport('0.3.3', DEFAULT_SETTINGS, state, []);
    expect(text).toContain('net: offline since');
  });
});
