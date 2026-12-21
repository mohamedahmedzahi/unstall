import { describe, expect, it } from 'vitest';
import {
  baseName,
  classifyInterrupt,
  dangerClear,
  filterRelevant,
  hostOf,
  isOpaqueScheme,
  looksLikeHtml,
  policyAttemptCap,
  toView,
} from '../src/core/sampler';
import { POLICY_ATTEMPT_CAP } from '../src/core/constants';

describe('hostOf', () => {
  it('extracts the hostname', () => {
    expect(hostOf('https://cdn.example.net/a/b.zip?x=1')).toBe('cdn.example.net');
  });

  it('uses a placeholder for opaque URLs', () => {
    expect(hostOf('blob:https://example.com/uuid')).toBe('(none)');
  });

  it('uses a placeholder for junk', () => {
    expect(hostOf('not a url')).toBe('(invalid)');
  });
});

describe('baseName', () => {
  it('handles POSIX and Windows separators', () => {
    expect(baseName('/home/u/Downloads/big.iso')).toBe('big.iso');
    expect(baseName('C:\\Users\\u\\Downloads\\big.iso')).toBe('big.iso');
  });
});

describe('toView', () => {
  it('maps the Chrome flavor (interruptReason)', () => {
    const view = toView({
      id: 3,
      state: 'interrupted',
      paused: false,
      bytesReceived: 10,
      totalBytes: 100,
      url: 'https://x.example/f.zip',
      filename: '/home/u/Downloads/f.zip',
      interruptReason: 'NETWORK_FAILED',
    });
    expect(view.reason).toBe('NETWORK_FAILED');
    expect(view.host).toBe('x.example');
    expect(view.filename).toBe('f.zip');
  });

  it('maps the Firefox flavor (error)', () => {
    const view = toView({
      id: 3,
      state: 'in_progress',
      paused: false,
      bytesReceived: 0,
      totalBytes: 0,
      url: 'https://y.example/f.zip',
      error: 'NETWORK_TIMEOUT',
    });
    expect(view.reason).toBe('NETWORK_TIMEOUT');
  });

  it('tolerates missing optionals', () => {
    const view = toView({ id: 7, state: 'in_progress', paused: false, bytesReceived: 4 });
    expect(view.url).toBe('');
    expect(view.host).toBe('(invalid)');
    expect(view.filename).toBeUndefined();
    expect(view.reason).toBe('');
    expect(view.canResume).toBeUndefined();
  });

  it('carries canResume through when the browser reports it (D45)', () => {
    expect(toView({ id: 1, canResume: false, state: 'interrupted', paused: false, bytesReceived: 2, totalBytes: 4 }).canResume).toBe(false);
    expect(toView({ id: 1, canResume: true, state: 'in_progress', paused: true, bytesReceived: 2, totalBytes: 4 }).canResume).toBe(true);
    // junk values fall back to unknown, never to a wrong boolean
    expect(toView({ id: 1, canResume: 'false', state: 'in_progress', paused: false, bytesReceived: 2, totalBytes: 4 }).canResume).toBeUndefined();
  });

  it('parses startTime into epoch ms for the adoption window (D50)', () => {
    const iso = '2026-12-16T19:06:31.000Z';
    expect(toView({ id: 1, startTime: iso, state: 'interrupted', paused: false }).startedAt).toBe(
      Date.parse(iso),
    );
    // absent or junk → undefined, never NaN
    expect(toView({ id: 1, state: 'interrupted', paused: false }).startedAt).toBeUndefined();
    expect(toView({ id: 1, startTime: 'not a date', state: 'interrupted', paused: false }).startedAt).toBeUndefined();
  });

  it('maps danger, finalUrl and mime when Chrome reports them (F7/F8, v0.3.6)', () => {
    const view = toView({
      id: 5,
      state: 'in_progress',
      paused: false,
      bytesReceived: 1,
      totalBytes: 2,
      url: 'https://x.example/f.zip',
      finalUrl: 'https://cdn.x.example/real.zip',
      mime: 'application/zip',
      danger: 'safe',
    });
    expect(view.danger).toBe('safe');
    expect(view.finalUrl).toBe('https://cdn.x.example/real.zip');
    expect(view.mime).toBe('application/zip');
  });

  it('keeps danger/finalUrl/mime undefined when absent — Firefox reports no hold it does not have', () => {
    const view = toView({ id: 5, state: 'in_progress', paused: false, bytesReceived: 1 });
    expect(view.danger).toBeUndefined();
    expect(view.finalUrl).toBeUndefined();
    expect(view.mime).toBeUndefined();
  });
});

