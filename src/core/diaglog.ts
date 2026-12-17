/**
 * Diagnostic ring buffer — the extension's black-box flight recorder (D47).
 *
 * Every watchdog decision, browser event translation, ladder action and
 * error string lands here, bounded to DIAGLOG_MAX_ENTRIES entries in
 * `storage.local`. The popup renders the tail and can copy a full
 * plain-text report; that report is what turns "it didn't do anything"
 * into "resume() failed: DownloadItem.canResume must be true".
 *
 * Privacy: entries carry ids, hostnames, byte counts, interrupt reasons
 * and API error strings — never URLs or filenames (D16 still rules).
 *
 * Robustness: logging must never break the watchdog — every entry is
 * fire-and-forget, writes are coalesced, and any storage failure is
 * swallowed (the console logger still fires).
 */

import { DIAGLOG_KEY, DIAGLOG_MAX_ENTRIES } from './constants';
import { logger } from './log';
import type { DiagEntry, DiagLevel, DiagReport, Settings, WatchdogState } from './types';

const console = logger('diaglog');

/** In-memory cache of the persisted entries (null = not loaded yet). */
let buffer: DiagEntry[] | null = null;
/** Coalesced flush timer — bursts of events share one storage write. */
let flushTimer: ReturnType<typeof setTimeout> | null = null;
/** In-flight flush chain (F15): concurrent flushes must never interleave
 *  their read-merge-write cycles or the store would double-count. */
let flushing: Promise<void> | null = null;

function entries(): DiagEntry[] {
  if (buffer === null) buffer = [];
  return buffer;
}

function cap(list: DiagEntry[]): DiagEntry[] {
  return list.length > DIAGLOG_MAX_ENTRIES
    ? list.slice(list.length - DIAGLOG_MAX_ENTRIES)
    : list;
}

async function readStore(): Promise<DiagEntry[]> {
  const stored = await browser.storage.local.get(DIAGLOG_KEY);
  const saved = stored[DIAGLOG_KEY] as DiagEntry[] | undefined;
  return Array.isArray(saved) ? cap(saved) : [];
}

async function writeStore(list: DiagEntry[]): Promise<void> {
  await browser.storage.local.set({ [DIAGLOG_KEY]: cap(list) });
}

/** Log one diagnostic event. Never throws, never blocks the caller. */
export function diag(level: DiagLevel, event: string, data?: Record<string, unknown>): void {
  try {
    const entry: DiagEntry = { t: Date.now(), level, event, ...(data ? { data } : {}) };
    entries().push(entry);
    // Hard cap in memory too, so a very long SW life cannot grow unbounded.
    if (entries().length > DIAGLOG_MAX_ENTRIES * 2) {
      buffer = cap(entries());
    }
    // F15 (v0.4.0): debug entries ride the 500 ms coalesce, but anything
    // info and above — every verdict, action, sweep and error — persists
    // NOW. The audit's Round1#4 residual was exactly this window: entries
    // logged within 500 ms of an SW death vanished with the worker; the
    // important ones were the reason we built the recorder at all.
    if (level === 'debug') {
      scheduleFlush();
    } else {
      void flushDiag();
    }
  } catch (err) {
    console.debug('diag entry dropped', err);
  }
}

function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushDiag();
  }, 500);
}

/** Persist the buffer now (called at tick exit; by the flush timer; and,
 *  since F15, immediately for info+ entries). Serialized through an
 *  in-flight chain: a second caller gets the SAME promise instead of
 *  starting a parallel read-merge-write cycle (which would double-count). */
export async function flushDiag(): Promise<void> {
  if (flushing) return flushing;
  flushing = doFlush().finally(() => {
    flushing = null;
  });
  return flushing;
}

