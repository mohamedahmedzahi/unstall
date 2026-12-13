import { POLL_INTERVAL_MIN, TICK_ALARM_NAME } from '../../core/config';
import { logger } from '../../core/log';

const log = logger('popup');

const manifest = browser.runtime.getManifest();

const versionEl = document.getElementById('version');
if (versionEl) versionEl.textContent = `v${manifest.version}`;

const statusEl = document.getElementById('status');
try {
  const alarm = await browser.alarms.get(TICK_ALARM_NAME);
  if (statusEl) {
    statusEl.textContent = alarm
      ? `Watchdog heartbeat armed — sampling every ${POLL_INTERVAL_MIN} min. Stall detection lands in Phase 1.`
      : 'Heartbeat not armed yet — give the background a minute, then reopen this popup.';
  }
} catch (err) {
  log.error('failed to read alarm state', err);
  if (statusEl) statusEl.textContent = 'Could not read the watchdog state.';
}
