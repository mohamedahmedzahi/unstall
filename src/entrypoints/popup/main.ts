import { applyTranslations, t } from '../../core/i18n';
import { isHeartbeatStale, isOfflineHold, isOfflineSuspect } from '../../core/heartbeat';
import { aria2Command, curlCommand } from '../../core/cli';
import { diagMarkdown } from '../../core/diaglog';
import { logger } from '../../core/log';
import { reasonKey } from '../../core/reasons';
import type { DiagEntry, DiagReport, StatusReport, StalledItem } from '../../core/types';

const log = logger('popup');

/**
 * Translate an attention-list pill. F7/F9/F12 (v0.3.6): "needs user"
 * items carry their specific reason — the reason IS the label, because
 * "what should I click" is the only useful message for them.
 * F17 (v0.4.0): 'picker-pending' heirs carry their own informational pill.
 */
function badgeLabel(item: StalledItem): string {
  if (item.status === 'needs-user') {
    switch (item.reason) {
      case 'danger':
        return t('badgeDanger');
      case 'scheme':
        return t('badgeScheme');
      case 'policy':
        return t('badgePolicy');
      case 'size':
        return t('badgeSize');
      default:
        return t('badgeNeedsUser');
    }
  }
  switch (item.status) {
    case 'recovering':
      return t('badgeRecovering');
    case 'given-up':
      return t('badgeGaveUp');
    case 'paused-by-you':
      return t('badgePausedByYou');
    case 'picker-pending':
      return t('badgePickerPending');
    case 'stalled':
    default:
      return t('badgeStalled');
  }
}

/**
 * F17 (v0.4.0): the one-line guidance under an attention item — what
 * happened, what Unstall did about it, and what the user can do. Only the
 * states where a human action actually changes the outcome get a hint.
 * v0.4.1 (field finding 4): 'paused-by-you' joins the hinted states — a
 * user pause froze #948 for 10 h in the field with zero in-UI guidance
 * about how to undo it (Unstall itself must stay hands-off, D5).
 */
function hintFor(item: StalledItem): string | undefined {
  if (item.status === 'needs-user') {
    switch (item.reason) {
      case 'danger':
        return t('hintDanger');
      case 'scheme':
        return t('hintScheme');
      case 'policy':
        return t('hintPolicy');
      case 'size':
        return t('hintSize');
      default:
        return undefined;
    }
  }
  if (item.status === 'picker-pending') return t('hintPicker');
  if (item.status === 'paused-by-you') return t('hintPausedByYou');
  // I-1 (v0.6.0): interrupted items carry their reason in the user's
  // language — the one line that answers "why is it dead". Unmapped codes
  // display raw (never a blank, never a guess); the copyable report keeps
  // the raw code for diffing and searching.
  if (item.interruptReason) {
    const key = reasonKey(item.interruptReason);
    return key ? t(key) : item.interruptReason;
  }
  return undefined;
}

let report: StatusReport | null = null;
let diagReport: DiagReport | null = null;

/** I-2 (v0.6.0): which attention items have their timeline expanded —
 *  the rows are rebuilt on every render, so the state lives here. */
const expandedTimelines = new Set<number>();

function el(id: string): HTMLElement | null {
  return document.getElementById(id);
}

/** 45 → "45s"; 125 → "2m 5s" — locale-neutral by design. */
function fmtAge(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s === 0 ? `${m}m` : `${m}m ${s}s`;
}

/**
 * I-8 (v0.7.0): one CLI copy button — copies the command, flashes
 * "Copied!". The user's click is the consent: the URL goes to the
 * clipboard only, never to storage (D16).
 */
function cliButton(
  labelKey: 'actionCopyCurl' | 'actionCopyAria',
  command: string,
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.className = 'source-link';
  btn.textContent = t(labelKey);
  btn.addEventListener('click', () => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(command);
        btn.textContent = t('cliCopied');
        window.setTimeout(() => {
          btn.textContent = t(labelKey);
        }, 1600);
      } catch (err) {
        log.error('CLI copy failed', err);
      }
    })();
  });
  return btn;
}

