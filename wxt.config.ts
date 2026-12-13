import { defineConfig } from 'wxt';

// See docs/design.md for the architecture behind this manifest.
export default defineConfig({
  srcDir: 'src',
  manifest: {
    name: 'Unstall',
    description:
      'Detects stalled downloads and puts them back in motion automatically — locally, with no host permissions.',
    permissions: ['downloads', 'storage', 'alarms'],
    // Deliberately NO host_permissions: Unstall never issues its own network
    // requests — it only asks the browser's download manager to act.
  },
});
