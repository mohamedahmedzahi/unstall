# Changelog

Notable, user-relevant changes per version. Decision history lives in
WORKLOG.md; the cause-to-fix audit lives in docs/failure-cause-audit.md.

## 0.8.0 — 2026-12-21 — user control (per-host rules, shortcuts, quiet badge)

The first backlog round of the improvements engagement (items I-14 and
I-15). No new permissions — the shortcuts use the declarative `commands`
manifest key — and the privacy model is unchanged (host rules store
hostnames only, like every other host on record).

- **Per-host rules.** Two lists on the settings page: *Never manage*
  (a blocked host is fully ignored — untracked, unlisted, never acted
  on, even for downloads tracked before the rule existed) and *Always
  retry* (a pinned host skips the automatic circuit breaker; the
  per-download attempt budget still bounds it). Every attention item in
  the popup also gets a one-click **Never on this host** action. Pasted
  input is normalized to the bare hostname (URLs, ports, user info all
  stripped), deduped and capped at 200 per list.
- **Keyboard shortcuts** (remappable in the browser's own
  extension-shortcut settings): **Ctrl+Shift+U** opens the popup;
  **Alt+Shift+U** pauses or resumes the watchdog, with visible badge
  feedback — a shortcut that silently disabled the watchdog would look
  like breakage hours later.
- **Quiet badge** (settings → Advanced, default off): the toolbar badge
  lights only when a download needs your decision (or was given up on),
  not for stalls the ladder is still working on. The popup still
  narrates everything — this is a badge filter, not an attention
  filter.
- Tests: 250 (was 238); tsc clean; Chromium + Firefox builds green.

## 0.7.0 — 2026-12-21 — power-user escape hatches (CLI copy, size cap, trickle floor, chaos rig)

The four v0.7.0 items from the improvements engagement. No new
permissions; the privacy model is unchanged (the CLI copy sends the URL
to the clipboard only, on your click — never to storage).

- **Copy cURL / Copy aria2c** on stalled, given-up and needs-user
  downloads: a resumable command line built from the download's URL
  (`curl -L -C -`, `aria2c -c -x4`), with the honest caveat that public
  or direct links work best — authenticated ones need cookies the command
  line does not have.
- **Auto-restart size cap** (default 500 MB, 0 disables): a download the
  browser cannot resume and that is over the cap is never restarted
  from zero automatically — it surfaces with a manual *Restart from 0%*
  button instead (which runs through the exact ladder rails). On a
  metered connection, the expensive decision is yours.
- **Trickle floor** (opt-in, default off): a download moving slower than
  the floor for a full minute counts as stalled and gets the ladder
  (files under 5 MB are exempt; the attempt budget converges — the crawl
  itself never resets it).
- **Five chaos modes for the test rig**: a 5 KB/s zombie-trickle preset,
  429 + `Retry-After`, `Accept-Ranges: none`, a cookie-gated 403 on the
  second request (what restart heirs hit — the F8 canary scenario), and
  a mid-body connection reset. `rig-smoke` asserts every mode's wire
  behavior; this also flushed out and fixed a latent rig bug where any
  omitted query parameter silently became 0 instead of its default.
- Tests: 238 (was 218); tsc clean; Chromium + Firefox builds green.

## 0.6.0 — 2026-12-21 — diagnostics & trust (plain language, timelines, exports)

The four v0.6.0 items from the improvements engagement — no new
permissions, no new logging, no new storage:

- **Failure reasons in plain language.** Interrupt reasons render as
  "The disk is full", "The server refused the request (403)"… (English
  and French) instead of raw enum codes like `FILE_NO_SPACE` — in the
  attention list, the per-download timelines and the diagnostics list.
  The copyable report and the file exports keep the raw code for diffs
  and bug reports.
- **A per-download timeline.** Every attention item gets a ▸ toggle that
  expands that download's own event history, filtered from the existing
  diagnostics ring (no new logging, no new storage).
- **The report as a file.** "Save .json" / "Save .md" next to Copy — the
  same redacted content (hosts only, never URLs or filenames), saved
  through the browser's own download flow. The watchdog recognizes its
  own file (`byExtensionId` on Chrome — the field's real, initiator
  semantics; the reserved filename prefix everywhere) and never watches
  itself.
- **Recovery hints for the two dead ends with a human fix.** A 403 whose
  source page is known gets an "Open the page that started it" action
  (`tabs.create` — no permission). A download canceled within 300 ms of
  starting is explained in the diagnostics — a save dialog losing focus,
  phrased as a hint, never an accusation (Unstall's own restarts are
  exempt).
- Tests: 218 (was 207); tsc clean; Chromium + Firefox builds green.

## 0.5.0 — 2026-12-21 — reliability hardening (the improvements engagement)

