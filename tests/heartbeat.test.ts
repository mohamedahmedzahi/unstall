import { describe, expect, it } from 'vitest';
import { isHeartbeatStale, isOfflineHold, isOfflineSuspect } from '../src/core/heartbeat';
import { NOTE_OFFLINE_HOLD, NOTE_OFFLINE_SUSPECT, STALE_HEARTBEAT_MS } from '../src/core/constants';
import type { Heartbeat } from '../src/core/types';

const NOW = Date.parse('2026-12-17T12:00:00Z');

const beat = (over: Partial<Heartbeat> = {}): Heartbeat => ({
  at: NOW - 30_000, // a healthy 30 s-old tick
  ok: true,
  ...over,
});

describe('isHeartbeatStale (F15, v0.4.0)', () => {
  it('a null heartbeat is not stale — the popup has its own "first heartbeat" state', () => {
    expect(isHeartbeatStale(null, NOW)).toBe(false);
  });

  it('a fresh heartbeat is not stale', () => {
    expect(isHeartbeatStale(beat(), NOW)).toBe(false);
  });

  it('exactly at the threshold is still not stale — strictly beyond is', () => {
    expect(isHeartbeatStale(beat({ at: NOW - STALE_HEARTBEAT_MS }), NOW)).toBe(false);
    expect(isHeartbeatStale(beat({ at: NOW - STALE_HEARTBEAT_MS - 1 }), NOW)).toBe(true);
  });

  it('a FAILING but recent tick is a live watchdog, not a stale one', () => {
    // A failing tick still refreshes `at` — only silence means wedged.
    expect(isHeartbeatStale(beat({ ok: false, note: 'boom' }), NOW)).toBe(false);
  });

  it('the threshold is five missed regular ticks (B3: wedged, not busy)', () => {
    expect(STALE_HEARTBEAT_MS).toBe(5 * 60_000);
  });
});

describe('isOfflineSuspect (I-6, v0.5.0)', () => {
  it('matches the note the background writes while retrying through a stuck-false signal', () => {
    expect(isOfflineSuspect(beat({ note: NOTE_OFFLINE_SUSPECT }))).toBe(true);
  });

  it('the hold note and the suspect note are two distinct states — never aliased', () => {
    // Holding (D12) and retrying-anyway (I-6) render different lines and
    // mean opposite behaviors; each predicate must exclude the other's note.
    expect(isOfflineSuspect(beat({ note: NOTE_OFFLINE_HOLD }))).toBe(false);
    expect(isOfflineHold(beat({ note: NOTE_OFFLINE_SUSPECT }))).toBe(false);
  });

  it('a failed tick, a noteless tick and no heartbeat are never suspect', () => {
    expect(isOfflineSuspect(beat({ ok: false, note: NOTE_OFFLINE_SUSPECT }))).toBe(false);
    expect(isOfflineSuspect(beat())).toBe(false);
    expect(isOfflineSuspect(null)).toBe(false);
  });
});
