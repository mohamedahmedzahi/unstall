import { defineConfig } from 'wxt';

// Toolbar/action icon (v0.3.2). WXT auto-discovers public/icon/*.png into
// manifest.icons; these entries mirror the same files onto the action so the
// toolbar button carries the brand mark too (16/32 simplified arrow).
const ACTION_ICONS = {
  16: 'icon/16.png',
  32: 'icon/32.png',
  48: 'icon/48.png',
  64: 'icon/64.png',
  96: 'icon/96.png',
  128: 'icon/128.png',
};

// See docs/design.md for the architecture behind this manifest.
export default defineConfig({
  srcDir: 'src',
  manifest: ({ browser, manifestVersion }) => ({
    // Localized (D25): name/description resolve from public/_locales.
    name: '__MSG_extName__',
    description: '__MSG_extDesc__',
    default_locale: 'en',
    // Firefox identity + data-consent declaration (D30). AMO requires
    // `data_collection_permissions` for all new add-ons since 2025-11-03;
    // Unstall collects nothing, declared with the literal "none". Firefox
    // reads the key from 140 on, hence the matching strict_min_version.
    // Scoped to the Firefox target so the Chromium manifest stays clean.
    ...(browser === 'firefox' && {
      browser_specific_settings: {
        gecko: {
          id: '{71c687ad-3a08-4c20-a3cc-697519d4566a}',
          strict_min_version: '140.0',
          data_collection_permissions: {
            required: ['none' as const],
          },
        },
      },
    }),
    // Custom brand icon (v0.3.2) — replaces the generic AMO puzzle piece.
    ...(manifestVersion === 2
      ? { browser_action: { default_icon: ACTION_ICONS } }
      : { action: { default_icon: ACTION_ICONS } }),
    permissions: ['downloads', 'storage', 'alarms'],
    // Deliberately NO host_permissions: Unstall never issues its own network
    // requests — it only asks the browser's download manager to act.
    // I-15 (v0.8.0): keyboard shortcuts. The commands key is declarative
    // (no permission); users can remap both in the browser's own
    // extension-shortcuts settings. The popup-open command is
    // _execute_action on MV3 (Chromium) / _execute_browser_action on MV2
    // (Firefox) — the handler for 'toggle-watchdog' lives in background.ts.
    commands: {
      ...(manifestVersion === 3
        ? {
            _execute_action: {
              suggested_key: { default: 'Ctrl+Shift+U' },
              description: 'Open the Unstall popup',
            },
          }
        : {
            _execute_browser_action: {
              suggested_key: { default: 'Ctrl+Shift+U' },
              description: 'Open the Unstall popup',
            },
          }),
      'toggle-watchdog': {
        suggested_key: { default: 'Alt+Shift+U' },
        description: 'Pause or resume the Unstall download watchdog',
      },
    },
  }),
});