describe('dangerClear (F7, v0.3.6)', () => {
  it('clears safe/accepted/allowlistedByPolicy and a missing verdict', () => {
    expect(dangerClear(undefined)).toBe(true);
    expect(dangerClear('safe')).toBe(true);
    expect(dangerClear('accepted')).toBe(true);
    expect(dangerClear('allowlistedByPolicy')).toBe(true);
  });

  it('holds on every other danger value — the async scanning states included', () => {
    for (const danger of [
      'file',
      'url',
      'content',
      'uncommon',
      'host',
      'unwanted',
      'asyncScanning',
      'accountCompromise',
    ]) {
      expect(dangerClear(danger)).toBe(false);
    }
  });
});

describe('isOpaqueScheme (F9, v0.3.6)', () => {
  it('flags blob:, data: and filesystem: (case-insensitive)', () => {
    expect(isOpaqueScheme('blob:https://e.com/u')).toBe(true);
    expect(isOpaqueScheme('DATA:text/plain,hi')).toBe(true);
    expect(isOpaqueScheme('filesystem:https://e.com/x')).toBe(true);
  });

  it('passes http(s) and everything that is not an opaque scheme', () => {
    expect(isOpaqueScheme('https://e.com/f.zip')).toBe(false);
    expect(isOpaqueScheme('http://e.com/f.zip')).toBe(false);
    expect(isOpaqueScheme('')).toBe(false);
  });
});

describe('looksLikeHtml (F8, v0.3.6) — the canary trigger', () => {
  it('detects HTML mime types and .html/.htm filenames', () => {
    expect(looksLikeHtml({ mime: 'text/html; charset=utf-8', filename: 'f.zip' })).toBe(true);
    expect(looksLikeHtml({ mime: 'application/xhtml+xml' })).toBe(true);
    expect(looksLikeHtml({ filename: 'login.html' })).toBe(true);
    expect(looksLikeHtml({ filename: 'report.htm' })).toBe(true);
  });

  it('a plain file is not the canary', () => {
    expect(looksLikeHtml({ mime: 'application/zip', filename: 'f.zip' })).toBe(false);
    expect(looksLikeHtml({})).toBe(false);
  });
});

describe('classifyInterrupt — F12 (v0.3.6) policy class', () => {
  it('SERVER_FORBIDDEN is policy only on a restart heir (extension-context 403)', () => {
    expect(classifyInterrupt('SERVER_FORBIDDEN')).toBe('recoverable');
    expect(classifyInterrupt('SERVER_FORBIDDEN', true)).toBe('policy');
  });

  it('browser security blocks are always policy, heir or not', () => {
    expect(classifyInterrupt('FILE_VIRUS_INFECTED')).toBe('policy');
    expect(classifyInterrupt('FILE_BLOCKED')).toBe('policy');
    expect(classifyInterrupt('FILE_SECURITY_CHECK_FAILED')).toBe('policy');
    expect(classifyInterrupt('FILE_BLOCKED', true)).toBe('policy');
  });

  it('other file problems stay fatal', () => {
    expect(classifyInterrupt('FILE_NO_SPACE')).toBe('fatal');
  });
});

describe('policyAttemptCap (F12, v0.3.6)', () => {
  it('security blocks get zero probes; a forbidden heir gets the two restart rungs', () => {
    expect(policyAttemptCap('FILE_VIRUS_INFECTED')).toBe(0);
    expect(policyAttemptCap('FILE_BLOCKED')).toBe(0);
    expect(policyAttemptCap('FILE_SECURITY_CHECK_FAILED')).toBe(0);
    expect(policyAttemptCap('SERVER_FORBIDDEN')).toBe(POLICY_ATTEMPT_CAP);
  });
});

