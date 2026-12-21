import { DEFAULT_SETTINGS, getSettings, saveSettings } from '../../core/config';
import { applyTranslations, t } from '../../core/i18n';
import { logger } from '../../core/log';
import type { Settings } from '../../core/types';

const log = logger('options');

/** Mirrored by the guardrails in src/core/config.ts (D27). */
const STALL_MIN = 15;
const STALL_MAX = 900;
const ATTEMPTS_MIN = 1;
const ATTEMPTS_MAX = 20;
/** I-11 (v0.7.0): the restart size cap bounds (MB; 0 = disabled). */
const CAP_MIN = 0;
const CAP_MAX = 100_000;
/** I-10 (v0.7.0): the trickle floor bounds (KB/s; 0 = off). */
const TRICKLE_MIN = 0;
const TRICKLE_MAX = 1024;

let settings: Settings | null = null;
let savedTimer: number | undefined;

function el<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(Math.max(Math.round(n), min), max) : fallback;
}

function flashSaved(): void {
  const saved = el('saved');
  if (!saved) return;
  saved.classList.add('show');
  window.clearTimeout(savedTimer);
  savedTimer = window.setTimeout(() => saved.classList.remove('show'), 1400);
}

function render(): void {
  if (!settings) return;
  const enabled = el<HTMLInputElement>('opt-enabled');
  if (enabled) enabled.checked = settings.enabled;
  const stall = el<HTMLInputElement>('opt-stall');
  if (stall) stall.value = String(settings.stallAfterSec);
  const attempts = el<HTMLInputElement>('opt-attempts');
  if (attempts) attempts.value = String(settings.maxAttempts);
  const restart = el<HTMLInputElement>('opt-restart');
  if (restart) restart.checked = settings.experimentalRestart;
  const autoRestart = el<HTMLInputElement>('opt-autorestart');
  if (autoRestart) autoRestart.checked = settings.autoRestart;
  const cap = el<HTMLInputElement>('opt-cap');
  if (cap) cap.value = String(settings.restartCapMb ?? DEFAULT_SETTINGS.restartCapMb);
  const trickle = el<HTMLInputElement>('opt-trickle');
  if (trickle) trickle.value = String(settings.trickleFloorKbps ?? 0);
}

async function persist(patch: Partial<Settings>): Promise<void> {
  if (!settings) return;
  Object.assign(settings, patch);
  await saveSettings(settings);
  flashSaved();
}

function wire(): void {
  el<HTMLInputElement>('opt-enabled')?.addEventListener('change', (e) => {
    void persist({ enabled: (e.target as HTMLInputElement).checked });
  });

  el<HTMLInputElement>('opt-restart')?.addEventListener('change', (e) => {
    void persist({ experimentalRestart: (e.target as HTMLInputElement).checked });
  });

  el<HTMLInputElement>('opt-autorestart')?.addEventListener('change', (e) => {
    void persist({ autoRestart: (e.target as HTMLInputElement).checked });
  });

  const stall = el<HTMLInputElement>('opt-stall');
  stall?.addEventListener('change', () => {
    void (async () => {
      await persist({
        stallAfterSec: clampInt(
          stall.value,
          STALL_MIN,
          STALL_MAX,
          DEFAULT_SETTINGS.stallAfterSec,
        ),
      });
      render(); // reflect the clamped value back into the field
    })();
  });

  const attempts = el<HTMLInputElement>('opt-attempts');
  attempts?.addEventListener('change', () => {
    void (async () => {
      await persist({
        maxAttempts: clampInt(
          attempts.value,
          ATTEMPTS_MIN,
          ATTEMPTS_MAX,
          DEFAULT_SETTINGS.maxAttempts,
        ),
      });
      render();
    })();
  });

  const cap = el<HTMLInputElement>('opt-cap');
  cap?.addEventListener('change', () => {
    void (async () => {
      await persist({
        restartCapMb: clampInt(cap.value, CAP_MIN, CAP_MAX, DEFAULT_SETTINGS.restartCapMb as number),
      });
      render();
    })();
  });

  const trickle = el<HTMLInputElement>('opt-trickle');
  trickle?.addEventListener('change', () => {
    void (async () => {
      await persist({ trickleFloorKbps: clampInt(trickle.value, TRICKLE_MIN, TRICKLE_MAX, 0) });
      render();
    })();
  });

  el('reset')?.addEventListener('click', () => {
    void (async () => {
      settings = { ...DEFAULT_SETTINGS };
      await saveSettings(settings);
      render();
      flashSaved();
    })();
  });
}

document.title = t('optionsTitle');
applyTranslations();
wire();

void (async () => {
  try {
    settings = await getSettings();
    render();
  } catch (err) {
    log.error('failed to load settings', err);
  }
})();
