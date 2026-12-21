import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIAGLOG_KEY, DIAGLOG_MAX_ENTRIES } from '../src/core/constants';
import { DEFAULT_SETTINGS } from '../src/core/config';
import { emptyState, seedTrack } from '../src/core/state';
import { renderDiagReport } from '../src/core/diaglog';
import { diagMarkdown } from '../src/core/diaglog';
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

describe('F15 (v0.4.0) — immediate flush for info+ entries', () => {
  it('an info entry persists without any explicit flush — the 500 ms coalesce is skipped', async () => {
    diaglog.diag('info', 'net.online', { wasOfflineMs: 60_000 });
    // No flushDiag() call, no timers: the important events are durable the
    // moment they are logged (the audit's Round1#4 residual — entries
    // lost with a dying SW within the coalesce window).
    await vi.waitFor(() => {
      expect(store.get(DIAGLOG_KEY)).toBeDefined();
    });
    const entries = store.get(DIAGLOG_KEY) as DiagEntry[];
    expect(entries.map((e) => e.event)).toEqual(['net.online']);
  });

  it('debug entries still ride the 500 ms coalesce — they are the noise tier', async () => {
    diaglog.diag('debug', 'tick.sample', { all: 3 });
    // a few microtasks later: still only in memory
    await Promise.resolve();
    await Promise.resolve();
    expect(store.has(DIAGLOG_KEY)).toBe(false);
    await diaglog.flushDiag();
    expect(store.has(DIAGLOG_KEY)).toBe(true);
  });

  it('concurrent flushes never double-count — callers share the in-flight promise', async () => {
    diaglog.diag('warn', 'dl.act', { id: 1, action: 'kick' });
    // Two flushes started in parallel must not interleave their
    // read-merge-write cycles (which would duplicate the stored entries).
    await Promise.all([diaglog.flushDiag(), diaglog.flushDiag()]);
    diaglog.diag('info', 'dl.recovered', { id: 1 });
    await diaglog.flushDiag();
    const entries = await diaglog.getDiagEntries();
    expect(entries.map((e) => e.event)).toEqual(['dl.act', 'dl.recovered']);
  });

  it('flushing with an empty buffer is a no-op — repeated tick-exit flushes stay cheap', async () => {
    diaglog.diag('info', 'x');
    await diaglog.flushDiag();
    const before = store.get(DIAGLOG_KEY);
    await diaglog.flushDiag();
    await diaglog.flushDiag();
    expect(store.get(DIAGLOG_KEY)).toBe(before);
  });
});

describe('v0.4.1 (field finding 2) — atomic buffer swap: no lost updates', () => {
  it('entries logged DURING a slow write are persisted — not wiped by the post-write clear', async () => {
    // Reproduces the 2026-12-18 08:26 field loss: on a just-woken machine
    // the storage write took seconds, sweep.begin/net.settle were pushed
    // while it was in flight, and v0.4.0's `buffer = []` (after the await)
    // wiped them without ever persisting. The swap now happens BEFORE the
    // first await; the returned promise drains whatever lands afterwards.
    const fastSet = (globalThis as any).browser.storage.local.set;
    let writes = 0;
    (globalThis as any).browser.storage.local.set = async (items: Record<string, unknown>) => {
      writes += 1;
      if (writes === 1) await new Promise((r) => setTimeout(r, 40)); // the slow write
      await fastSet(items);
    };
    diaglog.diag('info', 'sweep.begin'); // flush 1 starts; slow write in flight
    diaglog.diag('info', 'net.settle'); // pushed DURING the write — v0.4.0 lost this one
    await diaglog.flushDiag(); // settles only after the drain
    const entries = store.get(DIAGLOG_KEY) as DiagEntry[];
    expect(entries.map((e) => e.event)).toEqual(['sweep.begin', 'net.settle']);
    // and nothing double-counted afterwards
    expect((await diaglog.getDiagEntries()).map((e) => e.event)).toEqual(['sweep.begin', 'net.settle']);
  });

  it('a failed write restores the pending entries — the next trigger retries them', async () => {
    (globalThis as any).browser.storage.local.set = async () => {
      throw new Error('storage hiccup');
    };
    diaglog.diag('warn', 'dl.act', { id: 1 });
    await diaglog.flushDiag(); // fails silently — nothing persisted…
    expect(store.has(DIAGLOG_KEY)).toBe(false);
    // …but the entries are restored to the buffer, so reads still tell the
    // truth (the popup must never lose the newest lines to a write error).
    expect((await diaglog.getDiagEntries()).map((e) => e.event)).toEqual(['dl.act']);
    // storage recovers; the very next trigger persists everything, in order
    (globalThis as any).browser.storage.local.set = async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) store.set(k, v);
    };
    diaglog.diag('info', 'dl.recovered', { id: 1 });
    await diaglog.flushDiag();
    expect((await diaglog.getDiagEntries()).map((e) => e.event)).toEqual(['dl.act', 'dl.recovered']);
  });

  it('entries mid-write stay visible — a report captured during a slow write shows the newest lines', async () => {
    const fastSet = (globalThis as any).browser.storage.local.set;
    (globalThis as any).browser.storage.local.set = async (items: Record<string, unknown>) => {
      await new Promise((r) => setTimeout(r, 30));
      await fastSet(items);
    };
    diaglog.diag('info', 'net.online'); // flush starts; write in flight
    const midWrite = await diaglog.getDiagEntries(); // read WHILE the write runs
    expect(midWrite.map((e) => e.event)).toContain('net.online');
    await diaglog.flushDiag();
    expect((store.get(DIAGLOG_KEY) as DiagEntry[]).map((e) => e.event)).toEqual(['net.online']);
  });

  it('clear during an in-flight write wipes cleanly — the landing entries cannot resurrect the log', async () => {
    const fastSet = (globalThis as any).browser.storage.local.set;
    (globalThis as any).browser.storage.local.set = async (items: Record<string, unknown>) => {
      await new Promise((r) => setTimeout(r, 30));
      await fastSet(items);
    };
    diaglog.diag('info', 'sw.start'); // slow write in flight
    await diaglog.clearDiagLog(); // waits for the write, THEN removes
    expect(store.has(DIAGLOG_KEY)).toBe(false);
    expect(await diaglog.getDiagEntries()).toEqual([]);
  });
});

describe('diagMarkdown — I-3 (v0.6.0): the Save .md rendering', () => {
  it('renders the header and every entry, keeping RAW interrupt codes', () => {
    const md = diagMarkdown({
      version: '0.6.0',
      generatedAt: Date.parse('2026-12-21T12:00:00Z'),
      entries: [
        {
          t: Date.parse('2026-12-21T11:59:00Z'),
          level: 'info',
          event: 'sw.start',
          data: { version: '0.6.0' },
        },
        {
          t: Date.parse('2026-12-21T11:59:30Z'),
          level: 'warn',
          event: 'dl.act',
          data: { id: 12, reason: 'NETWORK_FAILED', ok: false },
        },
      ],
      report: 'plain text',
    });
    expect(md).toContain('# Unstall diagnostics');
    expect(md).toContain('- version: v0.6.0');
    expect(md).toContain('## Events');
    expect(md).toContain('`dl.act`');
    // I-1: the translated reasons live in the popup only — files keep the
    // raw code (deterministic, diffable, search-friendly).
    expect(md).toContain('reason=NETWORK_FAILED');
  });

  it('says so when nothing is logged', () => {
    const md = diagMarkdown({ version: '0.6.0', generatedAt: 0, entries: [], report: '' });
    expect(md).toContain('_Nothing logged yet._');
  });
});