describe('classifyInterrupt', () => {
  it('network, server and crash reasons are recoverable', () => {
    expect(classifyInterrupt('NETWORK_FAILED')).toBe('recoverable');
    expect(classifyInterrupt('NETWORK_TIMEOUT')).toBe('recoverable');
    expect(classifyInterrupt('SERVER_FORBIDDEN')).toBe('recoverable');
    expect(classifyInterrupt('CRASH')).toBe('recoverable');
  });

  it('user reasons are untouchable', () => {
    expect(classifyInterrupt('USER_CANCELED')).toBe('user');
    expect(classifyInterrupt('USER_SHUTDOWN')).toBe('user');
  });

  it('file problems are fatal', () => {
    expect(classifyInterrupt('FILE_NO_SPACE')).toBe('fatal');
  });

  it('empty reasons get one bounded attempt', () => {
    expect(classifyInterrupt('')).toBe('recoverable');
  });
});

describe('filterRelevant', () => {
  const NOW = Date.parse('2026-12-16T19:07:33Z');
  const HOUR = 60 * 60 * 1000;

  const item = (over: Record<string, unknown>): any => ({
    paused: false,
    bytesReceived: 10,
    totalBytes: 100,
    url: 'https://cdn.example/f.zip',
    ...over,
  });

  it('keeps in-progress plus interrupted-but-tracked', () => {
    const got = filterRelevant(
      [item({ id: 1, state: 'in_progress' }), item({ id: 4, state: 'interrupted' })],
      new Set([4]),
      NOW,
    );
    expect(got.map((i) => i.id)).toEqual([1, 4]);
  });

  describe('F1/F4 (v0.3.5) — classification over ONE unfiltered snapshot', () => {
    it('excludes completed downloads even when tracked — completion is the tick pass’s job', () => {
      const got = filterRelevant(
        [item({ id: 1, state: 'complete' }), item({ id: 2, state: 'in_progress' })],
        new Set([1, 2]),
        NOW,
      );
      expect(got.map((i) => i.id)).toEqual([2]);
    });

    it('a full limit-0 snapshot classifies identically to the old state-filtered searches', () => {
      // Mixed history exactly like the field: complete downloads, an
      // in-progress one, a tracked interrupted one, and an ancient
      // untracked interrupted one. Only the old "in_progress" +
      // "tracked-or-adoptable interrupted" sets may survive.
      const got = filterRelevant(
        [
          item({ id: 1, state: 'complete' }),
          item({ id: 2, state: 'in_progress' }),
          item({ id: 3, state: 'interrupted', reason: 'NETWORK_FAILED' }),
          item({ id: 4, state: 'interrupted', reason: 'NETWORK_FAILED', startedAt: NOW - 25 * HOUR }),
        ],
        new Set([3]),
        NOW,
      );
      expect(got.map((i) => i.id)).toEqual([2, 3]);
    });

    it('paused in-progress downloads stay in the sample — pause ownership is the delta layer’s problem, not the sampler’s', () => {
      const got = filterRelevant(
        [item({ id: 9, state: 'in_progress', paused: true })],
        new Set([9]),
        NOW,
      );
      expect(got.map((i) => i.id)).toEqual([9]);
    });
  });

  describe('adoption (D50) — the 2026-12-16 field-log regression', () => {
    it('adopts a fresh, untracked, network-failed download', () => {
      // The exact shape of test 2 in the field log: a download that went
      // interrupted while its bookkeeping was missing, seen by the
      // net.online sweep — it must NOT be invisible (relevant=0) again.
      const got = filterRelevant(
        [item({ id: 944, state: 'interrupted', reason: 'NETWORK_FAILED', canResume: true, startedAt: NOW - 2 * HOUR })],
        new Set<number>(),
        NOW,
      );
      expect(got.map((i) => i.id)).toEqual([944]);
    });

    it('never adopts user cancels or fatal interrupts', () => {
      const got = filterRelevant(
        [
          item({ id: 1, state: 'interrupted', reason: 'USER_CANCELED', startedAt: NOW - 1000 }),
          item({ id: 2, state: 'interrupted', reason: 'FILE_NO_SPACE', startedAt: NOW - 1000 }),
        ],
        new Set<number>(),
        NOW,
      );
      expect(got).toEqual([]);
    });

    it('does not reach into ancient history — 24 h window', () => {
      const got = filterRelevant(
        [item({ id: 1, state: 'interrupted', reason: 'NETWORK_FAILED', startedAt: NOW - 25 * HOUR })],
        new Set<number>(),
        NOW,
      );
      expect(got).toEqual([]);
    });

    it('requires a known start time to adopt (old saved items stay untouched)', () => {
      const got = filterRelevant(
        [item({ id: 1, state: 'interrupted', reason: 'NETWORK_FAILED' })], // no startedAt
        new Set<number>(),
        NOW,
      );
      expect(got).toEqual([]);
    });

    it('tracked interrupted downloads stay relevant regardless of freshness', () => {
      const got = filterRelevant(
        [item({ id: 7, state: 'interrupted', reason: 'FILE_NO_SPACE' })],
        new Set([7]),
        NOW,
      );
      expect(got.map((i) => i.id)).toEqual([7]);
    });
  });
});

