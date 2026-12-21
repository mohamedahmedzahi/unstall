import { describe, expect, it, vi } from 'vitest';
import {
  applyClockJump,
  applyNetSuspect,
  emptyState,
  fingerprintMatches,
  heirSeed,
  planBootReconcile,
  reconcileMissing,
  seedTrack,
} from '../src/core/state';
import { OFFLINE_SUSPECT_MS } from '../src/core/constants';
import type { DownloadItemView, NetState } from '../src/core/types';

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

describe('fingerprintMatches + seedTrack (F14, v0.4.0)', () => {
  it('seedTrack records the composite fingerprint when startTime is known', () => {
    const state = emptyState();
    const tracked = seedTrack(state, view({ id: 1, startedAt: 1234, totalBytes: 5000 }), 1000);
    expect(tracked.fp).toEqual({ startedAt: 1234, totalBytes: 5000 });
  });

  it('seedTrack leaves the fingerprint absent when startTime is unknown — validation fails open', () => {
    const state = emptyState();
    const tracked = seedTrack(state, view({ id: 1, startedAt: undefined }), 1000);
    expect(tracked.fp).toBeUndefined();
    expect(fingerprintMatches(tracked, view({ id: 1, startedAt: 999999 }))).toBe(true);
  });

  it('a matching host + startTime + size matches, whatever either totalBytes wildcard', () => {
    const state = emptyState();
    const tracked = seedTrack(state, view({ id: 1, startedAt: 1234, totalBytes: 5000 }), 1000);
    expect(fingerprintMatches(tracked, view({ id: 1, startedAt: 1234, totalBytes: 5000 }))).toBe(true);
    // the size became known only after headers — unknown at seed is a wildcard
    const unknown = seedTrack(state, view({ id: 2, startedAt: 5678, totalBytes: -1 }), 1000);
    expect(fingerprintMatches(unknown, view({ id: 2, startedAt: 5678, totalBytes: 3_500_000_000 }))).toBe(true);
    // unknown NOW is a wildcard too (still-live chunked download)
    expect(fingerprintMatches(tracked, view({ id: 1, startedAt: 1234, totalBytes: -1 }))).toBe(true);
  });

  it('a different download under the same id does not match', () => {
    const state = emptyState();
    const tracked = seedTrack(state, view({ id: 1, startedAt: 1234, totalBytes: 5000 }), 1000);
    // different startTime — the id resolves to a different download
    expect(fingerprintMatches(tracked, view({ id: 1, startedAt: 9876, totalBytes: 5000 }))).toBe(false);
    // different host
    expect(
      fingerprintMatches(tracked, view({ id: 1, startedAt: 1234, totalBytes: 5000, url: 'https://other.example/f.zip', host: 'other.example' })),
    ).toBe(false);
    // both sizes known and different
    expect(fingerprintMatches(tracked, view({ id: 1, startedAt: 1234, totalBytes: 6000 }))).toBe(false);
  });
});

describe('reconcileMissing + fingerprint (F14, v0.4.0)', () => {
  it('a probe hit that fails the fingerprint drops the bookkeeping and hands the id back for a re-seed', async () => {
    const state = emptyState();
    seedTrack(state, view({ id: 946, startedAt: 111, totalBytes: 100 }), 1000);
    const stranger = view({ id: 946, startedAt: 222, totalBytes: 100, state: 'interrupted', reason: 'NETWORK_FAILED' });
    const gone = new Set<number>();
    await reconcileMissing(state, gone, async () => undefined); // miss 1
    await reconcileMissing(state, gone, async () => undefined); // miss 2
    const got = await reconcileMissing(state, gone, async () => stranger, fingerprintMatches);
    expect(got.mismatched).toEqual([946]);
    expect(got.found.map((i) => i.id)).toEqual([946]); // caller re-seeds from this
    expect(state.downloads['946']).toBeUndefined(); // stale bookkeeping gone
  });

  it('a probe hit that matches keeps the bookkeeping — v0.3.5 behavior unchanged', async () => {
    const state = emptyState();
    seedTrack(state, view({ id: 946, startedAt: 111, totalBytes: 100 }), 1000);
    const same = view({ id: 946, startedAt: 111, totalBytes: 100, state: 'interrupted', reason: 'NETWORK_FAILED' });
    const gone = new Set<number>();
    await reconcileMissing(state, gone, async () => undefined); // miss 1
    await reconcileMissing(state, gone, async () => undefined); // miss 2
    const got = await reconcileMissing(state, gone, async () => same, fingerprintMatches);
    expect(got.mismatched).toEqual([]);
    expect(got.found.map((i) => i.id)).toEqual([946]);
    expect(state.downloads['946']).toBeDefined();
  });
});

describe('planBootReconcile (F19, v0.4.0)', () => {
  it('a wedged kick (wePaused + still paused in the browser) is finished now, not after 10 min', () => {
    const state = emptyState();
    const wedged = seedTrack(state, view({ id: 1, paused: true }), 1000);
    wedged.wePaused = true;
    const live = new Map<number, DownloadItemView>([[1, view({ id: 1, paused: true })]]);
    const resumeIds = planBootReconcile(state, live);
    expect(resumeIds).toEqual([1]);
    expect(wedged.wePaused).toBe(false); // the flag never outlives the plan
  });

  it('wePaused but no longer paused (interrupted / resumed elsewhere) just clears the flag', () => {
    const state = emptyState();
    const odd = seedTrack(state, view({ id: 2, state: 'interrupted', reason: 'NETWORK_FAILED' }), 1000);
    odd.wePaused = true;
    const gone = seedTrack(state, view({ id: 3 }), 1000);
    gone.wePaused = true;
    const resumeIds = planBootReconcile(state, new Map());
    expect(resumeIds).toEqual([]);
    expect(odd.wePaused).toBe(false);
    expect(gone.wePaused).toBe(false);
  });

  it('never touches records that are not ours-mid-kick', () => {
    const state = emptyState();
    const clean = seedTrack(state, view({ id: 4, paused: true }), 1000); // user-paused
    const resumeIds = planBootReconcile(state, new Map([[4, view({ id: 4, paused: true })]]));
    expect(resumeIds).toEqual([]);
    expect(clean.wePaused).toBe(false);
  });
});