function render(): void {
  if (!report || (report as any).error) {
    const text = el('status-text');
    if (text) text.textContent = t('bgNotAnswering');
    return;
  }

  const version = el('version');
  if (version) version.textContent = `v${report.version}`;

  // Heartbeat line + dot.
  const dot = el('beat-dot');
  const text = el('status-text');
  const beat = report.heartbeat;
  // v0.4.1 (field finding 1): the offline hold is VISIBLE — amber dot and
  // its own status line. v0.4.0 compared the note against 'offline' while
  // the background writes NOTE_OFFLINE_HOLD ('offline-hold'), so the pair
  // never matched and the popup showed a green "Watching" line while the
  // watchdog was (correctly) holding. isOfflineHold() is the shared,
  // unit-tested predicate now — one source of truth for both sides.
  const holding = isOfflineHold(beat);
  // I-6 (v0.5.0): working despite a stuck-false offline signal — its own
  // amber line, so a VPN/virtual-adapter machine never looks "fine" while
  // the watchdog retries through a lying navigator.onLine.
  const suspect = isOfflineSuspect(beat);
  // F15 (v0.4.0): a silent heartbeat is a warning of its own — five missed
  // ticks means the watchdog is wedged, not busy. Shown in place of the
  // usual "watching" line so it cannot be missed. (Checked BEFORE the
  // offline hold: a wedged watchdog that last said "holding" must still
  // surface as wedged — that is the more urgent problem.)
  const stale = beat !== null && beat.ok && isHeartbeatStale(beat);
  if (dot) {
    dot.classList.remove('ok', 'warn', 'bad', 'idle');
    dot.classList.add(
      !report.enabled
        ? 'idle'
        : !beat
          ? 'warn'
          : holding
            ? 'warn'
            : suspect
              ? 'warn'
              : stale
                ? 'warn'
                : beat.ok
                  ? 'ok'
                  : 'bad',
    );
  }
  if (text) {
    if (!report.enabled) {
      text.textContent = t('statusPaused');
    } else if (!beat) {
      text.textContent = t('statusWaitingFirst');
    } else if (!beat.ok) {
      text.textContent = t('statusTickFailed', String(beat.note ?? '?'));
    } else if (stale) {
      text.textContent = t('statusStale');
    } else if (holding) {
      text.textContent = t('statusOffline');
    } else if (suspect) {
      text.textContent = t('statusOfflineSuspect');
    } else {
      const age = Math.max(0, Math.round((Date.now() - beat.at) / 1000));
      text.textContent = t('statusWatching', fmtAge(age));
    }
  }

  // Needs-attention list.
  const section = el('attention');
  const list = el('attention-list');
  if (section && list) {
    list.replaceChildren();
    if (report.stalled.length === 0) {
      section.hidden = true;
    } else {
      section.hidden = false;
      for (const item of report.stalled) {
        const li = document.createElement('li');
        const row = document.createElement('span');
        row.className = 'row';
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = item.name;
        name.title = `${item.name} — ${item.host}`;
        const badge = document.createElement('span');
        badge.className = `badge ${item.status}`;
        badge.textContent = badgeLabel(item);
        row.replaceChildren(name, badge);
        // F18 (v0.4.0): private-window downloads carry their own small pill
        // — they only recover while that window (and the extension's
        // permission for it) exist.
        if (item.incognito) {
          const incognito = document.createElement('span');
          incognito.className = 'badge incognito';
          incognito.textContent = t('badgeIncognito');
          row.append(incognito);
        }
        // I-2 (v0.6.0): the per-download timeline toggle — expands the
        // existing diag ring filtered to this download's id (no new
        // logging, no new storage).
        const chevron = document.createElement('button');
        chevron.className = `timeline-toggle${expandedTimelines.has(item.id) ? ' open' : ''}`;
        chevron.textContent = '▸';
        chevron.setAttribute('aria-label', t('timelineToggle'));
        chevron.addEventListener('click', () => {
          if (expandedTimelines.has(item.id)) expandedTimelines.delete(item.id);
          else {
            expandedTimelines.add(item.id);
            if (!diagReport) void loadDiag(); // lazy — the timeline reads it
          }
          render();
        });
        row.append(chevron);
        li.append(row);
        // F17 (v0.4.0): the one-line guidance for states where a human
        // action changes the outcome (what happened / what Unstall did /
        // what you can do).
        const hint = hintFor(item);
        if (hint) {
          const hintEl = document.createElement('span');
          hintEl.className = 'hint-line';
          hintEl.textContent = hint;
          li.append(hintEl);
        }
        // I-7 (v0.6.0): a 403 whose source page is known gets the
        // one-click out — open the page that started the download
        // (tabs.create needs no permission).
        if (item.referrer) {
          const open = document.createElement('button');
          open.className = 'source-link';
          open.textContent = t('actionOpenSource');
          open.addEventListener('click', () => {
            void browser.tabs.create({ url: item.referrer });
          });
          li.append(open);
        }
        // I-11 (v0.7.0): the size-capped download's manual out — the
        // user's explicit click overrides the cap once, through the same
        // rails a ladder restart uses (the background owns the action).
        if (item.status === 'needs-user' && item.reason === 'size') {
          const restart = document.createElement('button');
          restart.className = 'source-link';
          restart.textContent = t('actionRestartFromZero');
          restart.addEventListener('click', () => {
            void (async () => {
              try {
                await browser.runtime.sendMessage({ type: 'unstall:force-restart', id: item.id });
                await refresh();
              } catch (err) {
                log.error('force restart failed', err);
              }
            })();
          });
          li.append(restart);
        }
        // I-8 (v0.7.0): the CLI escape hatch — copy a resumable curl /
        // aria2c line for the downloads the ladder can't (or shouldn't)
        // fix. Offered on stalled, given-up and needs-user items only: a
        // recovering or user-paused download is not a dead end.
        if (
          item.url &&
          (item.status === 'stalled' || item.status === 'given-up' || item.status === 'needs-user')
        ) {
          const actions = document.createElement('span');
          actions.className = 'cli-actions';
          actions.append(
            cliButton('actionCopyCurl', curlCommand(item.url, item.name)),
            cliButton('actionCopyAria', aria2Command(item.url)),
          );
          li.append(actions);
          const caveat = document.createElement('span');
          caveat.className = 'hint-line';
          caveat.textContent = t('cliCaveat');
          li.append(caveat);
        }
        // I-14 (v0.8.0): the per-host opt-out — stop managing downloads
        // from this host entirely. The rule applies from the next tick;
        // the options page (Host rules) manages the list afterwards.
        if (
          item.status === 'stalled' ||
          item.status === 'given-up' ||
          item.status === 'needs-user'
        ) {
          const block = document.createElement('button');
          block.className = 'source-link host-block';
          block.textContent = t('actionBlockHost');
          block.addEventListener('click', () => {
            void (async () => {
              try {
                await browser.runtime.sendMessage({
                  type: 'unstall:block-host',
                  host: item.host,
                });
                await refresh();
              } catch (err) {
                log.error('block host failed', err);
              }
            })();
          });
          li.append(block);
        }
        // I-2 (v0.6.0): the expanded per-download history, newest first.
        if (expandedTimelines.has(item.id)) {
          const timeline = document.createElement('ul');
          timeline.className = 'timeline';
          const events = (diagReport?.entries ?? [])
            .filter((e) => {
              const data = e.data as Record<string, unknown> | undefined;
              return data !== undefined && data.id === item.id;
            })
            .slice(-12)
            .reverse();
          if (events.length === 0) {
            const empty = document.createElement('li');
            empty.className = 'timeline-empty';
            empty.textContent = t('timelineEmpty');
            timeline.append(empty);
          } else {
            for (const e of events) {
              const entry = document.createElement('li');
              entry.textContent = fmtDiagEntry(e);
              entry.title = fmtDiagEntry(e);
              timeline.append(entry);
            }
          }
          li.append(timeline);
        }
        list.append(li);
      }
    }
  }

  // F18 (v0.4.0): the profile context — whether private-window downloads
  // are covered at all. Only shown when the browser answered the question.
  const profile = el('profile');
  if (profile) {
    const allowed = report.profile?.incognitoAllowed;
    if (allowed === undefined) {
      profile.hidden = true;
    } else {
      profile.hidden = false;
      profile.textContent = allowed ? t('profileIncognitoAllowed') : t('profileIncognitoOff');
      profile.classList.toggle('off', !allowed);
    }
  }

  // Stats.
  const watching = el('stat-watching');
  if (watching) watching.textContent = String(report.watching);
  const recovered = el('stat-recovered');
  if (recovered) recovered.textContent = String(report.stats.recovered);
  const givenUp = el('stat-givenup');
  if (givenUp) givenUp.textContent = String(report.stats.givenUp);
  const actions = el('stat-actions');
  if (actions) {
    const a = report.stats.actions;
    actions.textContent = String(a.resume + a.kick + a.restart);
  }

  const toggle = el('toggle');
  if (toggle) {
    toggle.textContent = report.enabled ? t('pauseWatchdog') : t('resumeWatchdog');
    toggle.classList.toggle('off', !report.enabled);
  }
}

