import { describe, expect, it } from 'vitest';
import { collectStalled } from '../src/core/status';
import type { DownloadItemView, Settings, WatchdogState } from '../src/core/types';
import { emptyState, seedTrack } from '../src/core/state';

const NOW = Date.parse('2026-12-16T18:59:33Z');
const SEC = 1000;

const settings = (): Settings => ({
  enabled: true,
  stallAfterSec: 90,
  maxAttempts: 8,
  experimentalRestart: false,
  autoRestart: true,
});

const item = (over: Partial<DownloadItemView> = {}): DownloadItemView => ({
  id: 943,
  state: 'in_progress',
  paused: false,
  bytesReceived: 1000,
  totalBytes: 10_000,
  url: 'https://cdn.example/f.zip',
  host: 'cdn.example',
  reason: '',
  ...over,
});

const stateWith = (item: DownloadItemView, mutate?: (t: WatchdogState['downloads'][string]) => void) => {
  const state: WatchdogState = emptyState();
  seedTrack(state, item, NOW - 200 * SEC); // 200 s ago → already stalled territory
  if (mutate) mutate(state.downloads[String(item.id)]!);
  return state;
};

describe('collectStalled — interrupted downloads are attention-worthy (D49)', () => {
  it('lists a just-interrupted download immediately — no stall window applies', () => {
    // The exact field-log moment: 18:59:44, download flips to
    // NETWORK_FAILED. lastProgressAt was just reset by the interrupt
    // handler, so the old 90 s window would hide it — it must not.
    const state = stateWith(item({ state: 'interrupted', reason: 'NETWORK_FAILED' }), (t) => {
      t.lastProgressAt = NOW - 2 * SEC;
    });
    const got = collectStalled([item({ state: 'interrupted', reason: 'NETWORK_FAILED' })], state, settings(), NOW);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: 943, host: 'cdn.example', status: 'stalled' });
  });

  it('shows an interrupted download we already worked on as recovering', () => {
    const state = stateWith(item({ state: 'interrupted', reason: 'NETWORK_FAILED' }), (t) => {
      t.lastProgressAt = NOW - 2 * SEC;
      t.attempts = 1;
    });
    const got = collectStalled([item({ state: 'interrupted', reason: 'NETWORK_FAILED' })], state, settings(), NOW);
    expect(got[0]?.status).toBe('recovering');
  });

  it('shows a given-up interrupted download as given-up', () => {
    const state = stateWith(item({ state: 'interrupted', reason: 'NETWORK_FAILED' }), (t) => {
      t.givenUp = true;
    });
    const got = collectStalled([item({ state: 'interrupted', reason: 'NETWORK_FAILED' })], state, settings(), NOW);
    expect(got[0]?.status).toBe('given-up');
  });

  it('keeps the classic in-progress stall semantics', () => {
    const live = item(); // no progress for 200 s (seeded that way)
    const state = stateWith(live);
    expect(collectStalled([live], state, settings(), NOW)).toHaveLength(1);

    const fresh = stateWith(live, (t) => {
      t.lastProgressAt = NOW - 10 * SEC;
    });
    expect(collectStalled([live], fresh, settings(), NOW)).toHaveLength(0);
  });

  it('ignores interrupted items we do not track', () => {
    const state = emptyState();
    const got = collectStalled([item({ id: 999, state: 'interrupted', reason: 'NETWORK_FAILED' })], state, settings(), NOW);
    expect(got).toEqual([]);
  });
});

describe('collectStalled — F7/F9/F12 (v0.3.6): needs-user states', () => {
  it('a danger-held download is attention-worthy immediately — no stall-window wait', () => {
    const state = stateWith(item(), (t) => {
      t.lastProgressAt = NOW - 2 * SEC; // NOT stalled by time yet
    });
    const got = collectStalled([item({ danger: 'file' })], state, settings(), NOW);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: 943, host: 'cdn.example', status: 'needs-user', reason: 'danger' });
  });

  it('a hands-off scheme or policy download surfaces with its reason', () => {
    const state = stateWith(item({ state: 'interrupted', reason: 'NETWORK_FAILED' }), (t) => {
      t.handsOff = 'scheme';
    });
    const got = collectStalled([item({ state: 'interrupted', reason: 'NETWORK_FAILED' })], state, settings(), NOW);
    expect(got[0]).toMatchObject({ status: 'needs-user', reason: 'scheme' });

    const state2 = stateWith(item({ state: 'interrupted', reason: 'SERVER_FORBIDDEN' }), (t) => {
      t.handsOff = 'policy';
    });
    const got2 = collectStalled([item({ state: 'interrupted', reason: 'SERVER_FORBIDDEN' })], state2, settings(), NOW);
    expect(got2[0]).toMatchObject({ status: 'needs-user', reason: 'policy' });
  });

  it('a danger-clear download keeps the classic semantics', () => {
    const state = stateWith(item(), (t) => {
      t.lastProgressAt = NOW - 10 * SEC; // fresh → not stalled
    });
    expect(collectStalled([item({ danger: 'safe' })], state, settings(), NOW)).toHaveLength(0);
  });
});
