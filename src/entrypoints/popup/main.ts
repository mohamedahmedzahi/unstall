import type { StatusReport, StalledItem } from '../../core/types';
import { logger } from '../../core/log';

const log = logger('popup');

const BADGE_LABELS: Record<StalledItem['status'], string> = {
  stalled: 'stalled',
  recovering: 'recovering',
  'given-up': 'gave up',
  'paused-by-you': 'paused by you',
};

let report: StatusReport | null = null;

function el(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function render(): void {
  if (!report || (report as any).error) {
    const text = el('status-text');
    if (text) text.textContent = 'Background not answering — reopen this popup.';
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
    dot.classList.add(
      !report.enabled ? 'idle' : !beat ? 'warn' : beat.ok ? 'ok' : 'bad',
    );
  }
  if (text) {
    if (!report.enabled) {
      text.textContent = 'Watchdog paused — stalled downloads are left alone.';
    } else if (!beat) {
      text.textContent = 'Waiting for the first heartbeat…';
    } else if (!beat.ok) {
      text.textContent = `Last tick failed${beat.note ? ` (${beat.note})` : ''}.`;
    } else if (beat.note === 'offline') {
      text.textContent = 'Offline — holding, not counting attempts.';
    } else {
      const age = Math.max(0, Math.round((Date.now() - beat.at) / 1000));
      text.textContent = `Watching — heartbeat ${age}s ago.`;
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
        badge.textContent = BADGE_LABELS[item.status] ?? item.status;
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
    toggle.textContent = report.enabled ? 'Pause watchdog' : 'Resume watchdog';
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
