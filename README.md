# Unstall

> **Downloads that stall restart themselves.**

Unstall is a watchdog for your browser's download queue. It samples active
downloads, notices when one stops making progress, and walks a gentle ladder
of fixes — `resume()`, then a pause/resume "kick", and only as a last resort
a clean restart — so the 2 GB file you left running overnight is finished in
the morning instead of dead since 3 a.m.

[![CI](https://github.com/mohamedahmedzahi/unstall/actions/workflows/ci.yml/badge.svg)](https://github.com/mohamedahmedzahi/unstall/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-14b8a6.svg)](LICENSE)

![Unstall popup](docs/screenshots/popup-en.png)

## The problem

Browsers pause or interrupt big downloads silently. You leave a 2 GB file
downloading, come back eight hours later, and discover it died six hours ago
— and the only fix is a button you weren't there to press. Existing download
managers solve this by taking over your downloads entirely. Unstall stays
inside the browser and only intervenes when a download has visibly stopped.

## How it works

Every minute the watchdog samples the download queue and compares
`bytesReceived` against the last sample. No progress for 90 seconds (any
cause: a dead connection, a wedged server, a network flake) means *stalled*,
and the ladder climbs:

1. **resume** — for downloads that ended up paused.
2. **kick** — `pause()` + `resume()`, the fix for in-progress-but-dead
   downloads (the common case). Honors the server's `Range` support, so the
   download continues from the same byte, not from zero.
3. **restart** — cancel + re-download. Used when the browser itself says
   the download cannot be resumed (a failed network download whose server
   didn't allow `Range` requests — exactly what Chrome's own *Retry* button
   does). Partial bytes are lost, so it can be turned off with the
   *Restart downloads that can't resume* setting; for merely *stalled*
   downloads it stays behind the opt-in `experimentalRestart` setting.
   Restarts alternate between the original URL and the redirect target
   (`finalUrl`) — an extension-initiated re-download carries the
   extension's context, not the page's cookies, and one of the two URLs
   usually still works where the other 403s. If the server answers a
   restart with an HTML login/error page instead of the file, Unstall
   cancels the broken replacement and tries the other URL once. On
   Firefox, restarts also carry the original download's context — the
   private-window association and the page's `Referer` header (both
   accepted there, unlike Chrome) — so a re-download starts under the
   same conditions the page gave it.

Interrupted downloads with network-ish reasons (timeouts, disconnects,
server errors) are auto-resumed **the moment the browser reports the
failure** — the interrupt event itself is the trigger (D49), not the next
minute's heartbeat — and a download that failed before Unstall was
watching it (or while its bookkeeping was lost) is adopted and retried if
it **failed** within the last 24 h — a marathon download that started
30 h ago and died an hour ago still qualifies. File errors (disk full,
access denied) are left for the browser to surface.

**When your connection drops and comes back**, Unstall notices the
offline → online transition and immediately runs a recovery sweep: every
 download that stalled or failed while the network was down gets a fresh
 retry budget (the failure was the network's, not the server's) and the
 ladder acts right away instead of waiting out its backoff — after a
 short 2-second settle wait, because a freshly reconnected network is
 not yet a working one (DHCP/DNS still settling, captive portals). While
 the network is down the popup says so: an amber *Offline — holding* line
 (downloads resume automatically once the browser reports the network
 back) instead of a green status that would imply everything is fine. The
 same patience applies after the machine wakes from sleep: time spent
asleep is never mistaken for a stall, so closing your laptop mid-download
doesn't get a healthy download kicked on reopen. And if the browser's
connection signal itself goes wrong — `navigator.onLine` reporting
offline for 10+ minutes on a VPN or virtual-adapter machine while the
network actually works — the watchdog stops trusting the signal and
keeps retrying, with an amber status line saying exactly that.

**Some downloads are not Unstall's to fix**, and it says so instead of
silently failing: a file Chrome is holding for a Safe Browsing decision
("needs your OK" — the user's click is the only fix, and Unstall never
auto-accepts a dangerous download), a `blob:`/`data:` download that is
tied to the page that created it ("page-tied" — impossible to restart
from outside the page), and policy refusals like a 403 on a re-download
or a browser security block ("blocked" — capped at one alternate-URL
probe, then handed back to you). Each shows as a red-badged item in the
toolbar, and the popup pairs the one-word reason with a one-line hint:
what happened, what Unstall did about it, and what you can do. A freshly
restarted download waiting for its first byte (or an open save dialog)
is labeled *starting…* instead of a misleading *stalled*, and downloads
from private windows carry a *private* pill — they only recover while
that window exists, and only if the extension is allowed there (the
popup's footer line states the extension's private-window coverage).
A download you paused yourself is labeled *paused by you* with a one-line
hint telling you exactly how to resume it — Unstall itself will never
touch it.

The toolbar icon carries a **badge** counting downloads that need attention
— amber while we are working on them, red once anything was given up — so a
glance at the icon is enough while the popup is closed.

The popup's **Diagnostics** section is a built-in black-box flight recorder:
every network transition, watchdog decision, ladder action and browser API
error (verbatim, e.g. `DownloadItem.canResume must be true`) is kept in a
bounded on-device log that can be copied as a plain-text report — so "it
didn't do anything" becomes "exactly this failed, at this time". Important
events (verdicts, actions, errors) are persisted the moment they are
logged, and a **Probe resume** button attempts a real `resume()` on a dead
download and prints the browser's verbatim answer — ground truth for what
the ladder can and cannot do on your browser. And if the watchdog itself
ever goes silent (no tick for five minutes), the popup says so instead of
pretending to watch.

Failure reasons are shown **in plain language** ("The disk is full", "The
server refused the request (403)"… instead of raw codes like
`FILE_NO_SPACE`), and every attention item has a ▸ toggle that expands
that download's own event history. The report can also be **saved as a
`.json` or `.md` file** for a bug report — same privacy rules as the
clipboard copy (hosts only, never URLs or filenames), and the watchdog
never watches its own saved report. A download that dies with a 403 and a
known source page gets an **Open the page that started it** action next
to the reason, and one canceled within a third of a second of starting
is explained in the diagnostics — a save dialog losing focus, phrased as
a hint, never an accusation.

For the dead ends there are **power-user escape hatches**. A size-capped
restart: over the cap (default 500 MB), a download the browser cannot
resume is handed to you with a manual *Restart from 0%* button instead of
an automatic from-zero restart — on a metered connection that decision
is yours, not the watchdog's. A **Copy cURL / Copy aria2c** action on
stalled, given-up and needs-user downloads builds a resumable command
line from the download's URL (`curl -L -C -` / `aria2c -c -x4`), with
the honest caveat that public or direct links work best — authenticated
ones need cookies the command line does not have. And for the zombie
trickle — bytes moving at a crawl for hours — an opt-in **trickle floor**
(default off) counts sustained sub-floor progress over a full minute as
a stall, so the ladder acts on it; files under 5 MB are exempt.

The watchdog takes **orders per host, too**: any attention item has a
one-click *Never on this host* action, and the settings page manages the
two rule lists — blocked hosts (never managed: untracked, unlisted,
untouched) and pinned hosts (always retried, exempt from the circuit
breaker). Two keyboard shortcuts ship with it: **Ctrl+Shift+U** opens
the popup, **Alt+Shift+U** pauses or resumes the watchdog (with badge
feedback — a shortcut that silently disabled the watchdog would look
like breakage hours later). Both are remappable in the browser's own
extension-shortcut settings.

### Safety rails

- **Never touches a download you paused yourself** — any pause we did not
  trigger ourselves is treated as the user's, and the popup's hint tells
  you how to resume it.
- **Never auto-accepts a dangerous download** — Safe Browsing holds are
  surfaced to you, not bypassed (and never kicked while held).
- **Bounded retries**: 8 attempts per no-progress window (configurable,
  1–20), resetting whenever the download makes progress again. Backoff
  30 s → 15 min cap (≈47 min of trying in the worst case: the 90 s stall
  window plus the seven waits between the eight attempts). A replacement
  download inherits the attempts of the one it replaced, so restart loops
  converge too — and policy-class failures (403 on a re-download, security
  blocks) stop after one probe, not eight attempts.
- **A fresh restart gets a grace window** (first byte or 5 minutes): if
  your browser asks where to save each file, a restarted download sitting
  in the picker is left alone, and dismissing the picker ends the chain
  cleanly.
- **Offline hold**: while the network is down, no attempts and no counting —
  then one immediate recovery sweep when it returns (after a 2 s settle).
  Sleep/wake: stall clocks are rebased so a nap is never read as a stall.
- **A lying connection signal doesn't freeze the ladder**: an offline hold
  older than 10 minutes (with downloads to watch) stops being trusted —
  retries continue and the popup explains why. And on Firefox, a stalled
  download that has yet to receive its first byte is never paused
  (Firefox can kill such downloads outright — apollo-download-manager
  #408): it gets a clean restart instead.
- **A huge file is never restarted from zero without asking**: over the
  auto-restart size cap (default 500 MB, 0 disables), a download the
  browser cannot resume is surfaced with a manual restart button instead
  — the ladder's most expensive act stays your decision, especially on a
  metered connection.
- **Per-domain circuit breaker, with user-owned rules**: 5 exhausted
  downloads from one host stops auto-retrying that host for 24 h — and
  you own the rules: block a host outright (never managed, not even
  listed) or pin one to always retry (circuit-exempt; the per-download
  budget still bounds it).
- **Zero host permissions**: only `downloads`, `storage` and `alarms`. No
  network requests of our own, no accounts, no telemetry. Full URLs are
  never persisted — only host names (see [docs/design.md](docs/design.md)).

## Settings

The options page (toolbar icon → popup → *Settings*) exposes the eight
knobs and the host-rules section, with user meaning:

- **Watchdog enabled** — one switch for everything.
- **Stall threshold** — how long a download may sit without progress
  (15–900 s, default 90).
- **Max attempts** — attempts per no-progress window (1–20, default 8).
- **Restart downloads that can't resume** — automatic restart for
  network-failed downloads the browser cannot resume (on by default; like
  Chrome's *Retry* button).
- **Auto-restart size cap** — files larger than this (default 500 MB) get
  a manual *Restart from 0%* button instead of an automatic from-zero
  restart; 0 disables the cap.
- **Restart rung (experimental)** — extend restarts to merely-stalled
  downloads after gentler fixes fail.
- **Trickle floor** — opt-in (default off): a download moving slower than
  this for a full minute counts as stalled (files under 5 MB are exempt).
- **Quiet badge** — the badge lights only when a download needs your
  decision (or was given up), not for stalls the ladder is already
  working on.
- **Host rules** — *Never manage* (a blocked host is fully ignored:
  untracked, unlisted, untouched) and *Always retry* (a pinned host
  skips the circuit breaker). Every attention item also has a one-click
  *Never on this host* action.

![Unstall settings](docs/screenshots/options-en.png)

Unstall ships in **English and French** (the browser picks the language);
the locale files live in `public/_locales/` and a CI test keeps them in
lockstep.

## Status — Phase 2 (hardening + store prep)

The watchdog is feature-complete for Chromium and Firefox. Since the Phase 2
submission kit: v0.3.3–v0.3.4 made the recovery event-driven with an on-device
flight recorder; v0.3.5 fixed the amnesia chain that let a download be
forgotten after one bad sample; v0.3.6 added the audited guards (Safe
Browsing holds, the restart URL ladder with an HTML canary, sleep/wake and
reconnect patience, policy and scheme hands-off); v0.4.0 hardens and
surfaces it all — fingerprint-validated bookkeeping, adoption by failure
time, richer popup guidance, the resume probe and the stale-heartbeat
warning. v0.4.1 (field-verified end to end: two kicks and a 393 MB
recovery on a real overnight download) closes the four findings from
that field log — the popup now shows the offline hold, diagnostics
survive slow writes, the probe targets the newest dead download, and
user-paused items carry a resume hint. v0.4.2 closes the one latent
defect an independent deep verification of the repository found: the
canary-restart replacement kept the cancelled download's fingerprint and
lost its chain bookkeeping one tick later. v0.5.0 hardened the
cross-browser reliability core (a lying connection signal no longer
freezes the ladder; Firefox's 0-byte pause hazard and Firefox's
context-preserving restarts). v0.6.0 makes the diagnostics
human-readable: plain-language failure reasons, per-download timelines,
report file export, and recovery hints for the 403 and instant-cancel
cases. v0.7.0 adds the power-user escape hatches — the cURL/aria2c copy,
the auto-restart size cap with a manual override button, the opt-in
zombie-trickle floor — plus five chaos modes for the test rig (trickle,
429 + Retry-After, `Accept-Ranges: none`, a cookie-gated 403 for restart
heirs, and a mid-body connection reset). v0.8.0 is the user-control
round: per-host rules (block a host outright or pin it past the circuit
breaker, with a one-click *Never on this host* in the popup), the
Ctrl+Shift+U / Alt+Shift+U shortcuts (open the popup, pause or resume
the watchdog — remappable like any extension shortcut), and the quiet
badge option.

| Phase | Scope | Status |
| --- | --- | --- |
| 0 | Repo, WXT + TypeScript scaffold, CI, docs | **done** |
| 1 | Watchdog MVP: sampler, stall detector, resume ladder, test rig | **done** |
| 2 | Options page, badge, i18n (EN/FR), hardening, AMO submission kit | **done** — [submission guide](docs/amo-submission.md) |
| 3 | Firefox parity (restart-first ladder), AMO review | next |
| 4 | Observability: popup history, richer stats | |
| 5 | 1.0 polish, Chrome Web Store (needs a one-time $5 dev fee) | |

## Install a development build

No store needed yet:

1. Get a build — either
   - clone and run `npm install && npm run zip`, or
   - download the `unstall-*` artifact from the latest
     [CI run](https://github.com/mohamedahmedzahi/unstall/actions) and unzip
     it.
2. **Chrome / Edge**: open `chrome://extensions`, enable *Developer mode*,
   click *Load unpacked*, select the `chrome-mv3` folder (`.output/chrome-mv3`
   locally, or inside the artifact zip).
3. **Firefox**: open `about:debugging#/runtime/this-firefox`, click
   *Load Temporary Add-on*, pick the `manifest.json` in the `firefox-mv2`
   folder.

## Try it in two minutes (test rig)

Unstall ships a deliberately misbehaving download server:

```bash
npm run rig          # → http://127.0.0.1:8787
```

Open that page in the browser where the extension is loaded, pick a preset
("50 MB that stalls 45 s after 3 MB"), and watch the popup detect the stall
and revive the download. Tip: with default settings a 45 s stall heals on
its own under the 90 s threshold (by design — we don't touch downloads that
recover); use the *flaky link* or *dead server* preset with the fast timers
from [test-rig/README.md](test-rig/README.md) to watch kicks, give-ups and
the circuit breaker in minutes. The v0.7.0 chaos presets cover the harder
failure shapes — a zombie trickle, 429 + Retry-After, a cookie-gated 403
that restart heirs hit, and a mid-body connection reset — and
`node scripts/rig-smoke.mjs` asserts every mode's wire behavior.

## Develop

```bash
npm install        # also generates .wxt/ types (wxt prepare)
npm run dev        # Chromium with hot reload
npm run dev:firefox
npm run compile    # tsc --noEmit
npm test           # vitest — pure decision core, no browser needed
npm run rig        # flaky download server for manual testing
npm run zip        # production zips in .output/
```

Requires Node 22.12+. Contributions welcome — see
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT — see [LICENSE](LICENSE).