describe('heirSeed (F-1, v0.4.2 — the canary heir survives its own first tick)', () => {
  // Deep-verification regression (report §4.1): the canary replacement was
  // seeded by spreading the CANCELLED heir, so seedTrack captured its
  // startTime — and the next tick's F14 validation rejected Unstall's own
  // replacement (startedAt mismatch → delete + re-seed), silently dropping
  // the heir block: grace anchor, inherited attempts, canary budget.

  it('the seed never carries the cancelled download\'s fingerprint', () => {
    const cancelled = view({ id: 7, startedAt: 880_000, totalBytes: 5000, bytesReceived: 5000 });
    const seed = heirSeed(42, cancelled);
    expect(seed.id).toBe(42);
    expect(seed.state).toBe('in_progress');
    expect(seed.paused).toBe(false);
    expect(seed.bytesReceived).toBe(0);
    expect(seed.startedAt).toBeUndefined(); // the whole point (D80)
  });

  it('the seeded heir passes F14 validation one tick later — heir block, canary count and inherited attempts intact', () => {
    const state = emptyState();
    const cancelled = view({ id: 7, startedAt: 880_000, totalBytes: 5000, bytesReceived: 5000 });
    const fresh = seedTrack(state, heirSeed(42, cancelled), 1_000_000);
    expect(fresh.fp).toBeUndefined(); // fails open by F14's own rule
    fresh.attempts = 4; // inherited + the canary recovery's own spend
    fresh.heir = { seededAt: 1_000_000, rung: 'final', wasHtml: false, canaryCount: 1 };

    // One tick later the replacement appears in the sample with the
    // startTime of ITS OWN — the exact moment the pre-fix heir died.
    const replacement = view({ id: 42, startedAt: 1_060_000, totalBytes: 5000, bytesReceived: 1200 });
    expect(fingerprintMatches(fresh, replacement)).toBe(true);

    // What survives is the record with the chain context — budget spent,
    // rung recorded, attempts carried.
    expect(fresh.heir?.canaryCount).toBe(1);
    expect(fresh.heir?.rung).toBe('final');
    expect(fresh.attempts).toBe(4);
  });

  it('pins the pre-fix shape: a spread seed poisons the fingerprint and the wiring re-seeds — heir gone', () => {
    const state = emptyState();
    const cancelled = view({ id: 7, startedAt: 880_000, totalBytes: 5000, bytesReceived: 5000 });
    // Exactly what handleCanary built before v0.4.2:
    const oldSeed = { ...cancelled, id: 42, state: 'in_progress' as const, paused: false, bytesReceived: 0 };
    const poisoned = seedTrack(state, oldSeed, 1_000_000);
    const replacement = view({ id: 42, startedAt: 1_060_000, totalBytes: 5000, bytesReceived: 1200 });
    expect(poisoned.fp).toEqual({ startedAt: 880_000, totalBytes: 5000 }); // the cancelled heir's
    expect(fingerprintMatches(poisoned, replacement)).toBe(false); // → delete + re-seed, heir lost
  });
});

describe('applyNetSuspect (I-6, v0.5.0) — the stuck-false guard for the offline hold', () => {
  // navigator.onLine can stay false for hours on VPN/virtual-adapter
  // machines while the network works (Chromium 338514113, 586850604); the
  // hold must not freeze the ladder forever on those setups.

  const net = (over: Partial<NetState> = {}): NetState => ({
    online: false,
    offlineSince: 1000,
    ...over,
  });

  it('does not trip before OFFLINE_SUSPECT_MS of continuous offline', () => {
    const n = net();
    expect(applyNetSuspect(n, false, 1, 1000 + OFFLINE_SUSPECT_MS - 1)).toBe(false);
    expect(n.suspect).toBeUndefined();
  });

  it('trips exactly once — with downloads tracked, past the threshold', () => {
    const n = net();
    expect(applyNetSuspect(n, false, 1, 1000 + OFFLINE_SUSPECT_MS)).toBe(true);
    expect(n.suspect).toBe(true);
    // the next tick does not re-trip: the diag logs the trip exactly once
    expect(applyNetSuspect(n, false, 1, 1000 + OFFLINE_SUSPECT_MS + 60_000)).toBe(false);
    expect(n.suspect).toBe(true);
  });

  it('nothing tracked → no trip (a lying signal with nothing to watch costs nothing)', () => {
    const n = net();
    expect(applyNetSuspect(n, false, 0, 1000 + OFFLINE_SUSPECT_MS)).toBe(false);
    expect(n.suspect).toBeUndefined();
  });

  it('a genuine recovery re-arms the hold — trust is restored', () => {
    const n = net();
    applyNetSuspect(n, false, 1, 1000 + OFFLINE_SUSPECT_MS);
    expect(n.suspect).toBe(true);
    expect(applyNetSuspect(n, true, 1, 999_999)).toBe(false);
    expect(n.suspect).toBe(false);
  });

  it('an online net is left untouched — the guard only owns trust, not transitions', () => {
    const n = net({ online: true, offlineSince: 0 });
    expect(applyNetSuspect(n, true, 3, 5000)).toBe(false);
    expect(n.suspect).toBeUndefined();
  });
});