async function refresh(): Promise<void> {
  try {
    report = (await browser.runtime.sendMessage({ type: 'unstall:status' })) as StatusReport;
    render();
  } catch (err) {
    log.error('status request failed', err);
    report = null;
    render();
  }
}

// --- diagnostics (D47) ------------------------------------------------------

/** Compact `HH:MM:SS level event k=v…` line for one entry. */
function fmtDiagEntry(e: DiagEntry): string {
  const time = new Date(e.t).toISOString().slice(11, 19);
  const data = e.data
    ? ' ' +
      Object.entries(e.data)
        .filter(([k]) => k !== 'host' || e.event.startsWith('dl.'))
        .map(([k, v]) => {
          // I-1 (v0.6.0): interrupt reasons render in the user's language
          // in the LIVE views (attention hints + timelines + this list);
          // the copyable report and the file exports keep the raw,
          // diffable code.
          if (k === 'reason' && typeof v === 'string') {
            const key = reasonKey(v);
            return `${k}=${key ? t(key) : v}`;
          }
          return `${k}=${typeof v === 'string' ? v : String(v)}`;
        })
        .join(' ')
    : '';
  return `${time} ${e.level} ${e.event}${data}`;
}

function renderDiag(): void {
  const list = el('diag-list');
  if (!list) return;
  list.replaceChildren();
  const entries = diagReport?.entries ?? [];
  if (entries.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = t('diagEmpty');
    list.append(li);
    return;
  }
  for (const e of entries.slice(-10).reverse()) {
    const li = document.createElement('li');
    li.textContent = fmtDiagEntry(e);
    li.title = fmtDiagEntry(e);
    // I-7 (v0.6.0): the instant-cancel entry carries its own hint line —
    // an explanation of the usual cause, never an accusation.
    if (e.event === 'dl.instant-cancel') {
      const hint = document.createElement('span');
      hint.className = 'diag-hint';
      hint.textContent = t('hintInstantCancel');
      li.append(hint);
    }
    list.append(li);
  }
}

