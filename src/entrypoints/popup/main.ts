import { applyTranslations, t } from '../../core/i18n';
import { logger } from '../../core/log';
import type { StatusReport, StalledItem } from '../../core/types';

const log = logger('popup');

/** Translate an attention-list pill. */
function badgeLabel(status: StalledItem['status']): string {
  switch (status) {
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
        badge.textContent = badgeLabel(item.status);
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