Four fixes from the AI Mode improvements audit (independently re-verified
against the codebase, MDN browser-compat-data and the cited bug trackers
before a line of code was written):

- **A lying `navigator.onLine` no longer freezes the ladder.** Chromium
  issues 338514113/586850604 document the signal staying false for hours
  on VPN/virtual-adapter machines while the network works; the offline
  hold would then never release. After 10 minutes of continuous
  "offline" with downloads still tracked, the watchdog stops trusting
  the signal — retries continue, the popup shows a dedicated amber line,
  and a genuine recovery (the signal reporting online again) re-arms the
  hold for the next outage.
- **Firefox: a stalled 0-byte download is never paused.** apollo-download-
  manager #408 proved that pausing before the first byte can kill a
  Firefox download outright (`USER_CANCELED`, `canResume:false` — of five
  paused downloads only the one with 32 KB survived). The kick rung is
  skipped for 0 B stalls on Firefox; a clean restart takes over when a
  restart rung is enabled. Chromium is unchanged (no documented hazard).
- **Firefox restarts keep the page context.** `downloads.download()` there
  accepts `incognito` (57+) and, since 70+, a `Referer` header — so a
  restart of a private-window download stays private, and a
  Referer-gated file no longer 403s into the HTML-canary path. Chrome
  has neither parameter; its restarts are unchanged.
- **Private-window access is re-checked per restart** — a user flipping
  "Allow in Private Windows" mid-session is honored immediately; failing
  closed falls back to the normal context, never a throw.
- Tests: 207 (was 185); tsc clean; Chromium + Firefox builds green.

## 0.4.2 — 2026-12-18 — the deep-verification patch

One fix from the independent deep verification of v0.4.1 (a full audit
that reproduced every published claim from a clean clone: build, tests,
packaging, release-asset diff, line-by-line review — one latent defect
found, proven with a deterministic reproduction):

- **Canary replacements keep their chain bookkeeping.** The seed for a
  canary-restart replacement inherited the cancelled download's
  startTime, so the very next tick's fingerprint validation (F14)
  rejected Unstall's own replacement and re-seeded it fresh — silently
  dropping the heir block: the grace anchor, the inherited attempt count
  and the one-canary-per-chain budget. If the alternate URL also
  answered with an HTML page, no canary could fire again and that page
  completed as the saved file; a misleading `dl.fingerprint-reseed`
  warning also landed in the flight recorder right after every
  successful canary recovery. The seed is now built by `heirSeed()`,
  which carries no fingerprint at all — F14's documented fail-open rule
  for absent fingerprints — so the heir survives the tick that validates
  it.
- Tests: 184 (was 181); tsc clean; Chromium + Firefox builds green.

## 0.4.1 — 2026-12-18 — the field-findings patch

Four fixes from the 2026-12-17/18 field verification of v0.4.0 (the log
of a real overnight download, cut-off network and all):

- **The popup now says it is holding while offline.** v0.4.0 compared the
  heartbeat note against `'offline'` while the background wrote
  `'offline-hold'` — a pair that could never match, so the popup showed a
  green "Watching" line through the whole offline window. Both sides now
  share one exported constant; the dot turns amber and the line explains
  that downloads resume automatically once the browser reports the network
  back.
- **Diagnostics can no longer lose entries during a slow write.** The
  flush race that ate `sweep.begin`/`net.settle` on a just-woken machine
  is closed: the buffer is swapped out synchronously before the write,
  entries logged mid-write get their own write, a failed write restores
  its entries for the next trigger, and a report captured mid-write still
  shows the newest lines.
- **"Probe resume" targets the newest interrupted download**, not the
  oldest — the first field press hit a weeks-old dead download instead of
  the one on screen and returned an error about a file the user had never
  seen.
