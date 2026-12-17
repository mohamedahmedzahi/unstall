import { describe, expect, it, vi } from 'vitest';
import { applyClockJump, emptyState, reconcileMissing, seedTrack } from '../src/core/state';
import type { DownloadItemView } from '../src/core/types';

const view = (over: Partial<DownloadItemView>): DownloadItemView =>
  ({
    id: 1,
    state: 'in_progress',
    paused: false,
    bytesReceived: 0,
    totalBytes: 100,
    url: 'https://cdn.example/f.zip',
    host: 'cdn.example',
    reason: '',
    ...over,
  }) as DownloadItemView;

describe('reconcileMissing (F2 — the forget protocol)', () => {
  // The 2026-12-17 field-log regression: the snapshot missed a tracked
  // interrupted download ONCE and the bookkeeping was deleted in the same
  // tick — permanent amnesia. Forgetting must need three consecutive
  // misses AND a failed by-ID probe.
  it('a single miss is only a miss — no probe, no forget', async () => {
    const state = emptyState();
    seedTrack(state, view({ id: 946 }), 1000);
    const probe = async () => {
      throw new Error('probe must not be called after one miss');
    };
    const got = await reconcileMissing(state, new Set<number>(), probe);
    expect(got.found).toEqual([]);
    expect(got.forgotten).toEqual([]);
    expect(state.downloads['946']).toBeDefined();
    expect(state.downloads['946']!.missTicks).toBe(1);
  });

  it('keeps bookkeeping for ids present in the snapshot and resets their counter', async () => {
    const state = emptyState();
    seedTrack(state, view({ id: 1 }), 1000);
    state.downloads['1']!.missTicks = 2; // was missing, now back
    const got = await reconcileMissing(state, new Set([1]), async () => {
      throw new Error('probe must not be called for a present id');
    });
    expect(got.found).toEqual([]);
    expect(got.forgotten).toEqual([]);
    expect(state.downloads['1']!.missTicks).toBe(0);
  });

  it('an appearance between misses resets the counter', async () => {
    const state = emptyState();
    seedTrack(state, view({ id: 1 }), 1000);
    const probe = async () => {
      throw new Error('probe must not be called: counter never reached 3');
    };
    await reconcileMissing(state, new Set<number>(), probe); // miss 1
    await reconcileMissing(state, new Set([1]), probe); // present → reset
    const got = await reconcileMissing(state, new Set<number>(), probe); // miss 1 again
    expect(got.found).toEqual([]);
    expect(got.forgotten).toEqual([]);
    expect(state.downloads['1']!.missTicks).toBe(1);
  });

  it('three consecutive misses probe by ID; a hit keeps the bookkeeping and returns the item', async () => {
    const state = emptyState();
    seedTrack(state, view({ id: 946 }), 1000);
    const item = view({ id: 946, state: 'interrupted', reason: 'NETWORK_FAILED' });
    const probe = vi.fn().mockResolvedValue(item);
    const probeFn = async (id: number) => (await probe(id)) as DownloadItemView | undefined;
    const gone = new Set<number>();
    await reconcileMissing(state, gone, async () => undefined); // miss 1
    await reconcileMissing(state, gone, async () => undefined); // miss 2
    const got = await reconcileMissing(state, gone, probeFn); // miss 3 → probe
    expect(got.forgotten).toEqual([]);
    expect(got.found.map((i) => i.id)).toEqual([946]);
    expect(state.downloads['946']).toBeDefined(); // bookkeeping kept
    expect(state.downloads['946']!.missTicks).toBe(0); // probe hit resets
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('a probe miss after three misses forgets the id — and only then', async () => {
    const state = emptyState();
    seedTrack(state, view({ id: 946 }), 1000);
    const gone = new Set<number>();
    await reconcileMissing(state, gone, async () => undefined); // miss 1
    await reconcileMissing(state, gone, async () => undefined); // miss 2
    const got = await reconcileMissing(state, gone, async () => undefined); // miss 3 → probe fails
    expect(got.found).toEqual([]);
    expect(got.forgotten).toEqual([946]);
    expect(state.downloads['946']).toBeUndefined();
  });

  it('probes each due id independently — one dead id cannot take a live one with it', async () => {
    const state = emptyState();
    seedTrack(state, view({ id: 1 }), 1000);
    seedTrack(state, view({ id: 2 }), 1000);
    state.downloads['1']!.missTicks = 2;
    state.downloads['2']!.missTicks = 2;
    const got = await reconcileMissing(
      state,
      new Set<number>(),
      async (id) => (id === 1 ? view({ id: 1, state: 'interrupted' }) : undefined),
    );
    expect(got.found.map((i) => i.id)).toEqual([1]);
    expect(got.forgotten).toEqual([2]);
    expect(state.downloads['1']).toBeDefined();
    expect(state.downloads['2']).toBeUndefined();
  });
});

describe('applyClockJump (F11, v0.3.6)', () => {
  const THRESHOLD = 90_000;

  it('returns null on a normal cadence and records the tick', () => {
    const state = emptyState();
    state.lastTickAt = 1000;
    const gap = applyClockJump(state, new Map(), 61_000, THRESHOLD);
    expect(gap).toBeNull();
    expect(state.lastTickAt).toBe(61_000);
  });

  it('the first tick has no baseline — never a false jump', () => {
    const state = emptyState();
    expect(applyClockJump(state, new Map(), 5_000, THRESHOLD)).toBeNull();
    expect(state.lastTickAt).toBe(5_000);
  });

  it('a lid-close longer than the threshold rebases stall windows — sleep is not a stall', () => {
    // The audit’s short-lid-close hole: 120 s asleep > 90 s stall window →
    // without the rebase, the first wake tick “sees” a 90+ s stall and
    // kicks a healthy download into a just-woken network.
    const state = emptyState();
    state.lastTickAt = 1000;
    const slept = seedTrack(state, view({ id: 1 }), 1000); // no progress across the gap
    const moved = seedTrack(state, view({ id: 2, bytesReceived: 50 }), 1000);
    const live = new Map<number, DownloadItemView>([
      [1, view({ id: 1, bytesReceived: 0 })], // same bytes → slept
      [2, view({ id: 2, bytesReceived: 500 })], // bytes moved → real progress
    ]);
    const NOW = 1000 + 120_000;
    const gap = applyClockJump(state, live, NOW, THRESHOLD);
    expect(gap).toBe(120_000);
    expect(slept.lastProgressAt).toBe(NOW); // rebased — no false stall on wake
    expect(moved.lastProgressAt).toBe(1000); // progress keeps its history
  });

  it('items absent from the live sample are rebased too — they may return by-ID', () => {
    const state = emptyState();
    state.lastTickAt = 1000;
    const t = seedTrack(state, view({ id: 3 }), 1000);
    const gap = applyClockJump(state, new Map(), 1000 + 300_000, THRESHOLD);
    expect(gap).toBe(300_000);
    expect(t.lastProgressAt).toBe(1000 + 300_000);
  });
});
