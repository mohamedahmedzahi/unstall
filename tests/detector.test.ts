import { describe, expect, it } from 'vitest';
import { decide, interruptVerdict } from '../src/core/detector';
import { HEIR_GRACE_MS } from '../src/core/constants';
import type {
  DownloadItemView,
  Settings,
  TrackedDownload,
  WatchdogStats,
} from '../src/core/types';
import { emptyState, markAttempt, markProgress, reconcileMissing, seedTrack, amnesty } from '../src/core/state';
import { backoffMs } from '../src/core/backoff';

const NOW = 1_000_000_000;

const settings = (over: Partial<Settings> = {}): Settings => ({
  enabled: true,
  stallAfterSec: 90,
  maxAttempts: 8,
  experimentalRestart: false,
  autoRestart: true,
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
    // I-10 (v0.7.0): the first progress also initializes the rate anchor.
    expect(verdict).toEqual({ kind: 'progress', bytes: 1500, rollRateWindow: true });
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
    // and with both restart settings off it never restarts
    expect(
      decide({ tracked: tracked({ attempts: 7 }), item: item(), settings: settings({ autoRestart: false }), domains: {}, now: NOW }),
    ).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });

  it('restarts a network interrupt the browser says is non-resumable (D45)', () => {
    // canResume=false → resume() would fail with Chromium's
    // "DownloadItem.canResume must be true" — go straight to restart.
    expect(
      decide({
        tracked: tracked(),
        item: item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: false }),
        settings: settings(),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'act', action: 'restart', trigger: 'interrupted' });
    // unknown resumability → keep the cheap resume rung first
    expect(
      decide({
        tracked: tracked(),
        item: item({ state: 'interrupted', reason: 'NETWORK_FAILED' }),
        settings: settings(),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'act', action: 'resume', trigger: 'interrupted' });
    // resumable → plain resume
    expect(
      decide({
        tracked: tracked(),
        item: item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: true }),
        settings: settings(),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'act', action: 'resume', trigger: 'interrupted' });
    // non-resumable but restarts disabled → old semantics (a doomed resume)
    expect(
      decide({
        tracked: tracked(),
        item: item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: false }),
        settings: settings({ autoRestart: false, experimentalRestart: false }),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'act', action: 'resume', trigger: 'interrupted' });
  });

  it('restarts once a resume actually errored, even on stalled items (D45)', () => {
    // escalate=true (a resume/kick errored) + autoRestart on → restart
    expect(
      decide({ tracked: tracked({ escalate: true }), item: item(), settings: settings(), domains: {}, now: NOW }),
    ).toEqual({ kind: 'act', action: 'restart', trigger: 'stalled' });
    // escalate but autoRestart off → old semantics, kicks keep coming
    expect(
      decide({ tracked: tracked({ escalate: true }), item: item(), settings: settings({ autoRestart: false }), domains: {}, now: NOW }),
    ).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
    // interrupted + escalate → restart (resume already proved dead)
    expect(
      decide({
        tracked: tracked({ escalate: true }),
        item: item({ state: 'interrupted', reason: 'NETWORK_TIMEOUT' }),
        settings: settings(),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'act', action: 'restart', trigger: 'interrupted' });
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
      tracked: tracked({ wePaused: true, lastProgressAt: NOW, lastActionAt: NOW - 30_000 }),
      item: item({ paused: true }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'ignore', why: 'kick-in-flight' });
  });

  it('rescues a kick wedged mid-flight instead of ignoring it forever (D48)', () => {
    // 11 minutes after the kick started, the unpause never materialized —
    // the watchdog finishes the kick itself with a plain resume.
    const verdict = decide({
      tracked: tracked({
        wePaused: true,
        lastProgressAt: NOW - 11 * 60_000,
        lastActionAt: NOW - 11 * 60_000,
      }),
      item: item({ paused: true }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'resume', trigger: 'paused' });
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
    const t = tracked({ attempts: 4, nextAttemptAt: NOW + 60_000, givenUp: false, lastAction: 'kick', escalate: true });
    markProgress(t, 5000, NOW);
    expect(t.attempts).toBe(0);
    expect(t.nextAttemptAt).toBe(0);
    expect(t.lastBytes).toBe(5000);
    expect(t.lastProgressAt).toBe(NOW);
    expect(t.lastAction).toBeUndefined();
    expect(t.escalate).toBe(false);
  });

  it('markAttempt increments and records backoff + timestamp', () => {
    const t = tracked();
    markAttempt(t, 'kick', NOW + backoffMs(1), NOW);
    expect(t.attempts).toBe(1);
    expect(t.lastAction).toBe('kick');
    expect(t.lastActionAt).toBe(NOW);
    expect(t.nextAttemptAt).toBe(NOW + 30_000);
  });

  it('amnesty resets the ladder budget after an outage (D46)', () => {
    const t = tracked({
      attempts: 5,
      nextAttemptAt: NOW + 300_000,
      escalate: true,
      givenUp: true,
    });
    amnesty(t);
    expect(t.attempts).toBe(0);
    expect(t.nextAttemptAt).toBe(0);
    expect(t.escalate).toBe(false);
    expect(t.givenUp).toBe(false);
  });

  it('seedTrack and reconcileMissing keep the map in sync with the sample (F2 semantics)', async () => {
    const state = emptyState();
    seedTrack(state, item({ id: 9 }), NOW);
    seedTrack(state, item({ id: 10 }), NOW);
    expect(Object.keys(state.downloads).length).toBe(2);
    // Absent ids are no longer deleted on sight — they earn a miss tick
    // (the full forget protocol lives in tests/state.test.ts).
    const got = await reconcileMissing(state, new Set([10]), async () => undefined);
    expect(Object.keys(state.downloads)).toEqual(['9', '10']);
    expect(state.downloads['9']!.missTicks).toBe(1);
    expect(got.found).toEqual([]);
    expect(got.forgotten).toEqual([]);
  });

  it('emptyState has a sane shape', () => {
    const state = emptyState();
    const stats: WatchdogStats = state.stats;
    expect(stats.recovered).toBe(0);
    expect(stats.actions.kick).toBe(0);
    expect(state.version).toBe(1);
  });
});

