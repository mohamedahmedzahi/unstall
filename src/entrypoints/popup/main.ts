import { applyTranslations, t } from '../../core/i18n';
import { logger } from '../../core/log';
import type { DiagEntry, DiagReport, StatusReport, StalledItem } from '../../core/types';

const log = logger('popup');

/**
 * Translate an attention-list pill. F7/F9/F12 (v0.3.6): "needs user"
 * items carry their specific reason — the reason IS the label, because
 * "what should I click" is the only useful message for them.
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
    case 'stalled':
    default:
      return t('badgeStalled');
  }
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
  if (dot) {
    dot.classList.remove('ok', 'warn', 'bad', 'idle');
    dot.classList.add(!report.enabled ? 'idle' : !beat ? 'warn' : beat.ok ? 'ok' : 'bad');
  }
  if (text) {
    if (!report.enabled) {
      text.textContent = t('statusPaused');
    } else if (!beat) {
      text.textContent = t('statusWaitingFirst');
    } else if (!beat.ok) {
      text.textContent = t('statusTickFailed', String(beat.note ?? '?'));
    } else if (beat.note === 'offline') {
      text.textContent = t('statusOffline');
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
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = item.name;
        name.title = `${item.name} — ${item.host}`;
        const badge = document.createElement('span');
        badge.className = `badge ${item.status}`;
        badge.textContent = badgeLabel(item);
        li.replaceChildren(name, badge);
        list.append(li);
      }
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
