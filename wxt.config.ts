import { defineConfig } from 'wxt';

// See docs/design.md for the architecture behind this manifest.
export default defineConfig({
  srcDir: 'src',
  manifest: {
    // Localized (D25): name/description resolve from public/_locales.
    name: '__MSG_extName__',
    description: '__MSG_extDesc__',
    default_locale: 'en',
    permissions: ['downloads', 'storage', 'alarms'],
    // Deliberately NO host_permissions: Unstall never issues its own network
    // requests — it only asks the browser's download manager to act.
  },
});
