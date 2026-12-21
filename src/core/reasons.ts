import type { MessageKey } from './i18n';

/**
 * I-1 (v0.6.0): plain-language InterruptReason translations.
 *
 * Browsers report interrupt reasons as raw enum strings ("NETWORK_FAILED",
 * "FILE_NO_SPACE"…) — right for classification (classifyInterrupt) and for
 * the copyable report (raw codes are kept there on purpose: deterministic,
 * diffable, search-friendly), useless for a human reading the popup. This
 * map turns the codes we can phrase into i18n keys; anything unmapped
 * displays as the raw code (never a blank, never a guess).
 *
 * The map covers Chrome's documented InterruptReason enum (Firefox uses the
 * same names in `error`). It is deliberately closed: unknown codes fall
 * back to the raw string at the display site. tests/reasons.test.ts pins
 * that every mapped key exists in BOTH locale files — the compiler cannot
 * check that, a test must (the i18n key-usage scan only sees literal
 * t('…') calls, not these dynamic keys).
 */
const REASON_KEYS: Record<string, MessageKey> = {
  NETWORK_FAILED: 'reasonNetworkFailed',
  NETWORK_TIMEOUT: 'reasonNetworkTimeout',
  NETWORK_DISCONNECTED: 'reasonNetworkDisconnected',
  NETWORK_SERVER_DOWN: 'reasonNetworkServerDown',
  NETWORK_INVALID_STATE: 'reasonNetworkInvalidState',
  SERVER_FAILED: 'reasonServerFailed',
  SERVER_FORBIDDEN: 'reasonServerForbidden',
  SERVER_BAD_CONTENT: 'reasonServerBadContent',
  SERVER_UNAUTHORIZED: 'reasonServerUnauthorized',
  SERVER_CERT_PROBLEM: 'reasonServerCertProblem',
  FILE_FAILED: 'reasonFileFailed',
  FILE_ACCESS_DENIED: 'reasonFileAccessDenied',
  FILE_NO_SPACE: 'reasonFileNoSpace',
  FILE_NAME_TOO_LONG: 'reasonFileNameTooLong',
  FILE_VIRUS_INFECTED: 'reasonFileVirusInfected',
  FILE_BLOCKED: 'reasonFileBlocked',
  FILE_SECURITY_CHECK_FAILED: 'reasonFileSecurityCheckFailed',
  USER_CANCELED: 'reasonUserCanceled',
  USER_SHUTDOWN: 'reasonUserShutdown',
  CRASH: 'reasonCrash',
};

/**
 * The i18n key for a raw interrupt reason, or undefined when unmapped —
 * the display site then shows the raw code as-is.
 */
export function reasonKey(reason: string): MessageKey | undefined {
  return REASON_KEYS[(reason ?? '').toUpperCase()];
}

/** Every mapped raw code — used by the locale-parity test. */
export function mappedReasons(): string[] {
  return Object.keys(REASON_KEYS);
}
