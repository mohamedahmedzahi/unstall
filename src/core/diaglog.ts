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
/** v0.4.1 (field finding 2): entries swapped OUT of the buffer by an
 *  in-flight write — still our newest data, just not durable yet. Kept
 *  separate so getDiagEntries() can show them during a slow write (the
 *  "Copy diagnostics" button must never miss the newest lines) and so a
 *  failed write can restore them without losing anything. */
let inFlight: DiagEntry[] | null = null;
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
 *  starting a parallel read-merge-write cycle (which would double-count).
 *
 *  v0.4.1 (field finding 2): the promise also covers the DRAIN — entries
 *  pushed while a write is in flight get their own write before the
 *  returned promise settles. v0.4.0's doFlush snapshotted the buffer at
 *  merge time but cleared it only AFTER the awaited writeStore, so
 *  entries pushed during a slow write (a just-woken machine's storage
 *  took seconds in the 2026-12-18 field log) were wiped by `buffer = []`
 *  without ever being persisted — sweep.begin and net.settle vanished
 *  that way. A failed write stops the loop instead of spinning: the
 *  restored entries wait for the next trigger. */
export async function flushDiag(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    try {
      let result = await doFlush();
      // Drain: each 'ok' iteration persisted at least one entry, so the
      // loop is finite. 'failed' breaks it — retrying immediately against
      // a failing store would spin the worker.
      while (result === 'ok' && buffer !== null && buffer.length > 0) {
        result = await doFlush();
      }
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

/** One read-merge-write cycle. The buffer swap happens SYNCHRONOUSLY,
 *  before the first await — that is the whole fix. */
async function doFlush(): Promise<'empty' | 'ok' | 'failed'> {
  if (buffer === null) return 'empty'; // nothing logged this SW life yet
  if (buffer.length === 0) return 'empty'; // already durable
  const pending = buffer;
  buffer = [];
  inFlight = pending;
  try {
    // Merge: the store may hold entries from previous SW lives.
    const stored = await readStore();
    await writeStore(cap([...stored, ...pending]));
    inFlight = null;
    // The pending entries are durable now. (Keeping them here would
    // double-count on the next read, since readers merge store + live.)
    return 'ok';
  } catch (err) {
    // Write failed: restore the pending entries at the FRONT of the
    // buffer (they are older than anything pushed after the swap) — the
    // next trigger retries them. Nothing is lost, nothing duplicated.
    buffer = pending.concat(buffer ?? []);
    inFlight = null;
    console.debug('diag flush failed', err);
    return 'failed';
  }
}

/** The persisted log, oldest first (bounded). Includes entries that are
 *  mid-write right now (v0.4.1, field finding 2) — a report captured during
 *  a slow write must still show the newest events. */
export async function getDiagEntries(): Promise<DiagEntry[]> {
  try {
    const stored = await readStore();
    const live = [...(inFlight ?? []), ...(buffer ?? [])];
    if (live.length === 0) return stored;
    return cap([...stored, ...live]);
  } catch (err) {
    console.debug('diag read failed', err);
    return [];
  }
}

/** Wipe the log (popup "Clear" button). */
export async function clearDiagLog(): Promise<void> {
  try {
    // A write in flight must land before the wipe, or its entries would
    // resurrect the log after the remove (v0.4.1, field finding 2).
    if (flushing) await flushing;
    buffer = [];
    inFlight = null;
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

/**
 * I-3 (v0.6.0): the Markdown flavor of the report — what "Save .md"
 * writes. Same content discipline as the text report (hosts only, never
 * URLs or filenames, D16) and same raw interrupt codes (deterministic,
 * diffable, search-friendly) — the translated reasons live in the popup
 * only. Pure function of its input so it is unit-testable.
 */
export function diagMarkdown(report: DiagReport): string {
  const lines: string[] = [];
  lines.push('# Unstall diagnostics');
  lines.push('');
  lines.push(`- version: v${report.version}`);
  lines.push(`- generated: ${iso(report.generatedAt)}`);
  lines.push(`- entries: ${report.entries.length}`);
  lines.push('');
  lines.push('## Events');
  lines.push('');
  if (report.entries.length === 0) {
    lines.push('_Nothing logged yet._');
  } else {
    for (const e of report.entries) {
      lines.push(`- \`${iso(e.t)}\` **${e.level}** \`${e.event}\`${fmtData(e.data)}`);
    }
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
