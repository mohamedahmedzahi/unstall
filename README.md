# Unstall

> **Downloads that stall restart themselves.**

Unstall is a watchdog for your browser's download queue. It samples active
downloads, notices when one stops making progress, and walks a gentle ladder
of fixes — `resume()`, then a pause/resume "kick", and only as a last resort
a clean restart — so the 2 GB file you left running overnight is finished in
the morning instead of dead since 3 a.m.

[![CI](https://github.com/mohamedahmedzahi/unstall/actions/workflows/ci.yml/badge.svg)](https://github.com/mohamedahmedzahi/unstall/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-14b8a6.svg)](LICENSE)

## The problem

Browsers pause or interrupt big downloads silently. You leave a 2 GB file
downloading, come back eight hours later, and discover it died six hours ago
— and the only fix is a button you weren't there to press. Existing download
managers solve this by taking over your downloads entirely. Unstall stays
inside the browser and only intervenes when a download has visibly stopped.

## Safety rails

- **Never touches a download you paused yourself** — only stalled ones.
- **Bounded retries**: 8 attempts per no-progress window, resetting whenever
  the download makes progress again.
- **Per-domain circuit breaker**: a host that keeps failing stops being
  auto-retried for the session; you get a manual action instead.
- **Zero host permissions**: only `downloads`, `storage` and `alarms`. No
  network requests of our own, no accounts, no telemetry.

## Status — Phase 0 (scaffold)

The watchdog architecture is designed (see [docs/design.md](docs/design.md)
and [WORKLOG.md](WORKLOG.md)); the code currently ships the scaffold and the
heartbeat. Detection and the resume ladder land in Phase 1.

| Phase | Scope | Status |
| --- | --- | --- |
| 0 | Repo, WXT + TypeScript scaffold, CI, docs | **done** |
| 1 | Watchdog MVP: sampler, stall detector, resume ladder, test rig | next |
| 2 | Hardening, options page, Firefox AMO submission | |
| 3 | Firefox parity (restart-first ladder) | |
| 4 | Observability: popup history, badge counts | |
| 5 | 1.0 polish, Chrome Web Store (needs a one-time $5 dev fee) | |

## Install a development build

No store needed yet:

1. Get a build — either
   - clone and run `npm install && npm run zip`, or
   - download the `unstall-*` artifact from the latest
     [CI run](https://github.com/mohamedahamedzahi/unstall/actions) and unzip
     it.
2. **Chrome / Edge**: open `chrome://extensions`, enable *Developer mode*,
   click *Load unpacked*, select the `chrome-mv3` folder (`.output/chrome-mv3`
   locally, or inside the artifact zip).
3. **Firefox**: open `about:debugging#/runtime/this-firefox`, click
   *Load Temporary Add-on*, pick the `manifest.json` in the `firefox-mv2`
   folder.

## Develop

```bash
npm install        # also generates .wxt/ types (wxt prepare)
npm run dev        # Chromium with hot reload
npm run dev:firefox
npm run compile    # tsc --noEmit
npm run zip        # production zips in .output/
```

Requires Node 20.19+. Contributions welcome — see
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT — see [LICENSE](LICENSE).