- **Clearer private-window line + a "paused by you" hint.** The profile
  line is now explicitly about the extension ("Unstall is not enabled in
  private windows — …") and moved to the footer; and a download you paused
  yourself — hands-off forever by design — now carries the one-line hint
  telling you how to resume it. French included.
- Tests: 181 (was 174); tsc clean; Chromium + Firefox builds green.

## 0.4.0 — 2026-12-18 — hardening, verification, UX (F14–F21)

- **F14 — composite fingerprint**: bookkeeping is validated against the
  download it belongs to (startTime + size + host, captured at seeding) on
  every by-ID probe; an id that ever resolves to a different download
  re-seeds fresh counters instead of trusting stale ones.
- **F15 — durability + honesty**: important diagnostics persist the moment
  they are logged (the 500 ms coalesce is skipped for info+); state and
  heartbeat writes are guarded; the popup warns when the watchdog itself
  has been silent for five minutes ("try reloading the extension").
- **F16 — resume probe**: a Diagnostics button attempts a real `resume()`
  on a dead download and shows the browser's verbatim answer — ground
  truth for what the ladder can and cannot do.
- **F17 — guidance, not just pills**: every "needs user action" state
  carries a one-line hint (what happened, what Unstall did, what you can
  do); a restarted download waiting for its first byte / save dialog is
  narrated as *starting…* and does not light the badge.
- **F18 — private windows**: downloads from incognito windows are flagged
  in the popup, and the popup states whether private windows are watched
  at all.
- **F19 — boot reconciliation**: a kick the previous service-worker life
  left half-finished (paused, resume never sent) is completed at boot
  instead of waiting out the 10-minute rescue; all listeners are asserted
  attached at boot.
- **F20 — adoption by failure time**: untracked interrupted downloads are
  adopted when they FAILED within 24 h (`endTime`), not when they started —
  a 30-h marathon download that died an hour ago now qualifies.
- **F21 — docs**: CHANGELOG.md (this file) and the committed audit
  (docs/failure-cause-audit.md); README and design notes updated.
- Tests: 174 (was 139); tsc clean; Chromium + Firefox builds green.

## 0.3.6 — 2026-12-17 — the audited guards (F7–F13)

- **F7 — danger gate**: Safe Browsing holds are surfaced ("needs your OK"),
  never auto-accepted, never kicked while held.
- **F8 — restart URL ladder + HTML canary**: restarts alternate
  url/finalUrl; a restart that comes back as an HTML login/error page is
  cancelled and the other URL tried once; finalUrl rung only exists when
  distinct from url.
- **F9 — scheme guard**: `blob:`/`data:`/`filesystem:` downloads are never
  restarted ("page-tied").
- **F10 — reconnect settle**: the first act after the network returns (or
  the machine wakes) waits out a 2 s settle window; interrupts in the
  window hold; unflagged pauses in the window are not attributed to the
  user.
- **F11 — clock-jump clamp**: sleep time is never mistaken for a stall
  (threshold ≤ the stall window, not a multiple of the tick).
- **F12 — policy class**: 403 on a restart heir gets one probe then
  hands-off; browser security blocks get none — surfaced, not counted.
- **F13 — heir grace**: fresh restarts are exempt from stall-kicks until
  first byte or 5 minutes (the save-dialog case); dismissed pickers
  forget cleanly.
- Tests: 139 (was 103).

## 0.3.5 — 2026-12-17 — the amnesia chain (F1–F6)

- **F1** one unfiltered snapshot per tick (no state-filtered searches).
- **F2** forgetting a download needs 3 consecutive misses AND a failed
  by-ID probe — a single search miss never causes amnesia again.
- **F3** the reconnect sweep probes every tracked id by ID.
- **F4** completions are observed and credited.
- **F5** a ~30 s wake-alarm chain runs while offline with anything tracked.
- **F6** deltas log their changed keys; ticks log raw snapshot counts.
- Tests: 103 (was 94).

## 0.3.4 — 2026-12-17 — the interrupt event is the trigger (D49–D53)

- Interrupts decide and act on the spot (event-driven, same rails as the
  tick); untracked interrupted downloads within 24 h are adopted; all state
  mutations run through one serialized job queue; diagnostics cover every
  exit path; dead downloads appear in the popup/badge immediately.

## 0.3.3 — 2026-12-16 — offline/reconnect recovery (D44–D48)

- Recovery sweep with attempt amnesty on the offline → online transition;
  canResume-aware ladder with escalate-on-error and the autoRestart
  default (attempt inheritance bounds restart loops); the diagnostic ring
  buffer (flight recorder) with popup tail/copy/clear; kick hardening
  (staleness rescue, our-pause attribution).

## 0.3.2 — 2026-12-15 — brand icon + listing polish

- Custom icon set (six sizes, simplified small glyphs), screenshots in
  browser context, sponsorship wiring (dormant).

## 0.3.1 — 2026-12-15 — AMO manifest fix

- `browser_specific_settings.gecko` with add-on ID,
  `strict_min_version: 140.0`, and the mandatory
  `data_collection_permissions: none` declaration; repo URL typos fixed.

## 0.3.0 — 2026-12-14 — options, badge, i18n

- Options page (enabled, stall threshold, max attempts, restart toggles),
  toolbar badge (amber attention / red give-up), English + French locales
  with parity pinned by tests, settings guardrails, AMO submission kit.

## 0.2.0 — 2026-12-14 — watchdog MVP

- Sampler + 90 s stall detector, resume ladder (resume / kick /
  experimental restart), offline hold, backoff, per-domain circuit
  breaker, popup status, deliberately-misbehaving test rig, 49 unit
  tests, CI with zipped artifacts.
