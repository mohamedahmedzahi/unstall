import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, getSettings, saveSettings, MAX_HOST_RULES } from '../src/core/config';
import { MAX_ATTEMPTS, SETTINGS_KEY } from '../src/core/constants';
import type { Settings } from '../src/core/types';

/** Minimal storage.local stub — a plain in-memory map. */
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

describe('settings guardrails', () => {
  it('returns defaults on a cold store', async () => {
    expect(await getSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('round-trips saved settings', async () => {
    const next: Settings = { ...DEFAULT_SETTINGS, stallAfterSec: 120, maxAttempts: 5 };
    await saveSettings(next);
    expect(await getSettings()).toEqual(next);
  });

  it('repairs corrupted numeric settings to the defaults', async () => {
    await saveSettings({ ...DEFAULT_SETTINGS, stallAfterSec: 1, maxAttempts: 99 });
    const s = await getSettings();
    expect(s.stallAfterSec).toBe(DEFAULT_SETTINGS.stallAfterSec);
    expect(s.maxAttempts).toBe(MAX_ATTEMPTS);
  });

  it('fills new fields from defaults for settings saved by v0.2.0', async () => {
    const legacy = { enabled: true, stallAfterSec: 45, experimentalRestart: false };
    store.set(SETTINGS_KEY, legacy);
    const s = await getSettings();
    expect(s.maxAttempts).toBe(MAX_ATTEMPTS);
    expect(s.stallAfterSec).toBe(45);
    expect(s.autoRestart).toBe(true); // v0.3.3: on unless explicitly disabled
  });

  it('keeps an explicit autoRestart=false, repairs a corrupted one (D45)', async () => {
    await saveSettings({ ...DEFAULT_SETTINGS, autoRestart: false });
    expect((await getSettings()).autoRestart).toBe(false);

    const corrupted = { ...DEFAULT_SETTINGS, autoRestart: 'yes' as unknown as boolean };
    store.set(SETTINGS_KEY, corrupted);
    expect((await getSettings()).autoRestart).toBe(true);
  });

  it('drops invalid debug knobs, keeps valid ones', async () => {
    await saveSettings({
      ...DEFAULT_SETTINGS,
      debugMaxAttempts: 0,
      debugBackoffScheduleSec: [5, -1],
    });
    const bad = await getSettings();
    expect(bad.debugMaxAttempts).toBeUndefined();
    expect(bad.debugBackoffScheduleSec).toBeUndefined();

    await saveSettings({
      ...DEFAULT_SETTINGS,
      debugMaxAttempts: 3,
      debugBackoffScheduleSec: [5, 10],
    });
    const ok = await getSettings();
    expect(ok.debugMaxAttempts).toBe(3);
    expect(ok.debugBackoffScheduleSec).toEqual([5, 10]);
  });

  it('fills the v0.7.0 fields from defaults for older stores, clamps garbage (I-10/I-11)', async () => {
    // a pre-0.7.0 store has neither field
    const legacy = { enabled: true, stallAfterSec: 45, experimentalRestart: false };
    store.set(SETTINGS_KEY, legacy);
    const s = await getSettings();
    expect(s.trickleFloorKbps).toBe(0); // off — the conservative default
    expect(s.restartCapMb).toBe(DEFAULT_SETTINGS.restartCapMb);

    // out-of-range values fall back (never hyperactive): 9999 → off, -5 → default
    await saveSettings({ ...DEFAULT_SETTINGS, trickleFloorKbps: 9999, restartCapMb: -5 });
    const clamped = await getSettings();
    expect(clamped.trickleFloorKbps).toBe(0);
    expect(clamped.restartCapMb).toBe(DEFAULT_SETTINGS.restartCapMb);

    // valid values survive the round trip
    await saveSettings({ ...DEFAULT_SETTINGS, trickleFloorKbps: 10, restartCapMb: 2000 });
    const ok = await getSettings();
    expect(ok.trickleFloorKbps).toBe(10);
    expect(ok.restartCapMb).toBe(2000);
  });

  it('fills the v0.8.0 fields from defaults for older stores (I-14/I-15)', async () => {
    const legacy = { enabled: true, stallAfterSec: 45, experimentalRestart: false };
    store.set(SETTINGS_KEY, legacy);
    const s = await getSettings();
    expect(s.domainBlocked).toEqual([]);
    expect(s.domainPinned).toEqual([]);
    expect(s.quietBadge).toBe(false);
  });

  it('sanitizes host rules: URLs become hosts, junk drops, dedup, cap (I-14)', async () => {
    await saveSettings({
      ...DEFAULT_SETTINGS,
      domainBlocked: [
        'https://CDN.Example.com/path?q=1', // → cdn.example.com
        'cdn.example.com', // dup
        'user@ftp.example.com:8080/x', // → ftp.example.com
        'not a host!', // junk → dropped
        42, // junk type → dropped
      ] as unknown as string[],
      domainPinned: 'nope' as unknown as string[], // not an array → []
    });
    const s = await getSettings();
    expect(s.domainBlocked).toEqual(['cdn.example.com', 'ftp.example.com']);
    expect(s.domainPinned).toEqual([]);

    const many = Array.from({ length: MAX_HOST_RULES + 5 }, (_, i) => `h${i}.example.com`);
    await saveSettings({ ...DEFAULT_SETTINGS, domainBlocked: many });
    expect((await getSettings()).domainBlocked).toHaveLength(MAX_HOST_RULES);
  });

  it('quietBadge keeps only an explicit true (I-15)', async () => {
    await saveSettings({ ...DEFAULT_SETTINGS, quietBadge: true });
    expect((await getSettings()).quietBadge).toBe(true);

    const corrupted = { ...DEFAULT_SETTINGS, quietBadge: 'yes' as unknown as boolean };
    store.set(SETTINGS_KEY, corrupted);
    expect((await getSettings()).quietBadge).toBe(false); // loud default
  });
});