async function doFlush(): Promise<void> {
  try {
    if (buffer === null) return; // nothing logged this SW life yet
    if (buffer.length === 0) return; // already durable
    // Merge: the store may hold entries from previous SW lives.
    const stored = await readStore();
    const merged = cap([...stored, ...buffer]);
    await writeStore(merged);
    // The buffer's entries are now durable — start a fresh in-memory
    // window. (Keeping `merged` here would double-count on the next read,
    // since readers merge store + buffer.)
    buffer = [];
  } catch (err) {
    console.debug('diag flush failed', err);
  }
}

/** The persisted log, oldest first (bounded). */
export async function getDiagEntries(): Promise<DiagEntry[]> {
  try {
    const stored = await readStore();
    if (buffer === null) return stored;
    return cap([...stored, ...buffer]);
  } catch (err) {
    console.debug('diag read failed', err);
    return [];
  }
}

/** Wipe the log (popup "Clear" button). */
export async function clearDiagLog(): Promise<void> {
  try {
    buffer = [];
    await browser.storage.local.remove(DIAGLOG_KEY);
  } catch (err) {
    console.debug('diag clear failed', err);
  }
}

/** ISO timestamp without ms noise. */
function iso(t: number): string {
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Render one entry's data object compactly: `k=v k2=v2`. */
function fmtData(data: Record<string, unknown> | undefined): string {
  if (!data) return '';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    parts.push(`${k}=${typeof v === 'string' ? v : String(v)}`);
  }
  return parts.length ? ` ${parts.join(' ')}` : '';
}

/**
 * The full plain-text report — what "Copy diagnostics" puts on the
 * clipboard. Pure function of its inputs so it is unit-testable.
 */
export function renderDiagReport(
  version: string,
  settings: Settings,
  state: WatchdogState,
  log: DiagEntry[],
): string {
  const lines: string[] = [];
  lines.push(`Unstall v${version} — diagnostics`);
  lines.push(`generated: ${iso(Date.now())}`);
  lines.push(
    `settings: enabled=${settings.enabled} stallAfterSec=${settings.stallAfterSec}` +
      ` maxAttempts=${settings.maxAttempts} autoRestart=${settings.autoRestart}` +
      ` experimentalRestart=${settings.experimentalRestart}`,
  );
  const net = state.net ?? { online: true, offlineSince: 0 };
  lines.push(
    net.online
      ? 'net: online'
      : `net: offline since ${iso(net.offlineSince)} (${Math.round((Date.now() - net.offlineSince) / 1000)}s)`,
  );
  const tracked = Object.values(state.downloads);
  lines.push(`tracked downloads: ${tracked.length}`);
  for (const t of tracked) {
    lines.push(
      `  #${t.id} ${t.host}: attempts=${t.attempts}${t.escalate ? ' (escalated)' : ''}` +
        `${t.givenUp ? ' givenUp' : ''}${t.pausedByUser ? ' pausedByUser' : ''}` +
        `${t.wePaused ? ' wePaused' : ''} lastAction=${t.lastAction ?? '-'}@${t.lastActionAt ?? 0}` +
        ` lastProgressAt=${t.lastProgressAt} nextAttemptAt=${t.nextAttemptAt}`,
    );
  }
  lines.push(
    `stats: recovered=${state.stats.recovered} givenUp=${state.stats.givenUp}` +
      ` actions=${state.stats.actions.resume}/${state.stats.actions.kick}/${state.stats.actions.restart} (resume/kick/restart)`,
  );
  lines.push(`--- log (${log.length} entries, newest last) ---`);
  for (const e of log) {
    lines.push(`${iso(e.t)} ${e.level.padEnd(5)} ${e.event}${fmtData(e.data)}`);
  }
  return lines.join('\n');
}

/** Assemble the DiagReport payload the popup asks for. */
export async function buildDiagReport(
  version: string,
  settings: Settings,
  state: WatchdogState,
): Promise<DiagReport> {
  const log = await getDiagEntries();
  return {
    version,
    generatedAt: Date.now(),
    entries: log,
    report: renderDiagReport(version, settings, state, log),
  };
}