async function loadDiag(): Promise<void> {
  try {
    diagReport = (await browser.runtime.sendMessage({ type: 'unstall:diaglog' })) as DiagReport;
    renderDiag();
  } catch (err) {
    log.error('diaglog request failed', err);
  }
}

document.getElementById('diag')?.addEventListener('toggle', (e) => {
  if ((e.target as HTMLDetailsElement).open) void loadDiag();
});

document.getElementById('diag-copy')?.addEventListener('click', () => {
  void (async () => {
    const button = document.getElementById('diag-copy');
    try {
      // Fetch fresh so the clipboard holds everything up to this second.
      diagReport = (await browser.runtime.sendMessage({ type: 'unstall:diaglog' })) as DiagReport;
      renderDiag();
      const text =
        diagReport && 'report' in diagReport && typeof diagReport.report === 'string'
          ? diagReport.report
          : '';
      if (text) await navigator.clipboard.writeText(text);
      if (button) {
        button.textContent = t('diagCopied');
        window.setTimeout(() => {
          button.textContent = t('diagCopy');
        }, 1600);
      }
    } catch (err) {
      log.error('copy diagnostics failed', err);
    }
  })();
});

document.getElementById('diag-clear')?.addEventListener('click', () => {
  void (async () => {
    try {
      await browser.runtime.sendMessage({ type: 'unstall:diaglog-clear' });
      diagReport = null;
      renderDiag();
    } catch (err) {
      log.error('clear diagnostics failed', err);
    }
  })();
});

