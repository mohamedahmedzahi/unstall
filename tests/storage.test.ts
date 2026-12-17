import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STATE_KEY } from '../src/core/constants';
import { emptyState } from '../src/core/state';
import type { WatchdogState } from '../src/core/types';

/** Minimal storage.local stub (config.test.ts / diaglog.test.ts style). */
const store = new Map<string, unknown>();

let storage: typeof import('../src/core/storage');

beforeEach(async () => {
  store.clear();
  (globalThis as any).browser = {
    storage: {
      local: {
        get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) store.set(k, v);
        },
        remove: async (key: string) => {
          store.delete(key);
        },
      },
    },
  };
  vi.resetModules();
  storage = await import('../src/core/storage');
});

afterEach(() => {
  delete (globalThis as any).browser;
});

describe('storage hygiene (F15, v0.4.0)', () => {
  it('saveState never rejects — a failing write must not poison the tick pipeline', async () => {
    (globalThis as any).browser.storage.local.set = async () => {
      throw new Error('QUOTA_BYTES exceeded (simulated)');
    };
    const state: WatchdogState = emptyState();
    await expect(storage.saveState(state)).resolves.toBeUndefined();
  });

  it('writeHeartbeat never rejects either — the tick that produced it must survive', async () => {
    (globalThis as any).browser.storage.local.set = async () => {
      throw new Error('storage broke (simulated)');
    };
    await expect(storage.writeHeartbeat(false, 'simulated')).resolves.toBeUndefined();
  });

  it('loadState starts clean on an unknown shape — losing bookkeeping is safe, guessing is not', async () => {
    store.set(STATE_KEY, { version: 99, nope: true });
    const state = await storage.loadState();
    expect(state).toEqual(emptyState());
  });
});
