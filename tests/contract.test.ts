import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NOTE_OFFLINE_HOLD, NOTE_OFFLINE_SUSPECT } from '../src/core/constants';
import { isOfflineHold, isOfflineSuspect } from '../src/core/heartbeat';
import { readHeartbeat, writeHeartbeat } from '../src/core/storage';
import type { Heartbeat } from '../src/core/types';

/**
 * Cross-file string contracts (v0.4.1, field finding 1).
 *
 * The v0.4.0 field log's single biggest source of confusion was two string
 * literals that were supposed to match and didn't: background.ts wrote the
 * heartbeat note 'offline-hold' while popup/main.ts compared beat.note
 * against 'offline' — a pair that can never be equal, so the popup showed a
 * green "Watching" line through the entire offline window while the
 * watchdog was (correctly) holding.
 *
 * The fix is structural (both sides import NOTE_OFFLINE_HOLD; the popup
 * asks the pure predicate isOfflineHold), and these tests pin the contract
 * end to end: the literal, the predicate's behavior (including the exact
 * drift string that must never match again), and the persistence round
 * trip the note travels through between writer and reader.
 */

/** Minimal storage.local stub — a plain in-memory map (config.test.ts style). */
const store = new Map<string, unknown>();

beforeEach(() => {
  store.clear();
  (globalThis as any).browser = {
    storage: {
      local: {
        get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) store.set(k, v);
        },
      },
    },
  };
});

afterEach(() => {
  delete (globalThis as any).browser;
});

describe('offline-hold status contract (v0.4.1, field finding 1)', () => {
  it("the note literal is 'offline-hold' — changes are deliberate and visible", () => {
    // The diag log's tick note and any persisted heartbeats already carry
    // this string; renaming it silently would orphan every one of them.
    expect(NOTE_OFFLINE_HOLD).toBe('offline-hold');
  });

  it('isOfflineHold matches the note the background writes — and never the v0.4.0 drift string', () => {
    const holding: Heartbeat = { at: Date.now(), ok: true, note: NOTE_OFFLINE_HOLD };
    expect(isOfflineHold(holding)).toBe(true);
    // The exact v0.4.0 mismatch (background 'offline-hold' vs popup
    // 'offline'): this pair must never compare equal again.
    expect(isOfflineHold({ at: Date.now(), ok: true, note: 'offline' })).toBe(false);
    // A failed tick, a noteless tick and no heartbeat at all: not holding.
    expect(isOfflineHold({ at: Date.now(), ok: false, note: NOTE_OFFLINE_HOLD })).toBe(false);
    expect(isOfflineHold({ at: Date.now(), ok: true })).toBe(false);
    expect(isOfflineHold(null)).toBe(false);
  });

  it('writeHeartbeat → readHeartbeat round-trips the note — the popup sees exactly what the background wrote', async () => {
    await writeHeartbeat(true, NOTE_OFFLINE_HOLD);
    const beat = await readHeartbeat();
    expect(beat).not.toBeNull();
    expect(beat!.ok).toBe(true);
    expect(beat!.note).toBe(NOTE_OFFLINE_HOLD);
    // The popup's own predicate, fed the persisted beat the same way the
    // status report feeds it, must agree end to end.
    expect(isOfflineHold(beat)).toBe(true);
  });
});

describe('offline-suspect status contract (I-6, v0.5.0)', () => {
  it("the note literal is 'offline-suspect' — changes are deliberate and visible", () => {
    // Written by the tick while it retries through a stuck-false
    // navigator.onLine; renaming it silently would orphan persisted
    // heartbeats mid-incident.
    expect(NOTE_OFFLINE_SUSPECT).toBe('offline-suspect');
  });

  it('isOfflineSuspect matches the note the background writes — and never the hold note', () => {
    expect(isOfflineSuspect({ at: Date.now(), ok: true, note: NOTE_OFFLINE_SUSPECT })).toBe(true);
    // The two amber lines must stay distinct states: holding ≠ retrying-anyway.
    expect(isOfflineSuspect({ at: Date.now(), ok: true, note: NOTE_OFFLINE_HOLD })).toBe(false);
    expect(isOfflineHold({ at: Date.now(), ok: true, note: NOTE_OFFLINE_SUSPECT })).toBe(false);
    // Failed tick, noteless tick, no heartbeat: not suspect.
    expect(isOfflineSuspect({ at: Date.now(), ok: false, note: NOTE_OFFLINE_SUSPECT })).toBe(false);
    expect(isOfflineSuspect({ at: Date.now(), ok: true })).toBe(false);
    expect(isOfflineSuspect(null)).toBe(false);
  });

  it('writeHeartbeat → readHeartbeat round-trips the suspect note end to end', async () => {
    await writeHeartbeat(true, NOTE_OFFLINE_SUSPECT);
    const beat = await readHeartbeat();
    expect(beat).not.toBeNull();
    expect(beat!.note).toBe(NOTE_OFFLINE_SUSPECT);
    expect(isOfflineSuspect(beat)).toBe(true);
  });
});