describe('interruptVerdict — the interrupt fast path (D49, 2026-12-16 field log)', () => {
  // Regression: the exact timeline from the v0.3.3 field log, where the
  // watchdog SAW "Failed - Network error" (canResume=true, recoverable)
  // and did nothing until the next tick — which never acted either.

  it('test 1, 18:59:44Z: online interrupt, canResume=true → resume NOW', () => {
    const verdict = interruptVerdict(
      tracked(),
      item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: true }),
      settings(),
      {},
      true,
      NOW,
    );
    expect(verdict).toEqual({ kind: 'act', action: 'resume', trigger: 'interrupted' });
  });

  it('test 2, 19:06:31Z: interrupt while offline → hold (no attempts burned)', () => {
    const verdict = interruptVerdict(
      tracked(),
      item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: true }),
      settings(),
      {},
      false,
      NOW,
    );
    expect(verdict).toEqual({ kind: 'ignore', why: 'offline-hold' });
  });

  it('non-resumable interrupt with autoRestart → restart NOW (not a dead resume)', () => {
    const verdict = interruptVerdict(
      tracked(),
      item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: false }),
      settings(),
      {},
      true,
      NOW,
    );
    expect(verdict).toEqual({ kind: 'act', action: 'restart', trigger: 'interrupted' });
  });

  it('respects the backoff a previous attempt earned (D19 — converges, never loops)', () => {
    const verdict = interruptVerdict(
      tracked({ attempts: 1, nextAttemptAt: NOW + 30_000 }),
      item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: true }),
      settings(),
      {},
      true,
      NOW,
    );
    expect(verdict).toEqual({ kind: 'waiting-backoff', msLeft: 30_000 });
  });

  it('respects the attempt budget — exhausted means give-up, not a 9th try', () => {
    const verdict = interruptVerdict(
      tracked({ attempts: 8 }),
      item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: true }),
      settings(),
      {},
      true,
      NOW,
    );
    expect(verdict).toEqual({ kind: 'give-up' });
  });

  it('respects a paused watchdog and an open circuit breaker', () => {
    expect(
      interruptVerdict(
        tracked(),
        item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: true }),
        settings({ enabled: false }),
        {},
        true,
        NOW,
      ),
    ).toEqual({ kind: 'ignore', why: 'watchdog-disabled' });
    expect(
      interruptVerdict(
        tracked({ host: 'dead.example' }),
        item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: true, host: 'dead.example' }),
        settings(),
        { 'dead.example': { count: 5, until: NOW + 60_000 } },
        true,
        NOW,
      ),
    ).toEqual({ kind: 'ignore', why: 'circuit-open' });
  });
});

