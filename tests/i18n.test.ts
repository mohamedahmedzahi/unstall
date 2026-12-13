import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type MessageEntry = { message: string; placeholders?: Record<string, { content: string }> };

const LOCALES = join(process.cwd(), 'public', '_locales');

function load(locale: string): Record<string, MessageEntry> {
  return JSON.parse(readFileSync(join(LOCALES, locale, 'messages.json'), 'utf8'));
}

const en = load('en');
const fr = load('fr');

describe('locale files (D25)', () => {
  it('ships exactly the same keys in EN and FR', () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort());
  });

  it('has a non-empty message for every key in every locale', () => {
    for (const [locale, table] of [
      ['en', en],
      ['fr', fr],
    ] as const) {
      for (const [key, entry] of Object.entries(table)) {
        expect(entry.message, `${locale}:${key}`).toBeTruthy();
      }
    }
  });

  it('keeps placeholder tokens identical across locales', () => {
    const tokens = (entry: MessageEntry) =>
      [...entry.message.matchAll(/\$(\w+)\$/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(en)) {
      // Key parity is asserted above, so both lookups must succeed.
      expect(tokens(fr[key]!), `fr:${key}`).toEqual(tokens(en[key]!));
    }
  });
});

describe('i18n key usage', () => {
  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      return e.isDirectory() ? walk(path) : /\.(ts|html)$/.test(e.name) ? [path] : [];
    });
  }

  const used = new Set<string>();
  for (const file of walk(join(process.cwd(), 'src'))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\bt\('(\w+)'/g)) {
      if (m[1]) used.add(m[1]);
    }
    for (const m of text.matchAll(/data-i18n(?:-[a-z]+)?="(\w+)"/g)) {
      if (m[1]) used.add(m[1]);
    }
  }

  it('every key referenced in code exists in both locales', () => {
    expect(used.size).toBeGreaterThan(10); // sanity: the scan found real usage
    for (const key of used) {
      expect(en[key], `missing EN key: ${key}`).toBeDefined();
      expect(fr[key], `missing FR key: ${key}`).toBeDefined();
    }
  });

  it('manifest __MSG__ ids exist in both locales', () => {
    const manifest = readFileSync(join(process.cwd(), 'wxt.config.ts'), 'utf8');
    for (const m of manifest.matchAll(/__MSG_(\w+)__/g)) {
      const key = m[1];
      if (!key) continue;
      expect(en[key], `manifest key ${key}`).toBeDefined();
      expect(fr[key], `manifest key ${key}`).toBeDefined();
    }
  });
});
