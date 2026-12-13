import { describe, expect, it } from 'vitest';
import { decide } from '../src/core/detector';
import type {
  DownloadItemView,
  Settings,
  TrackedDownload,
  WatchdogStats,
} from '../src/core/types';
import { emptyState, markAttempt, markProgress, pruneMissing, seedTrack } from '../src/core/state';
import { backoffMs } from '../src/core/backoff';

const NOW = 1_000_000_000;

const settings = (over: Partial<Settings> = {}): Settings => ({
  enabled: true,
  stallAfterSec: 90,
  maxAttempts: 8,
  experimentalRestart: false,
  ...over,
});

const tracked = (over: Partial<TrackedDownload> = {}): TrackedDownload => ({
  id: 1,
  host: 'cdn.example',
  lastBytes: 1000,
  lastProgressAt: NOW - 200_000, // 200 s ago → already stalled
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
  reason: '',
  ...over,
});

describe('decide', () => {
  it('ignores everything while the watchdog is disabled', () => {
    const verdict = decide({
      tracked: tracked(),
      item: item(),
      settings: settings({ enabled: false }),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'ignore', why: 'watchdog-disabled' });
  });

  it('untracks vanished or completed downloads', () => {
    expect(decide({ tracked: tracked(), item: undefined, settings: settings(), domains: {}, now: NOW }))
      .toEqual({ kind: 'untracked', why: 'gone' });
    expect(decide({ tracked: tracked(), item: item({ state: 'complete' }), settings: settings(), domains: {}, now: NOW }))
      .toEqual({ kind: 'untracked', why: 'complete' });
  });

  it('detects byte progress', () => {
    const verdict = decide({
      tracked: tracked(),
      item: item({ bytesReceived: 1500 }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'progress', bytes: 1500 });
  });

  it('waits while the stall window is still maturing', () => {
    const verdict = decide({
      tracked: tracked({ lastProgressAt: NOW - 10_000 }), // 10 s ago
      item: item(),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'waiting-stall', msLeft: 80_000 });
  });

  it('acts with a kick once stalled and due', () => {
    const verdict = decide({
      tracked: tracked(),
      item: item(),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });

  it('respects the backoff window', () => {
    const verdict = decide({
      tracked: tracked({ attempts: 1, nextAttemptAt: NOW + 30_000 }),
      item: item(),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'waiting-backoff', msLeft: 30_000 });
  });

  it('gives up when the attempt budget is exhausted', () => {
    const verdict = decide({
      tracked: tracked({ attempts: 8 }),
      item: item(),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'give-up' });
  });

  it('honors the debug attempt cap', () => {
    const verdict = decide({
      tracked: tracked({ attempts: 2 }),
      item: item(),
      settings: settings({ debugMaxAttempts: 2 }),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'give-up' });
  });

  it('honors the user-configured maxAttempts (D27)', () => {
    expect(
      decide({ tracked: tracked({ attempts: 3 }), item: item(), settings: settings({ maxAttempts: 3 }), domains: {}, now: NOW }),
    ).toEqual({ kind: 'give-up' });
    // the debug knob still overrides it (test-rig priority)
    expect(
      decide({ tracked: tracked({ attempts: 3 }), item: item(), settings: settings({ maxAttempts: 3, debugMaxAttempts: 5 }), domains: {}, now: NOW }),
    ).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });

  it('escalates to restart only when the flag is on and kicks failed', () => {
    const withFlag = settings({ experimentalRestart: true });
    expect(
      decide({ tracked: tracked({ attempts: 3 }), item: item(), settings: withFlag, domains: {}, now: NOW }),
    ).toEqual({ kind: 'act', action: 'restart', trigger: 'stalled' });
    // attempt 2 with the flag still kicks — rung 3 waits for RUNG3_AFTER_ATTEMPTS
    expect(
      decide({ tracked: tracked({ attempts: 1 }), item: item(), settings: withFlag, domains: {}, now: NOW }),
    ).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
    // and without the flag it never restarts
    expect(
      decide({ tracked: tracked({ attempts: 7 }), item: item(), settings: settings(), domains: {}, now: NOW }),
    ).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });

  it('resumes a system-paused download', () => {
    const verdict = decide({
      tracked: tracked({ lastProgressAt: NOW }),
      item: item({ paused: true }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'resume', trigger: 'paused' });
  });

  it('never touches a user-paused download', () => {
    const verdict = decide({
      tracked: tracked({ pausedByUser: true, lastProgressAt: NOW }),
      item: item({ paused: true }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'ignore', why: 'user-paused' });
  });

  it('waits while our own kick is in flight', () => {
    const verdict = decide({
      tracked: tracked({ wePaused: true, lastProgressAt: NOW }),
      item: item({ paused: true }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'ignore', why: 'kick-in-flight' });
  });

  it('resumes recoverable interrupts, untracks cancels, ignores fatal ones', () => {
    expect(
      decide({ tracked: tracked(), item: item({ state: 'interrupted', reason: 'NETWORK_FAILED' }), settings: settings(), domains: {}, now: NOW }),
    ).toEqual({ kind: 'act', action: 'resume', trigger: 'interrupted' });
    expect(
      decide({ tracked: tracked(), item: item({ state: 'interrupted', reason: 'USER_CANCELED' }), settings: settings(), domains: {}, now: NOW }),
    ).toEqual({ kind: 'untracked', why: 'user-canceled' });
    expect(
      decide({ tracked: tracked(), item: item({ state: 'interrupted', reason: 'FILE_NO_SPACE' }), settings: settings(), domains: {}, now: NOW }),
    ).toEqual({ kind: 'ignore', why: 'fatal-interrupt' });
  });

  it('ignores downloads on a host with an open circuit', () => {
    const verdict = decide({
      tracked: tracked(),
      item: item(),
      settings: settings(),
      domains: { 'cdn.example': { count: 5, until: NOW + 1000 } },
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'ignore', why: 'circuit-open' });
  });

  it('ignores downloads already given up', () => {
    const verdict = decide({
      tracked: tracked({ givenUp: true }),
      item: item(),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'ignore', why: 'given-up' });
  });
});

describe('state helpers', () => {
  it('markProgress resets the no-progress window (D12 reset rule)', () => {
    const t = tracked({ attempts: 4, nextAttemptAt: NOW + 60_000, givenUp: false, lastAction: 'kick' });
    markProgress(t, 5000, NOW);
    expect(t.attempts).toBe(0);
    expect(t.nextAttemptAt).toBe(0);
    expect(t.lastBytes).toBe(5000);
    expect(t.lastProgressAt).toBe(NOW);
    expect(t.lastAction).toBeUndefined();
  });

  it('markAttempt increments and records backoff', () => {
    const t = tracked();
    markAttempt(t, 'kick', NOW + backoffMs(1));
    expect(t.attempts).toBe(1);
    expect(t.lastAction).toBe('kick');
    expect(t.nextAttemptAt).toBe(NOW + 30_000);
  });

  it('seedTrack and pruneMissing keep the map in sync with the sample', () => {
    const state = emptyState();
    seedTrack(state, item({ id: 9 }), NOW);
    seedTrack(state, item({ id: 10 }), NOW);
    expect(Object.keys(state.downloads).length).toBe(2);
    pruneMissing(state, new Set([10]));
    expect(Object.keys(state.downloads)).toEqual(['10']);
  });

  it('emptyState has a sane shape', () => {
    const state = emptyState();
    const stats: WatchdogStats = state.stats;
    expect(stats.recovered).toBe(0);
    expect(stats.actions.kick).toBe(0);
    expect(state.version).toBe(1);
  });
});