// --- I-3 (v0.6.0): save the report as a file --------------------------------

/**
 * "Save .json" / "Save .md": fetch a fresh report (so the file holds
 * everything up to this second), turn it into a Blob URL and hand it to
 * downloads.download() — the browser saves it like any other download.
 * The watchdog recognizes its own file (byExtensionId on Chrome, the
 * reserved filename prefix everywhere) and never watches it.
 */
function exportDiag(buttonId: string, format: 'json' | 'md'): void {
  void (async () => {
    const button = document.getElementById(buttonId);
    try {
      diagReport = (await browser.runtime.sendMessage({ type: 'unstall:diaglog' })) as DiagReport;
      renderDiag();
      const date = new Date().toISOString().slice(0, 10);
      const text =
        format === 'json' ? JSON.stringify(diagReport, null, 2) : diagMarkdown(diagReport);
      const blob = new Blob([text], {
        type: format === 'json' ? 'application/json' : 'text/markdown',
      });
      const url = URL.createObjectURL(blob);
      try {
        await browser.downloads.download({
          url,
          filename: `unstall-diagnostics-${date}.${format}`,
        });
      } finally {
        // The download call captures the URL synchronously; revoke late so
        // a slow save cannot fail. If the popup dies first, the URL dies
        // with its document — nothing leaks.
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
      if (button) {
        button.textContent = t('diagSaved');
        window.setTimeout(() => {
          button.textContent = t(format === 'json' ? 'diagSaveJson' : 'diagSaveMd');
        }, 1600);
      }
    } catch (err) {
      log.error(`save diagnostics (${format}) failed`, err);
    }
  })();
}

document.getElementById('diag-save-json')?.addEventListener('click', () =>
  exportDiag('diag-save-json', 'json'),
);
document.getElementById('diag-save-md')?.addEventListener('click', () =>
  exportDiag('diag-save-md', 'md'),
);

// --- F16 (v0.4.0): the resume probe — A8 field test kit ------------------

/**
 * One-shot diagnostic: ask the background to attempt a real resume() on a
 * real interrupted download and show the VERBATIM result. The error string
 * is the payload — it verifies, in the field, the exact scope of
 * Chromium's resume restrictions, so escalation tuning stays fact-based.
 */
document.getElementById('diag-probe')?.addEventListener('click', () => {
  void (async () => {
    const resultEl = document.getElementById('diag-probe-result');
    try {
      const result = (await browser.runtime.sendMessage({
        type: 'unstall:probe-resume',
      })) as { ok?: boolean; id?: number; error?: string };
      if (!resultEl) return;
      if (result.error === 'no-interrupted-download') {
        resultEl.textContent = t('diagProbeNoTarget');
      } else if (result.ok) {
        resultEl.textContent = `${t('diagProbeOk')} (#${result.id})`;
      } else {
        // The verbatim API error IS the diagnostic — shown as-is (it also
        // lands in the diag log and the copyable report).
        resultEl.textContent = `#${result.id}: ${result.error ?? '?'}`;
      }
    } catch (err) {
      if (resultEl) resultEl.textContent = String(err);
      log.error('probe failed', err);
    }
  })();
});

document.title = t('popupTitle');
applyTranslations();
void refresh();
window.setInterval(() => void refresh(), 5000);

const toggle = el('toggle');
toggle?.addEventListener('click', () => {
  void (async () => {
    try {
      report = (await browser.runtime.sendMessage({
        type: 'unstall:toggle-enabled',
      })) as StatusReport;
      render();
    } catch (err) {
      log.error('toggle failed', err);
    }
  })();
});

el('open-options')?.addEventListener('click', () => {
  void browser.runtime.openOptionsPage();
});
