/**
 * Thin wrapper over the browser's native i18n. Message ids live in
 * public/_locales/<lang>/messages.json; tests/i18n.test.ts pins EN/FR
 * key parity and that every key used in code exists in both locales.
 */

/** The typed message ids WXT generates from public/_locales. */
export type MessageKey = Parameters<typeof browser.i18n.getMessage>[0];

/** Translate a message id; substitutions fill $PLACEHOLDER$ tokens. */
export function t(key: MessageKey, substitutions?: string | string[]): string {
  const message = browser.i18n.getMessage(key, substitutions);
  return message || key;
}

/** Apply data-i18n / data-i18n-title / data-i18n-aria-label / data-i18n-placeholder attributes. */
export function applyTranslations(root: ParentNode = document): void {
  // data-* attributes are plain strings, invisible to the compiler — the
  // key-usage test in tests/i18n.test.ts covers that gap.
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key as MessageKey);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    const key = el.dataset.i18nTitle;
    if (key) el.title = t(key as MessageKey);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-aria-label]').forEach((el) => {
    const key = el.dataset.i18nAriaLabel;
    if (key) el.setAttribute('aria-label', t(key as MessageKey));
  });
  // I-14 (v0.8.0): the host-rules input placeholder ("example.com").
  root.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]').forEach((el) => {
    const key = el.dataset.i18nPlaceholder;
    if (key) el.placeholder = t(key as MessageKey);
  });
}
