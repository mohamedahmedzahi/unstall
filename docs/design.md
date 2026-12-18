# Unstall — design notes

Condensed from the feasibility analysis. Full decision history: WORKLOG.md.

## 1. The job

Detect downloads that stopped making progress and put them back in motion,
without ever surprising the user. Unstall is a safety net, not a download
manager: it does not queue, schedule, or accelerate anything.

## 2. Platform realities that shape the design

| Reality | Consequence |
| --- | --- |
| MV3 service workers die after ~30 s idle | all logic is alarm-driven, state persisted to `storage.local` |
| `downloads.onChanged` does not fire for `bytesReceived` | stall detection must poll and sample |
| `downloads.resume()` only works on *paused*, not *interrupted* | a ladder of escalating fixes |
| `resume()` errors on non-resumable interrupts (Chromium: "DownloadItem.canResume must be true") | the ladder reads `canResume` and escalates to restart (D45) |
| Firefox `browser.downloads.resume()` refuses `NETWORK_FAILED` while UI Retry works | Firefox ships restart-first (Phase 3) |
| Chrome never auto-resumes after a network interruption (crbug 40298484, since 2009) | Unstall runs a recovery sweep on the offline → online transition (D46) |
| A download can be held for a Safe Browsing decision (`danger`), tied to its renderer (blob:/data:), or refused by policy (403 on an extension-context restart, security blocks) | the watchdog classifies and steps aside — needs-user states in the badge/popup, never auto-accept, never a doomed restart (F7/F9/F12) |
| Extension-initiated `download()` loses the page's cookies/Referer; the server may answer with 403 or an HTML login page | the restart rung alternates url/finalUrl and an HTML canary cancels error pages (F8) |
| Download ids are documented as persistent across browser sessions — a promise, not a proof | every by-ID probe hit is validated against a composite fingerprint (startTime + size + host) and re-seeds on mismatch (F14, v0.4.0) |
| Private/incognito-window downloads exist only while that window (and the extension's permission for it) do | the popup flags them and states the profile context (F18, v0.4.0) |
| The machine sleeps; alarms do not fire while it does | clock-jump detection rebases stall windows — sleep is never mistaken for a stall (F11) |
| A just-reconnected network takes seconds to actually work (DHCP/DNS, captive portals) | acts wait out a 2 s settle window after the transition or a wake (F10) |
| alarms floor: 1 min on Firefox | detection latency budget is ~1–2 min |

## 3. Detection (Phase 1, implemented)

Every heartbeat (1 min): ONE unfiltered snapshot — `downloads.search({ limit: 0, orderBy: ['-startTime'] })`
(F1, v0.3.5) — classified client-side into tracked items and (D50/F20)
untracked interrupted downloads that FAILED within 24 h ("adoption": one
that failed while its bookkeeping was missing — state race, SW-death gap,
extension reload — must not be invisible to every recovery path forever;
F20, v0.4.0 anchors the window on `endTime` — the moment of failure — with
`startTime` as the backstop, so a marathon download that started 30 h ago
and failed an hour ago is adoptable while one that failed 25 h ago is not).
All normalized into a cross-browser view (`src/core/sampler.ts`). No
`bytesReceived` progress for `stallAfterSec` (default 90 s,
user-configurable 15–900 since Phase 2) ⇒ stalled. Downloads the user
paused are recorded as such and never touched (D17: any pause we did not
flag as ours is treated as the user's).

Death is not sampled — it is delivered. The `downloads.onChanged`
interrupted event decides and acts on the spot (D49, `interruptVerdict` +
`applyVerdict` in `src/core/detector.ts` / background wiring): the same
rails as the tick (budget, backoff, circuit breaker, D18, offline hold),
zero tick latency. The heartbeat is the safety net for events the SW never
saw, not the only actor. All state mutations — tick and event handlers
alike — run through one serialized job queue (D51), so concurrent
load→mutate→save cycles cannot clobber each other.

Two time-domain guards ride on the same tick (v0.3.6): a **clock jump**
(`now − lastTickAt` beyond the stall window) means the machine slept —
stall windows are rebased so sleep is never read as a stall (F11); and a
**reconnect settle** window (2 s) after the offline → online transition or
a wake, during which acts hold — a freshly reconnected network is not yet
a working one (F10). Interrupts arriving inside the window hold too, and
unflagged pauses are logged but not attributed to the user (the browser
itself may pause during a transition).

v0.4.0 hardens the bookkeeping itself: the seed loop, the forget
protocol's by-ID probe and the sweep's probe all validate the **composite
fingerprint** (F14 — startTime + totalBytes + host, captured at seeding);
an id that resolves to a different download re-seeds fresh counters
instead of trusting stale ones (`dl.fingerprint-reseed`). And on every
SW boot a **reconciliation pass** (F19) finishes any kick the previous
worker life left half-done (persisted `wePaused` + still paused ⇒ resume
now, not after the 10-min D48 rescue) and asserts all four event
listeners are attached — the regression guard for the listener-race class
the audit verified we do not have.

## 4. The resume ladder

1. **resume** — `downloads.resume()`. Gentlest; helps paused downloads and
   re-requests interrupted ones (Chrome).
2. **kick** — `pause()` then `resume()`. Unsticks downloads stuck in an
   in-progress-but-dead state (the common case). Servers that honor `Range`
   continue from the same byte.
3. **restart** — `cancel()` + re-download. Used automatically (D45) when
   the browser says the download cannot be resumed (`canResume === false`,
   or a resume attempt actually errored — the `escalate` flag) and the
   failure is network-class; that is exactly what Chrome's own *Retry*
   button offers for "Failed — Network error". For merely-stalled
   downloads it stays behind `experimentalRestart` from the 4th attempt
   on. A replacement download inherits the spent attempts of the one it
   replaced, so restart loops converge to give-up + circuit.

   v0.3.6 shapes the rung (F8–F13):
   - **URL ladder** — attempt N restarts from the original URL, attempt
     N+1 from `finalUrl` (the redirect target the page context used).
     The finalUrl rung exists only when it is present AND distinct: a
     download interrupted before following any redirect reports
     finalUrl === url, and alternating there would burn an identical
     attempt.
   - **HTML canary** — if a restart heir turns out to be an HTML document
     while the original was not, the server answered our cookieless
     extension-context request with a login/error page: cancel the heir,
     advance once to the alternate URL rung, then hands-off. Bounded to
     one canary recovery per chain.
   - **scheme guard** — `blob:`/`data:`/`filesystem:` downloads are never
     restarted (the SW cannot re-create a renderer-scoped URL); the rung
     refuses before cancelling anything.
   - **policy blocks** — a SERVER_FORBIDDEN on a restart heir (the
     extension-context 403) gets one probe (the other rung) then
     hands-off; browser security blocks (virus/blocked/failed check) are
     hands-off immediately. Both surface as "needs user" with a reason.
   - **heir grace** — a fresh heir is exempt from stall-kicks until its
     first byte or 5 minutes (the Save-As picker case); a dismissed
     picker (erased heir) forgets the chain cleanly. The popup narrates
     the wait as *picker-pending* ("starting…") instead of a misleading
     *stalled* pill, excluded from the badge count (F13/F17, v0.4.0).
   - **danger gate** — none of this ever runs while Chrome is holding the
     file for a Safe Browsing decision (`danger` not
     safe/accepted/allowlisted): the user's click is the only fix.

Between attempts: exponential backoff (30 s → 15 min cap), max `maxAttempts`
attempts (default 8, user-configurable 1–20) per no-progress window. Any
byte progress resets the counter to 0. While `navigator.onLine` is false we
hold without counting; on the first online tick after an outage a
**recovery sweep** (D46) resets the budget of everything that stalled or
interrupted while the network was down (the hosts never got a fair chance)
and the ladder acts immediately. After 5 exhausted downloads from one host,
that host's circuit opens for 24 h (and closes early the moment any download
on the host moves again).

Interrupt classification: `NETWORK_*`, `SERVER_*`, `CRASH` and unknown
reasons are recoverable (bounded attempts); `FILE_*` is fatal (browser's to
surface); `USER_*` untouchable; and (F12) a `policy` class —
SERVER_FORBIDDEN on a restart heir, or browser security blocks — gets a
tiny capped budget (one probe for the 403, none for security blocks) and
then hands off with a surfaced reason instead of burning the full budget.

## 5. State model

`storage.local` holds one small document:

```
{
  version: 1,
  downloads: { [id]: { host, lastBytes, lastProgressAt, attempts, nextAttemptAt,
                       pausedByUser, wePaused, givenUp, lastAction, lastActionAt, escalate,
                       heir?: { seededAt, rung, wasHtml, canaryCount },   // F8/F13
                       handsOff?: 'policy' | 'scheme',                    // F9/F12
                       fp?: { startedAt, totalBytes } } },               // F14 (v0.4.0)
  domains:   { [host]: { count, until } },   // circuit breaker
  stats:     { recovered, givenUp, actions: { resume, kick, restart } },
  net:       { online, offlineSince, onlineSince? },   // R1 sweep + F10 settle
  lastTickAt?,                                  // F11 clock-jump baseline
  updatedAt
}
```

All fields marked `?` are v0.3.6/v0.4.0 additions and optional — old
stores load unchanged (no STATE_VERSION bump).

All mutations of this document (tick, onCreated/onErased, every onChanged
branch) are serialized through one job queue (D51) — the whole-document
load→mutate→save cycle must never interleave with itself.

Host names only — full URLs and filenames are never persisted (D16). The
ladder re-reads the live download item at action time to get the URL for a
restart; the popup's status response includes display names resolved
on-the-fly, in memory only. The diagnostic ring (D47) follows the same rule:
ids, hosts, byte counts, interrupt reasons and verbatim API error strings,
bounded to 1000 entries, never URLs or filenames.

## 6. Privacy posture

Permissions are exactly `downloads`, `storage`, `alarms`. No host
permissions, no remote code, no accounts, no analytics. The extension never
issues its own network requests; it only asks the browser's download manager
to act.

## 7. Module map

```
src/core/            pure, unit-tested (184 tests, no browser needed)
  constants.ts       tunables — every value is a WORKLOG decision
  types.ts           domain types
  sampler.ts         search normalization, host extraction, interrupt classes
  detector.ts        decide() → Verdict  (the watchdog's brain)
  backoff.ts         D12 backoff schedule + clamp
  circuit.ts         domain circuit breaker
  ladder.ts          performAction() — the only place that touches downloads
  state.ts           pure state mutations (seed/heirSeed/prune/mark*/fingerprint/boot-reconcile)
  status.ts          collectStalled() — one source for popup list + badge (D29)
  badge.ts           computeBadge() pure decision + permission-free apply
  config.ts          settings + guardrails (corrupted values are repaired)
  diaglog.ts         diagnostic ring buffer — the black-box flight recorder (D47)
  i18n.ts            t() / applyTranslations() over browser.i18n
  storage.ts         persistence (storage.local, guarded writes)
  heartbeat.ts       tick + wake alarms + the stale-heartbeat check (F15)
  downloads-api.ts   thin browser adapter, injected for tests
src/entrypoints/
  background.ts      wiring: events → decisions → actions → persistence
  popup/             live status, needs-attention list + guidance, stats, pause toggle
  options/           the five user settings (D24, D45)
public/_locales/      en + fr messages (D25; parity pinned by tests)
test-rig/            deliberately misbehaving download server (zero deps)
scripts/rig-smoke.mjs CI-checked rig smoke test
```

Per tick: sample → `decide` per download (pure) → `performAction` for the
ones that need it → persist → heartbeat → badge. A one-shot `unstall.wake`
alarm fires early when a backoff or stall maturity lands before the next
regular tick (D19).

## 8. Phase 2 additions

- **Options page (D24, D45)** — five controls (enabled, stall threshold,
  max attempts, auto-restart, experimental restart); everything else stays a code-level
  decision. Inputs are clamped (15–900 s, 1–20 attempts) and mirrored by
  `getSettings()` guardrails, so a corrupted store can never make the
  watchdog hyperactive; settings written by v0.2.0 gain `maxAttempts` via
  the defaults merge.
- **Toolbar badge (D26)** — `computeBadge()` counts needs-attention
  downloads (user-paused ones excluded), amber while working, red once
  anything was given up, cleared when the watchdog is paused. `applyBadge()`
  feature-detects `action` (MV3) vs `browserAction` (Firefox MV2) and is
  failure-tolerant by design. OS notifications were deliberately deferred
  (permission footprint vs. value while the browser is closed).
- **i18n (D25)** — browser-native `_locales` with `default_locale: en`,
  manifest localized through `__MSG_*__`. Placeholder tokens are canonical
  lowercase on both sides (`$age$`, `$why$`) — the harness screenshot run
  caught the uppercase-token bug before shipping. Tests pin key parity,
  token parity, and that every key referenced from TS/HTML exists in both
  locales.