describe('F7 (v0.3.6) — danger gate: Safe Browsing holds', () => {
  it('never acts while the browser holds the file for a user decision — even fully stalled', () => {
    // The stall window matured (tracked() seeds 200 s ago); a danger-held
    // download must never be kicked/resumed/restarted — the fix IS the
    // user's click, and auto-accepting is a security anti-pattern.
    const verdict = decide({
      tracked: tracked(),
      item: item({ danger: 'file' }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'ignore', why: 'danger-hold' });
  });

  it('holds interrupted downloads too — restart cannot bypass the prompt', () => {
    const verdict = decide({
      tracked: tracked(),
      item: item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: false, danger: 'uncommon' }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'ignore', why: 'danger-hold' });
  });

  it('acts again once the verdict is safe/accepted/policy-allowlisted (or unreported)', () => {
    for (const danger of ['safe', 'accepted', 'allowlistedByPolicy', undefined]) {
      const verdict = decide({
        tracked: tracked(),
        item: item({ danger }),
        settings: settings(),
        domains: {},
        now: NOW,
      });
      expect(verdict).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
    }
  });
});

describe('F9 (v0.3.6) — scheme guard', () => {
  it('hands off interrupted blob:/data:/filesystem: downloads without spending attempts', () => {
    for (const url of [
      'blob:https://example.com/uuid',
      'data:text/plain;base64,QQ==',
      'filesystem:https://example.com/temp/x.bin',
    ]) {
      const verdict = decide({
        tracked: tracked(),
        item: item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: false, url, host: '(none)' }),
        settings: settings(),
        domains: {},
        now: NOW,
      });
      expect(verdict).toEqual({ kind: 'hands-off', reason: 'scheme' });
    }
  });

  it('a stalled in-progress blob: download still gets the normal ladder (a kick may work)', () => {
    const verdict = decide({
      tracked: tracked(),
      item: item({ url: 'blob:https://example.com/uuid' }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });
});

describe('F12 (v0.3.6) — policy blocks', () => {
  it('SERVER_FORBIDDEN on a restart heir gets one probe — the alternate URL rung', () => {
    const verdict = decide({
      tracked: tracked({
        attempts: 1,
        heir: { seededAt: NOW - 60_000, rung: 'url', wasHtml: false, canaryCount: 0 },
      }),
      item: item({ state: 'interrupted', reason: 'SERVER_FORBIDDEN', canResume: false }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'restart', trigger: 'interrupted' });
  });

  it('hands off once both restart rungs are spent — no 8-attempt burn on a 403', () => {
    const verdict = decide({
      tracked: tracked({
        attempts: 2,
        heir: { seededAt: NOW - 60_000, rung: 'final', wasHtml: false, canaryCount: 0 },
      }),
      item: item({ state: 'interrupted', reason: 'SERVER_FORBIDDEN', canResume: false }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'hands-off', reason: 'policy' });
  });

  it('SERVER_FORBIDDEN on the original download (not a heir) stays recoverable', () => {
    const verdict = decide({
      tracked: tracked(),
      item: item({ state: 'interrupted', reason: 'SERVER_FORBIDDEN', canResume: false }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'restart', trigger: 'interrupted' });
  });

  it('browser security blocks are hands-off immediately — zero probes, never restarted', () => {
    for (const reason of ['FILE_VIRUS_INFECTED', 'FILE_BLOCKED', 'FILE_SECURITY_CHECK_FAILED']) {
      const verdict = decide({
        tracked: tracked(),
        item: item({ state: 'interrupted', reason }),
        settings: settings(),
        domains: {},
        now: NOW,
      });
      expect(verdict).toEqual({ kind: 'hands-off', reason: 'policy' });
    }
  });
});

describe('F13 (v0.3.6) — heir grace', () => {
  it('a young heir is exempt from stall-kicks (the Save-As picker case, E7)', () => {
    const verdict = decide({
      tracked: tracked({ heir: { seededAt: NOW - 10_000, rung: 'url', wasHtml: false, canaryCount: 0 } }),
      item: item(),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'ignore', why: 'heir-grace' });
  });

  it('the grace ends after HEIR_GRACE_MS — normal stall detection resumes', () => {
    const verdict = decide({
      tracked: tracked({
        heir: { seededAt: NOW - HEIR_GRACE_MS - 1, rung: 'url', wasHtml: false, canaryCount: 0 },
      }),
      item: item(),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });

  it('progress always wins over the grace window', () => {
    const verdict = decide({
      tracked: tracked({ heir: { seededAt: NOW - 10_000, rung: 'url', wasHtml: false, canaryCount: 0 } }),
      item: item({ bytesReceived: 2000 }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'progress', bytes: 2000, rollRateWindow: true });
  });
});

describe('I-17 (v0.5.0) — Firefox 0-byte kick guard (apollo-download-manager #408)', () => {
  it('a stalled 0 B download on Firefox skips the kick rung: straight to restart', () => {
    // tracked() seeds lastBytes 1000 — a 0 B sample is no progress, so the
    // stall path runs; on Firefox a pause before the first byte can kill
    // the download outright, so the kick rung is bypassed.
    const verdict = decide({
      tracked: tracked(),
      item: item({ bytesReceived: 0 }),
      settings: settings(),
      domains: {},
      now: NOW,
      isFirefox: true,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'restart', trigger: 'stalled' });
  });

  it('with both restart rungs off, the kick stays — it is the only rung the user left', () => {
    const verdict = decide({
      tracked: tracked(),
      item: item({ bytesReceived: 0 }),
      settings: settings({ autoRestart: false, experimentalRestart: false }),
      domains: {},
      now: NOW,
      isFirefox: true,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });

  it('Chromium keeps the kick at 0 B — no documented hazard there', () => {
    const verdict = decide({
      tracked: tracked(),
      item: item({ bytesReceived: 0 }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });

  it('bytes already received keep the kick on Firefox too', () => {
    const verdict = decide({
      tracked: tracked(),
      item: item({ bytesReceived: 1000 }),
      settings: settings(),
      domains: {},
      now: NOW,
      isFirefox: true,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });
});

describe('I-10 (v0.7.0) — the zombie-trickle floor (opt-in)', () => {
  const MB = 1024 * 1024;
  const trickle = (over: Partial<Settings> = {}) => settings({ trickleFloorKbps: 10, ...over });
  const crawl = (over: Partial<TrackedDownload> = {}) =>
    tracked({ rateWindowAt: NOW - 61_000, rateWindowBytes: 1000, ...over });

  it('is off by default: slow progress is still progress', () => {
    const verdict = decide({
      tracked: crawl(),
      item: item({ bytesReceived: 2000, totalBytes: 50 * MB }),
      settings: settings(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'progress', bytes: 2000, rollRateWindow: true });
  });

  it('with no anchor yet, the first progress initializes one', () => {
    const verdict = decide({
      tracked: tracked(),
      item: item({ bytesReceived: 1500, totalBytes: 50 * MB }),
      settings: trickle(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'progress', bytes: 1500, rollRateWindow: true });
  });

  it('an immature window is not judged — a full 60 s of slowness first', () => {
    const verdict = decide({
      tracked: tracked({ rateWindowAt: NOW - 30_000, rateWindowBytes: 1000 }),
      item: item({ bytesReceived: 2000, totalBytes: 50 * MB }),
      settings: trickle(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'progress', bytes: 2000, rollRateWindow: false });
  });

  it('sustained sub-floor progress on a big file is a stall verdict', () => {
    // 1000 B in 61 s ≈ 16 B/s — deep under the 10 KB/s floor.
    const verdict = decide({
      tracked: crawl(),
      item: item({ bytesReceived: 2000, totalBytes: 50 * MB }),
      settings: trickle(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });

  it('files under 5 MB are exempt — the classic stall path owns them', () => {
    const verdict = decide({
      tracked: crawl(),
      item: item({ bytesReceived: 2000, totalBytes: 4 * MB }),
      settings: trickle(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'progress', bytes: 2000, rollRateWindow: true });
  });

  it('a healthy rate rolls the window forward instead of acting', () => {
    // 999,000 B in 61 s ≈ 16 KB/s — above the 10 KB/s floor.
    const verdict = decide({
      tracked: crawl(),
      item: item({ bytesReceived: 1_000_000, totalBytes: 50 * MB }),
      settings: trickle(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'progress', bytes: 1_000_000, rollRateWindow: true });
  });

  it('a byte regression invalidates the window (stale anchor), never acts', () => {
    // Progress relative to lastBytes (100 → 500), but BELOW the anchor
    // (1000) — a browser-level retry reset the counter after the anchor
    // was taken. The window is stale, not a trickle.
    const verdict = decide({
      tracked: crawl({ lastBytes: 100 }),
      item: item({ bytesReceived: 500, totalBytes: 50 * MB }),
      settings: trickle(),
      domains: {},
      now: NOW,
    });
    expect(verdict).toEqual({ kind: 'progress', bytes: 500, rollRateWindow: true });
  });

  it('converges: the frozen anchor means backoff and budget, not kick loops', () => {
    // After the first trickle act (attempts=1 + backoff), the anchor stays
    // frozen — the next trickle verdict waits out the backoff, and the
    // budget eventually exhausts. Slow progress never resets attempts here
    // precisely because the verdict is not 'progress'.
    expect(
      decide({
        tracked: crawl({ attempts: 1, nextAttemptAt: NOW + 30_000 }),
        item: item({ bytesReceived: 2000, totalBytes: 50 * MB }),
        settings: trickle(),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'waiting-backoff', msLeft: 30_000 });
    expect(
      decide({
        tracked: crawl({ attempts: 8 }),
        item: item({ bytesReceived: 2000, totalBytes: 50 * MB }),
        settings: trickle(),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'give-up' });
  });

  it('an unknown total falls back to the bytes already received', () => {
    const verdict = decide({
      tracked: tracked({ rateWindowAt: NOW - 61_000, rateWindowBytes: 50 * MB }),
      item: item({ bytesReceived: 51 * MB, totalBytes: 0 }),
      settings: trickle(),
      domains: {},
      now: NOW,
    });
    // 1 MB in 61 s ≈ 17 KB/s — ABOVE the floor: healthy, window rolls.
    expect(verdict).toEqual({ kind: 'progress', bytes: 51 * MB, rollRateWindow: true });
  });
});

describe('I-11 (v0.7.0) — the auto-restart size cap', () => {
  const MB = 1024 * 1024;
  const big = (over: Partial<DownloadItemView> = {}) =>
    item({
      state: 'interrupted',
      reason: 'NETWORK_FAILED',
      canResume: false,
      totalBytes: 600 * MB,
      ...over,
    });

  it('a non-resumable interrupt over the cap is handed to the user, not restarted', () => {
    expect(
      decide({ tracked: tracked(), item: big(), settings: settings(), domains: {}, now: NOW }),
    ).toEqual({ kind: 'hands-off', reason: 'size' });
  });

  it('under the cap the restart rung stays automatic', () => {
    expect(
      decide({
        tracked: tracked(),
        item: big({ totalBytes: 400 * MB }),
        settings: settings(),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'act', action: 'restart', trigger: 'interrupted' });
  });

  it('cap 0 disables the guardrail entirely', () => {
    expect(
      decide({
        tracked: tracked(),
        item: big(),
        settings: settings({ restartCapMb: 0 }),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'act', action: 'restart', trigger: 'interrupted' });
  });

  it('unknown totals fall back to the bytes already received', () => {
    expect(
      decide({
        tracked: tracked(),
        item: big({ totalBytes: 0, bytesReceived: 600 * MB }),
        settings: settings(),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'hands-off', reason: 'size' });
  });

  it('the stalled-side restart rungs are capped too (escalate, 0-byte Firefox)', () => {
    // escalate=true → actionFor picks restart on a stalled item
    expect(
      decide({
        tracked: tracked({ escalate: true }),
        item: item({ totalBytes: 600 * MB }),
        settings: settings(),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'hands-off', reason: 'size' });
    // 0-byte Firefox + restarts on → the I-17 restart rung, capped too
    expect(
      decide({
        tracked: tracked(),
        item: item({ bytesReceived: 0, totalBytes: 600 * MB }),
        settings: settings(),
        domains: {},
        now: NOW,
        isFirefox: true,
      }),
    ).toEqual({ kind: 'hands-off', reason: 'size' });
  });

  it('kicks and resumes are never capped — only from-zero restarts cost', () => {
    expect(
      decide({
        tracked: tracked(),
        item: item({ totalBytes: 600 * MB }),
        settings: settings(),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
    expect(
      decide({
        tracked: tracked(),
        item: item({
          state: 'interrupted',
          reason: 'NETWORK_FAILED',
          canResume: true,
          totalBytes: 600 * MB,
        }),
        settings: settings(),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'act', action: 'resume', trigger: 'interrupted' });
  });
});

describe('I-14 (v0.8.0) — per-host rules', () => {
  const openCircuit = { 'cdn.example': { count: 5, until: NOW + 60_000 } };

  it('a blocked host is ignored — even stalled, even mid-interrupt', () => {
    expect(
      decide({
        tracked: tracked(),
        item: item(),
        settings: settings({ domainBlocked: ['cdn.example'] }),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'ignore', why: 'domain-blocked' });
    expect(
      decide({
        tracked: tracked(),
        item: item({ state: 'interrupted', reason: 'NETWORK_FAILED', canResume: false }),
        settings: settings({ domainBlocked: ['cdn.example'] }),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'ignore', why: 'domain-blocked' });
  });

  it('blocked outranks even a Safe Browsing hold — the user said never', () => {
    expect(
      decide({
        tracked: tracked(),
        item: item({ danger: 'fileSecurityCheckFailed' }),
        settings: settings({ domainBlocked: ['cdn.example'] }),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'ignore', why: 'domain-blocked' });
  });

  it('a pinned host is exempt from the circuit breaker', () => {
    // unpinned: circuit open → ignored (the pre-existing behavior)
    expect(
      decide({
        tracked: tracked(),
        item: item(),
        settings: settings(),
        domains: openCircuit,
        now: NOW,
      }),
    ).toEqual({ kind: 'ignore', why: 'circuit-open' });
    // pinned: same open circuit, but the ladder still acts
    expect(
      decide({
        tracked: tracked(),
        item: item(),
        settings: settings({ domainPinned: ['cdn.example'] }),
        domains: openCircuit,
        now: NOW,
      }),
    ).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });

  it('rules are host-exact — a blocked sibling host does not leak', () => {
    expect(
      decide({
        tracked: tracked({ host: 'other.example' }),
        item: item({ host: 'other.example', url: 'https://other.example/f.zip' }),
        settings: settings({ domainBlocked: ['cdn.example'] }),
        domains: {},
        now: NOW,
      }),
    ).toEqual({ kind: 'act', action: 'kick', trigger: 'stalled' });
  });
});
