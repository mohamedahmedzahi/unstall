import { applyTranslations, t } from '../../core/i18n';
import { isHeartbeatStale, isOfflineHold, isOfflineSuspect } from '../../core/heartbeat';
import { logger } from '../../core/log';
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
      default:
        return undefined;
    }
  }
  if (item.status === 'picker-pending') return t('hintPicker');
  if (item.status === 'paused-by-you') return t('hintPausedByYou');
  return undefined;
}

let report: StatusReport | null = null;
let diagReport: DiagReport | null = null;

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
        .map(([k, v]) => `${k}=${typeof v === 'string' ? v : String(v)}`)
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
