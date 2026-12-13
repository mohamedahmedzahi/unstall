/**
 * Unstall background entry.
 *
 * MV3 realities that shape this file (see docs/design.md §2):
 *  - the service worker is killed after ~30 s idle, so nothing volatile
 *    survives and listeners must be registered synchronously;
 *  - `downloads.onChanged` does NOT fire on byte progress, so stall
 *    detection must be sampled on a heartbeat;
 *  - `alarms` is the only reliable periodic driver (Firefox floor: 1 min).
 *
 * Phase 0 arms the heartbeat only. Phase 1 hangs the stall detector on it.
 */

import {
  DEFAULT_SETTINGS,
  POLL_INTERVAL_MIN,
  saveSettings,
  TICK_ALARM_NAME,
} from '../core/config';
import { logger } from '../core/log';

export default defineBackground(() => {
  const log = logger('background');
  const version = browser.runtime.getManifest().version;

  browser.runtime.onInstalled.addListener(async (details) => {
    if (details.reason === 'install') {
      await saveSettings(DEFAULT_SETTINGS);
      log.info(`v${version} installed — default settings seeded`);
    } else if (details.reason === 'update') {
      log.info(`updated to v${version}`);
    }
  });

  async function armHeartbeat(): Promise<void> {
    // Re-creating an alarm resets its timer, so only create when missing.
    const existing = await browser.alarms.get(TICK_ALARM_NAME);
    if (existing) return;
    await browser.alarms.create(TICK_ALARM_NAME, {
      delayInMinutes: POLL_INTERVAL_MIN,
      periodInMinutes: POLL_INTERVAL_MIN,
    });
    log.info(`heartbeat armed: every ${POLL_INTERVAL_MIN} min`);
  }

  void armHeartbeat();

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== TICK_ALARM_NAME) return;
    void tick();
  });

  /** One heartbeat of the download watchdog. */
  async function tick(): Promise<void> {
    // PHASE 1 TODO:
    //  1. browser.downloads.search({ state: 'in_progress' })
    //  2. diff bytesReceived against the previous sample (storage.local)
    //  3. no progress for stallAfterSec => run the resume ladder
    //     (resume -> kick -> restart), respecting the circuit breaker
    //  4. persist the fresh samples
    log.debug('tick');
  }

  log.info(`background v${version} started`);
});
