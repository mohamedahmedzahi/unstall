import { describe, expect, it } from 'vitest';
import { collectStalled, pickProbeTarget } from '../src/core/status';
import type { DownloadItemView, Settings, WatchdogState } from '../src/core/types';
import { emptyState, seedTrack } from '../src/core/state';

const NOW = Date.parse('2026-12-16T18:59:33Z');
const SEC = 1000;

const settings = (over: Partial<Settings> = {}): Settings => ({
  enabled: true,
  stallAfterSec: 90,
  maxAttempts: 8,
  experimentalRestart: false,
  autoRestart: true,
  ...over,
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

describe('collectStalled — F17/F18 (v0.4.0): picker-pending + incognito', () => {
  it('an in-grace heir at 0 B/s is picker-pending, not a misleading "stalled"', () => {
    // The decide() side exempts in-grace heirs from kicks (F13); the
    // display side must not call the same state "stalled" — it is a
    // restart waiting for its first byte or the Save-As picker.
    const state = stateWith(item(), (t) => {
      t.heir = { seededAt: NOW - 100 * SEC, rung: 'url', wasHtml: false, canaryCount: 0 };
    });
    const got = collectStalled([item()], state, settings(), NOW);
    expect(got[0]).toMatchObject({ status: 'picker-pending' });
    expect(got[0]!.reason).toBeUndefined();
  });

  it('an heir past its grace window falls back to the classic statuses', () => {
    const state = stateWith(item(), (t) => {
      t.heir = { seededAt: NOW - 6 * 60 * SEC, rung: 'url', wasHtml: false, canaryCount: 0 }; // HEIR_GRACE_MS = 5 min
      t.attempts = 1;
    });
    const got = collectStalled([item()], state, settings(), NOW);
    expect(got[0]).toMatchObject({ status: 'recovering' });
  });

  it('a download with bytes moving never appears — even an in-grace heir', () => {
    const state = stateWith(item(), (t) => {
      t.lastProgressAt = NOW - 10 * SEC; // fresh
      t.heir = { seededAt: NOW - 100 * SEC, rung: 'url', wasHtml: false, canaryCount: 0 };
    });
    expect(collectStalled([item()], state, settings(), NOW)).toHaveLength(0);
  });

  it('attention items carry the private-window flag (F18)', () => {
    const state = stateWith(item({ state: 'interrupted', reason: 'NETWORK_FAILED' }), (t) => {
      t.lastProgressAt = NOW - 2 * SEC;
    });
    const got = collectStalled(
      [item({ state: 'interrupted', reason: 'NETWORK_FAILED', incognito: true })],
      state,
      settings(),
      NOW,
    );
    expect(got[0]).toMatchObject({ status: 'stalled', incognito: true });
    // and a plain window download stays plain
    const plain = collectStalled(
      [item({ state: 'interrupted', reason: 'NETWORK_FAILED', incognito: false })],
      state,
      settings(),
      NOW,
    );
    expect(plain[0]!.incognito).toBeUndefined();
  });
});

describe('pickProbeTarget (F16, v0.4.0; newest-first since v0.4.1) — the resume probe target', () => {
  it('prefers the NEWEST tracked interrupted download — the one the user is looking at', () => {
    // v0.4.1 (field finding 3): v0.4.0 sorted oldest-first, so the field
    // probe's first press hit an ancient dead download instead of the
    // seconds-old one the user meant.
    const state = emptyState();
    seedTrack(state, item({ id: 7, state: 'interrupted', reason: 'NETWORK_FAILED', startedAt: NOW - 1000 }), NOW);
    seedTrack(state, item({ id: 8, state: 'interrupted', reason: 'NETWORK_FAILED', startedAt: NOW - 5000 }), NOW);
    const got = pickProbeTarget(
      [
        item({ id: 7, state: 'interrupted', reason: 'NETWORK_FAILED', startedAt: NOW - 1000 }),
        item({ id: 8, state: 'interrupted', reason: 'NETWORK_FAILED', startedAt: NOW - 5000 }),
        item({ id: 9, state: 'in_progress' }),
      ],
      state,
    );
    expect(got).toBe(7); // newest startedAt first
  });

  it('falls back to the NEWEST interrupted download when none is tracked', () => {
    const state = emptyState();
    const got = pickProbeTarget(
      [
        item({ id: 5, state: 'in_progress' }),
        // #10 is ancient history, #6 is the fresh failure — newest wins in
        // the untracked tier too.
        item({ id: 10, state: 'interrupted', reason: 'NETWORK_FAILED', startedAt: NOW - 86_400_000 }),
        item({ id: 6, state: 'interrupted', reason: 'NETWORK_FAILED', startedAt: NOW - 60_000 }),
      ],
      state,
    );
    expect(got).toBe(6);
  });

  it('returns undefined when nothing is interrupted', () => {
    const state = emptyState();
    expect(pickProbeTarget([item({ id: 5, state: 'in_progress' })], state)).toBeUndefined();
    expect(pickProbeTarget([], state)).toBeUndefined();
  });
});

describe('collectStalled — I-1/I-7 (v0.6.0): plain-English reason + the 403 source-page out', () => {
  it('interrupted items carry the raw interrupt reason for the popup to translate', () => {
    const state = stateWith(item({ state: 'interrupted', reason: 'NETWORK_TIMEOUT' }), (t) => {
      t.lastProgressAt = NOW - 2 * SEC;
    });
    const got = collectStalled(
      [item({ state: 'interrupted', reason: 'NETWORK_TIMEOUT' })],
      state,
      settings(),
      NOW,
    );
    expect(got[0]!.interruptReason).toBe('NETWORK_TIMEOUT');
  });

  it('a SERVER_FORBIDDEN with a known referrer carries it — the popup offers the source page', () => {
    const state = stateWith(item({ state: 'interrupted', reason: 'SERVER_FORBIDDEN' }), (t) => {
      t.lastProgressAt = NOW - 2 * SEC;
      t.handsOff = 'policy';
    });
    const got = collectStalled(
      [item({ state: 'interrupted', reason: 'SERVER_FORBIDDEN', referrer: 'https://example.com/dl' })],
      state,
      settings(),
      NOW,
    );
    expect(got[0]!.status).toBe('needs-user');
    expect(got[0]!.interruptReason).toBe('SERVER_FORBIDDEN');
    expect(got[0]!.referrer).toBe('https://example.com/dl');
  });

  it('any other reason never carries a referrer — the action is 403-specific (I-7)', () => {
    const state = stateWith(item({ state: 'interrupted', reason: 'NETWORK_FAILED' }), (t) => {
      t.lastProgressAt = NOW - 2 * SEC;
    });
    const got = collectStalled(
      [item({ state: 'interrupted', reason: 'NETWORK_FAILED', referrer: 'https://example.com/dl' })],
      state,
      settings(),
      NOW,
    );
    expect(got[0]!.interruptReason).toBe('NETWORK_FAILED');
    expect(got[0]!.referrer).toBeUndefined();
  });

  it('no reason reported → no interruptReason field', () => {
    const state = stateWith(item({ state: 'interrupted', reason: '' }), (t) => {
      t.lastProgressAt = NOW - 2 * SEC;
    });
    const got = collectStalled([item({ state: 'interrupted', reason: '' })], state, settings(), NOW);
    expect(got[0]!.interruptReason).toBeUndefined();
  });
});

describe('collectStalled — I-8 (v0.7.0): the CLI-escape URL', () => {
  it('plain http(s) items carry the URL; page-tied schemes never do', () => {
    const state = stateWith(item({ state: 'interrupted', reason: 'NETWORK_FAILED' }), (t) => {
      t.lastProgressAt = NOW - 2 * SEC;
    });
    const got = collectStalled(
      [item({ state: 'interrupted', reason: 'NETWORK_FAILED' })],
      state,
      settings(),
      NOW,
    );
    expect(got[0]!.url).toBe('https://cdn.example/f.zip');

    const blobUrl = 'blob:https://example.com/uuid';
    const blobState = stateWith(
      item({ state: 'interrupted', reason: 'NETWORK_FAILED', url: blobUrl }),
      (t) => {
        t.lastProgressAt = NOW - 2 * SEC;
      },
    );
    const blob = collectStalled(
      [item({ state: 'interrupted', reason: 'NETWORK_FAILED', url: blobUrl })],
      blobState,
      settings(),
      NOW,
    );
    expect(blob[0]!.url).toBeUndefined();
  });
});

describe('collectStalled — I-14 (v0.8.0): blocked hosts are never listed', () => {
  it('a blocked host is excluded from attention entirely (badge and list agree)', () => {
    const state = stateWith(item({ state: 'interrupted', reason: 'NETWORK_FAILED' }), (t) => {
      t.lastProgressAt = NOW - 2 * SEC;
    });
    const same = [item({ state: 'interrupted', reason: 'NETWORK_FAILED' })];
    // no rule → listed (the D49 baseline)
    expect(collectStalled(same, state, settings(), NOW)).toHaveLength(1);
    // blocked → invisible, even though still tracked
    expect(
      collectStalled(same, state, settings({ domainBlocked: ['cdn.example'] }), NOW),
    ).toHaveLength(0);
    // a sibling host is untouched by the rule
    expect(
      collectStalled(
        [item({ state: 'interrupted', reason: 'NETWORK_FAILED', host: 'other.example', url: 'https://other.example/f.zip' })],
        state,
        settings({ domainBlocked: ['other.example'] }),
        NOW,
      ),
    ).toHaveLength(1);
  });
});