describe('toView — F18/F20 (v0.4.0): endTime + incognito', () => {
  it('parses endTime into epoch ms — the adoption anchor once a download has failed', () => {
    const iso = '2026-12-17T09:04:28.000Z';
    expect(toView({ id: 1, endTime: iso, state: 'interrupted', paused: false }).endedAt).toBe(
      Date.parse(iso),
    );
    // absent or junk → undefined, never NaN
    expect(toView({ id: 1, state: 'in_progress', paused: false }).endedAt).toBeUndefined();
    expect(toView({ id: 1, endTime: 'not a date', state: 'interrupted', paused: false }).endedAt).toBeUndefined();
  });

  it('carries the incognito flag through when the browser reports it (F18)', () => {
    expect(toView({ id: 1, incognito: true, state: 'in_progress', paused: false }).incognito).toBe(true);
    expect(toView({ id: 1, incognito: false, state: 'in_progress', paused: false }).incognito).toBe(false);
    // junk / absent → undefined, never a guess
    expect(toView({ id: 1, incognito: 'yes', state: 'in_progress', paused: false }).incognito).toBeUndefined();
    expect(toView({ id: 1, state: 'in_progress', paused: false }).incognito).toBeUndefined();
  });
});

describe('filterRelevant — F20 (v0.4.0): adoption anchored on failure time', () => {
  const NOW = Date.parse('2026-12-17T12:00:00Z');
  const HOUR = 60 * 60 * 1000;

  const dead = (over: Record<string, unknown>): any => ({
    id: 1,
    state: 'interrupted',
    paused: false,
    bytesReceived: 10,
    totalBytes: 100,
    url: 'https://cdn.example/f.zip',
    reason: 'NETWORK_FAILED',
    ...over,
  });

  it('a marathon download that started 30 h ago but FAILED one hour ago is adoptable (C5)', () => {
    const got = filterRelevant(
      [dead({ startedAt: NOW - 30 * HOUR, endedAt: NOW - 1 * HOUR })],
      new Set<number>(),
      NOW,
    );
    expect(got.map((i) => i.id)).toEqual([1]);
  });

  it('a download that failed 25 h ago stays untouched, however long it ran', () => {
    const got = filterRelevant(
      [dead({ startedAt: NOW - 30 * HOUR, endedAt: NOW - 25 * HOUR })],
      new Set<number>(),
      NOW,
    );
    expect(got).toEqual([]);
  });

  it('startTime remains the backstop when endTime is unreported', () => {
    const got = filterRelevant(
      [dead({ startedAt: NOW - 2 * HOUR })],
      new Set<number>(),
      NOW,
    );
    expect(got.map((i) => i.id)).toEqual([1]);
  });

  it('no timestamps at all → not adoptable (old saved items stay untouched)', () => {
    expect(filterRelevant([dead({})], new Set<number>(), NOW)).toEqual([]);
  });
});

describe('toView — I-3/I-4 (v0.5.0/v0.6.0): referrer + byExtensionId', () => {
  it('carries the referrer through when the browser reports it (I-4)', () => {
    expect(
      toView({ id: 1, referrer: 'https://example.com/page', state: 'in_progress', paused: false })
        .referrer,
    ).toBe('https://example.com/page');
    expect(toView({ id: 1, state: 'in_progress', paused: false }).referrer).toBeUndefined();
  });

  it('carries byExtensionId — the initiator field, for recognizing our own export (I-3, M-3)', () => {
    expect(
      toView({ id: 1, byExtensionId: 'ext@id', state: 'in_progress', paused: false })
        .byExtensionId,
    ).toBe('ext@id');
    // Firefox never reports the field; junk stays undefined — never a guess.
    expect(
      toView({ id: 1, byExtensionId: 42, state: 'in_progress', paused: false }).byExtensionId,
    ).toBeUndefined();
    expect(toView({ id: 1, state: 'in_progress', paused: false }).byExtensionId).toBeUndefined();
  });
});
