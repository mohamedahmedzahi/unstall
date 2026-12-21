import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mappedReasons, reasonKey } from '../src/core/reasons';

/**
 * I-1 (v0.6.0): the reason map's locale contract. The i18n key-usage scan
 * (i18n.test.ts) only sees literal t('…') calls — these keys are selected
 * at RUNTIME by reasonKey(), so a missing locale key would surface as the
 * raw key string in the popup. This file closes that gap the same way the
 * heartbeat contract tests close the note literals: the mapping is pinned
 * to both locale files, end to end.
 */
type MessageEntry = { message: string };

const load = (locale: string): Record<string, MessageEntry> =>
  JSON.parse(
    readFileSync(join(process.cwd(), 'public', '_locales', locale, 'messages.json'), 'utf8'),
  );

describe('reasonKey — I-1 (v0.6.0): plain-English InterruptReason', () => {
  it('every mapped reason has a message in BOTH locales', () => {
    // Chrome's documented enum is fully covered (20 codes); Firefox uses
    // the same names in `error`.
    expect(mappedReasons().length).toBeGreaterThanOrEqual(20);
    for (const locale of ['en', 'fr']) {
      const table = load(locale);
      for (const raw of mappedReasons()) {
        const key = reasonKey(raw)!;
        expect(table[key], `${locale}: reason ${raw} → key ${key}`).toBeDefined();
        expect(table[key]!.message, `${locale}:${key}`).toBeTruthy();
      }
    }
  });

  it('normalizes case — the enum is uppercase, stray values may not be', () => {
    expect(reasonKey('NETWORK_FAILED')).toBe('reasonNetworkFailed');
    expect(reasonKey('network_failed')).toBe('reasonNetworkFailed');
    expect(reasonKey('File_No_Space')).toBe('reasonFileNoSpace');
  });

  it('unmapped codes return undefined — the display site then shows the raw string', () => {
    expect(reasonKey('SOMETHING_EXOTIC')).toBeUndefined();
    expect(reasonKey('')).toBeUndefined();
  });
});
