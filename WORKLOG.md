# Unstall — WORKLOG

A decision-first log: every entry records what we chose and why, so future-us
doesn't re-litigate. Sessions run oldest to newest.

## Session 1 — 2026-12-13/14 — research & feasibility (pre-repo)

| # | Decision | Why |
| --- | --- | --- |
| D1 | Browser extension (MV3), not a desktop app or download manager | Zero-install reach; the browser already owns the download queue and exposes pause/resume/retry |
| D2 | TypeScript + WXT for cross-browser builds | One codebase → Chrome/Edge/Firefox; WXT handles manifest + service-worker vs event-page differences |
| D3 | Stall detection = alarm-driven polling sampler | `chrome.downloads.onChanged` does NOT fire for `bytesReceived` progress, so "no bytes in N seconds" must be sampled |
| D4 | Resume ladder: `resume()` → "kick" (pause+resume) → restart (cancel + fresh download) | `resume()` only works on *paused*, not *interrupted*, downloads; each rung is more invasive than the last |
| D5 | Safety rails: never touch user-paused downloads, attempts cap, per-domain circuit breaker, zero host permissions | Trust is the product. An auto-retry tool that surprises people gets uninstalled |
| D6 | MV3 service worker + `alarms` + state persisted to `storage.local` | SWs die after ~30 s idle; nothing volatile survives, state must be durable |
| D7 | Firefox ships restart-first | `browser.downloads.resume()` refuses `NETWORK_FAILED` downloads while the UI Retry works (Mozilla Discourse); re-verify Bug 1467059 before Phase 3 |
| D8 | Roadmap: 0 scaffold → 1 watchdog MVP → 2 hardening + AMO → 3 Firefox parity → 4 observability → 5 polish/launch | Ship value early, defer the risky Firefox gap |

## Session 2 — 2026-12-14 — Phase 0 (repo scaffold)

Constraints locked with the maintainer (student budget, $0 everywhere):

| # | Decision | Why |
| --- | --- | --- |
| D9 | Ship order: GitHub (source + CI artifacts) → AMO → Edge Add-ons; Chrome Web Store deferred | AMO and Edge Add-ons developer accounts are free; CWS needs a one-time $5 fee — deferred until payable, and it is not covered by the GitHub Student Pack as far as we know |
| D10 | Name: **Unstall** | "un-stall" says exactly what it does; short, pronounceable, no trademark baggage found |
| D11 | MIT license | Maximal reuse, standard for browser extensions, suits a student portfolio |
| D12 | `MAX_ATTEMPTS` = 8 (was 5), with resets | A flat 5 punishes flaky-but-alive links; the reset rules below keep 8 safe on dead links |
| D13 | i18n: English at launch, French as the second locale | Maintainer is in Tunisia (INSAT); French is the natural first follow-up |
| D14 | CI = GitHub Actions on the public repo, npm, zips uploaded as artifacts | Free for public repos; artifacts let testers install without Node |

Attempt-counter semantics (D12, wired in Phase 1):

- the counter resets to 0 whenever a download makes any forward progress;
- while `navigator.onLine` is false we hold — no attempt, no count;
- backoff caps at 15 min, so 8 attempts ≈ 1 h 45 m of trying before we
  surface a manual action;
- 5 exhausted downloads from one host in a session trips the per-domain
  circuit breaker (auto-retries stop, manual action shown).

### Phase 0 checklist

- [x] WXT + TypeScript scaffold, builds for Chromium and Firefox
- [x] Background heartbeat (alarm) + popup shell
- [x] CI: typecheck + build + zipped artifacts
- [x] MIT, README, CONTRIBUTING, design notes, issue templates
- [x] This worklog

## Session 3 — 2026-12-14 — Phase 1 (watchdog MVP)

Phase 0 shipped by hand: the maintainer force-pushed the scaffold zip from
Windows (`git push -u origin main --force` over GitHub's auto-init commit),
surviving a repo rename detour (`unstall` → `Unstall` → `unstall`). The
GitHub App integration was confirmed healthy ("All repositories", read/write
code) — the earlier push failure was on our side. First CI run: green.

| # | Decision | Why |
| --- | --- | --- |
| D15 | Decisions are pure functions (`decide()`, `decide` → `Verdict`) with an injected `DownloadsApi` | Unit-testable without a browser (49 tests, no mocks of the world); side effects isolated in `ladder.ts` and `background.ts` |
| D16 | Never persist URLs or filenames: tracked state keeps host + counters only; the ladder re-reads the item at action time | The privacy claim in the README stays literally true of `storage.local`; the browser already owns the full item |
| D17 | Pause attribution: a pause we did not flag as ours = the user's; our own unpause does not reset the attempt counter | We would rather miss one system pause than fight a human; and our kicks must not reset their own counters (self-forgiving ladder) |
| D18 | Interrupted handling: `NETWORK_*`/`SERVER_*`/`CRASH`/empty reasons join the ladder with attempts preserved; `FILE_*` ignored; `USER_*` untracked | Repeated interrupts must converge to give-up on dead servers, never loop; fatal errors are the browser's to surface |
| D19 | One-shot `unstall.wake` alarm when a backoff or stall maturity is due before the next 1-min tick | Precision without a faster (Firefox-hostile) period; alarm floors (30 s Chrome / 1 min Firefox) make Firefox timing coarser — accepted |
| D20 | Circuit opens at 5 give-ups per host, closes after 24 h, and closes early on any recovery on that host | Bounded blast radius for a bad CDN; a single healthy download proves the host is fine again |
| D21 | Test rig = zero-dep Node server with Range support, deterministic random-access payload, stall-then-resume / hang-forever / Range-ignoring modes | A kicked download must resume mid-file to be realistic; deterministic bytes make corruption false positives impossible |
| D22 | Debug knobs in settings (`debugMaxAttempts`, `debugBackoffScheduleSec`) are undocumented in the README, documented in test-rig/README.md | Full give-up cycles observable in minutes for humans, without shipping confusing UI |
| D23 | CI adds vitest + the rig smoke test | The decision core and the rig itself are both pinned by CI, not just by local discipline |

### Phase 1 checklist

- [x] Sampler: `downloads.search` per tick, normalized cross-browser view
- [x] Stall detector (90 s default, `stallAfterSec` setting)
- [x] Ladder rungs 1–2 live; rung 3 (restart) behind `experimentalRestart`
- [x] Offline hold + progress reset + backoff + domain circuit breaker
- [x] Popup: live status, needs-attention list, stats, pause toggle
- [x] Test rig + smoke test; 49 unit tests; CI green path extended
- [x] v0.2.0 tagged and released (refs/tags/v0.2.0)

## Session 4 — 2026-12-13/14 — Phase 2 (hardening, options, i18n, badge, AMO prep)

v0.2.0 was field-tested against the rig: the recoverable scenario completed
bit-perfect (sha256-verified against the rig's deterministic payload), the
popup confirmed live ticks ("heartbeat 25 s ago"), and the fast-timer debug
knobs were exercised from the service worker console. Noted: with default
settings a 45 s stall self-heals under the 90 s threshold — by design,
Unstall never touches a download that recovers on its own; the flaky/dead
presets plus fast timers are how you watch it act.

| # | Decision | Why |
| --- | --- | --- |
| D24 | Options page surfaces exactly four controls: enabled, stall threshold (15–900 s), max attempts (1–20), experimental restart | Those are the knobs with user meaning; backoff schedule and circuit-breaker thresholds stay code-level decisions (D12). More sliders would just relocate the design into the UI |
| D25 | i18n = browser-native `_locales` + `browser.i18n`, EN default + FR, manifest localized via `__MSG_*__` + `default_locale` | Zero-dependency and store-recognized; a vitest test pins EN/FR key parity, placeholder-token parity, and that every key used in code/HTML exists in both locales. Building the harness screenshots caught a real token-case bug (`$AGE$` vs placeholder key `age`) — fixed to canonical lowercase before it shipped |
| D26 | Toolbar badge instead of OS notifications for v0.3 | The badge is permission-free (`action`/`browserAction` feature-detect covers MV3 + Firefox MV2); one glance at the icon says "needs attention", red once anything gave up. `notifications` would widen the permission footprint for a gain that mostly matters while the browser is closed — deferred until users ask |
| D27 | `maxAttempts` becomes a real setting (default 8, guarded 1–20), debug knob still overrides for the rig | "Is 5 attempts enough?" was the maintainer's first question; now it adjusts per network, while the CI-pinned default stays the recommendation |
| D28 | AMO prep: firefox zip + sources zip + reviewer notes + EN/FR listing copy under docs/ | AMO is free; the only maintainer-side step is the account + upload (docs/amo-submission.md walks it end to end) |
| D29 | `collectStalled()` is the single source for both the popup list and the badge | Two derived views of "what needs attention" must never disagree; one pure function feeds both (and is unit-tested) |

### Phase 2 checklist

- [x] Options page (enabled, stall threshold, max attempts, restart toggle)
- [x] Toolbar badge (needs-attention count; red once anything gave up)
- [x] i18n: English + French, localized manifest, parity pinned by tests
- [x] Hardening: settings guardrails (corrupted values repaired, v0.2 stored
      settings gain `maxAttempts`), badge updated on every tick exit + toggle
- [x] AMO prep: listing copy EN/FR, 1280×800 screenshots, reviewer notes,
      step-by-step submission guide
- [x] 66 unit tests (was 49) + rig smoke test, all wired into CI
- [ ] AMO submission itself (maintainer step — docs/amo-submission.md)

## Session 5 — 2026-12-14 — v0.3.1 (first AMO upload, manifest fix)

v0.3.0 was pushed (57ffc21, tag v0.3.0) and its firefox zip uploaded to
AMO. Validation rejected the package: since 2025-11-03 AMO requires every
new add-on to declare `browser_specific_settings.gecko.data_collection`
permissions (Firefox 140+ reads the key; older versions ignore it), and a
warning also flagged the missing add-on ID. Nothing was created on AMO by
the failed upload. v0.3.1 ships the manifest fix.

| # | Decision | Why |
| --- | --- | --- |
| D30 | Manifest gains `browser_specific_settings.gecko` with a GUID `id`, `strict_min_version: "140.0"` and `data_collection_permissions` declaring `required: ["none"]` | GUID needs no domain ownership and pins the add-on identity across versions; "none" is the schema's explicit no-collection value and must match the AMO questionnaire answer "none"; Firefox reads the key from 140 on |
| D31 | Fix repo URL typos (`mohamedahamedzahi` → `mohamedahmedzahi`) in README badge/links, CONTRIBUTING, docs | The CI badge on GitHub was silently broken |

### v0.3.1 checklist

- [x] `gecko.id` + `strict_min_version` + `data_collection_permissions` (`required: ["none"]`) in `wxt.config.ts` manifest
- [x] Docs and WORKLOG updated; README badge URL repaired
- [ ] AMO re-upload with v0.3.1 → validation → listing → submit (maintainer)

### Phase 3 — next

- [ ] Firefox parity: restart-first ladder (D7), MV2 event-page timing audit
- [ ] AMO review feedback, if any
- [ ] Edge Add-ons submission (free, uses the Chromium zip)

## Session 6 — 2026-12-15 — v0.3.2 (brand icon + listing polish)

v0.3.1 is on AMO awaiting review (file 5398772, submitted Dec 13). The
listing was complete but the icon was AMO's default green puzzle piece and
the screenshots floated on empty canvas (VLM review: 5.5–7/10). v0.3.2
gives Unstall its own identity.

| # | Decision | Why |
| --- | --- | --- |
| D32 | Custom icon: `public/icon/{16,32,48,64,96,128}.png` — teal-gradient rounded square with the white arc+download-arrow mark from the popup/options logo; simplified arrow-only glyph at 16/32px | WXT auto-discovers `public/icon/*.png` into `manifest.icons`; the full mark is illegible below 48px, small sizes get the arrow only. No letters in the icon (cross-locale, per Extension Workshop guidance) |
| D33 | `browser_action.default_icon` mirrors `manifest.icons` (via `manifestVersion === 2 ? browser_action : action`) | Firefox falls back to manifest icons, but explicit is what AMO reviewers expect; the merged action also carries `default_popup` from WXT |
| D34 | Screenshots re-shot in a Firefox dark window context (1280×800): popup over a file-index page, options as `moz-extension://` tab, French popup variant | Old set was a UI island on flat navy (the single biggest VLM critique); AMO recommends 1280×800 and clean UI shots |
| D35 | `.github/FUNDING.yml` → `github: mohamedahmedzahi`; AMO Contributions URL to point at the GitHub Sponsors profile once set up | GitHub Sponsors supports Tunisia (payout to a local bank account); no PayPal or international card needed |

### v0.3.2 checklist

- [x] Icon set generated from SVG master (cairosvg + PIL LANCZOS), verified
- [x] `wxt.config.ts` action icons + `package.json` 0.3.2
- [x] Screenshots regenerated in browser context, embedded in README
- [x] Build: manifest 6 icon sizes, addons-linter 0 errors (1 benign
      Firefox-for-Android warning, same as v0.3.1); 66 tests + rig pass
- [ ] Maintainer: commit/tag v0.3.2, GitHub release, AMO new version upload

## Session 7 — 2026-12-16 — CI typecheck fix (post-v0.3.2)

The v0.3.2 push (5e780d3) turned CI red: `Typecheck, test & build` failed
at `tsc --noEmit` with 6 errors in `tests/i18n.test.ts` (TS2307 for
`node:fs`/`node:path`, TS2580 for `process`, TS7006 for the untyped `e`
callback). The file had always "passed" locally because vitest never
typechecks and an incidental `@types/node` copy sat in the dev machine's
`node_modules` — CI's clean `npm install` has no such copy, and the
committed lockfile never contained it. Fixed via PR #1, squash-merged as
bd24706; both the PR run and the post-merge main run are green.

| # | Decision | Why |
| --- | --- | --- |
| D36 | `@types/node ^22.20.8` added to devDependencies (PR #1) | `tests/i18n.test.ts` legitimately uses `node:fs`/`node:path`/`process`; Node types must be a declared dependency so `tsc` resolves them on any clean install. ^22 matches CI's `node-version: 22` and wxt's own `@types/node` range |
| D37 | Sponsorship activation deferred: Stripe Connect needs a payout bank account the maintainer does not have yet | FUNDING.yml and the AMO Contributions URL stay in place but dormant; they activate automatically once Stripe Connect is completed — nothing to revert |

### Session 7 checklist

- [x] Clean-room reproduction (fresh clone, no parent node_modules): the 6
      errors reproduced exactly; with the fix, tsc is clean, 66/66 tests
      pass, rig smoke passes, chromium + firefox zips build
- [x] PR #1 merged (bd24706); CI green on both the PR run and main
- [x] Maintainer: regenerate + commit `package-lock.json` (f68ee1c — now
      0.3.2, carries `@types/node`, extraneous entries gone); a clean-room
      `npm ci` confirms it is exactly in sync
- [ ] Optional: delete the merged `fix/ci-typecheck-node-types` branch

## Session 8 — 2026-12-16 — CI hardening + repo hygiene

The lockfile regen morning left three identical "Session 7" blocks in this
file (a flaky push, then the paste-in commands re-run twice), and `npm audit`
reported 2 critical + 1 moderate findings in the dev toolchain (tinypool,
@vitest/mocker — test-runner only, nothing ships in the extension zip).
This session cleans both up. The ci.yml hand-off then hit the D41 trap
twice more: a double-written `cache: npm` invalidated the workflow
(4af0cb4 → fixed by 8b2f277), and a double-paste of the new artifact
keys did it again (3a0f5b2 → fixed by 4905d79 — which also exposed that
upload-artifact v4 had been silently skipping the dot-dir `.output`).
Main is green again, with the zips verified on the run page.

| # | Decision | Why |
| --- | --- | --- |
| D38 | CI installs with `npm ci` instead of `npm install`, plus an npm cache on setup-node | The lockfile is now committed and in sync; `npm ci` refuses to run if package.json and the lockfile ever drift apart again, so another stale-lockfile failure cannot slip through CI silently. The cache cuts runner install time |
| D39 | WORKLOG deduplicated — Session 7 kept exactly once | The log is the product's memory; one decision, one row. A triple-pasted block from a flaky morning would erode trust in it |
| D40 | vitest 3.2.4 → ^5.1.2 (validated, maintainer push queued) | `npm audit`: tinypool ≤2.1.1 (2 critical: prototype-pollution → RCE gadgets) and @vitest/mocker ≤4.1.11 (moderate: path traversal) — dev-only exposure, fixed by vitest 5.1.2. Clean-room check: same 66/66 tests green, tsc clean, `npm audit` reports 0 findings |
| D41 | Never blindly re-run pasted commands after a pull/merge | Three strikes in one morning: a triple-pasted WORKLOG block, a double-written `cache: npm` that invalidated the workflow (4af0cb4), and a double-paste of the artifact keys (3a0f5b2) |
| D42 | CI uploads the zips with `include-hidden-files: true` + `if-no-files-found: error` | upload-artifact v4 skips dot-directories by default, so 8b2f277's green run silently shipped zero zips; the guardrail turns "no files matched" into a loud red failure — 4905d79's run uploaded a verified 749 KB artifact |
| D43 | `engines.node` raised `>=20.19` → `>=22.12` (README/CONTRIBUTING aligned) | vitest 5 (D40) needs `^22.12.0 || ^24.0.0 || >=26.0.0` and wxt 0.21 needs `>=22`; the old floor advertised a Node 20 that can no longer run the toolchain — CI has been on Node 22 all along |

### Session 8 checklist

- [x] Clean-room validation of the vitest 5.1.2 bump (66/66 tests, tsc
      clean, audit clean, wxt prepare unaffected)
- [x] PR #2: WORKLOG dedup + this session record (the automation's GitHub
      App token lacks the separate `workflows` permission, so it cannot
      commit `.github/workflows/*`; the CI file edit goes to the
      maintainer below)
- [x] Maintainer: 2-line CI edit in `.github/workflows/ci.yml` —
      `npm install` → `npm ci`, and `cache: npm` on setup-node; push
- [x] Maintainer: apply the vitest bump — `npm install -D vitest@^5.1.2`,
      then commit `package.json` + `package-lock.json` and push
- [x] Optional: delete the merged branches (`fix/ci-typecheck-node-types`,
      `chore/ci-hardening` once PR #2 merges)
- [x] Incident trail closed on main: 4af0cb4 (invalid workflow, 0 jobs) →
      8b2f277 (green, but artifacts silently skipped) → a3b152a (D41
      recorded) → 3a0f5b2 (invalid again) → 4905d79 (green: every step
      passes, 749 KB `unstall-<sha>` artifact confirmed on the run page)
- [x] Maintainer, optional: add an actionlint step to ci.yml — v1.7.12
      verified in a sandbox to flag today's two duplicate-key bugs with
      line-and-column messages while passing the current file clean
      (added by the maintainer in e40b8e7; verified in main's CI)

## Session 9 — 2026-12-17 — v0.3.3 — Chrome offline/reconnect field bug: root cause + fix

Field report (maintainer, Chrome): a download was going fine; the network
was cut on purpose; the download sat at 0 B/s (still `in_progress`),
either the connection returned, still 0 B/s, and eventually Chrome surfaced
"Failed — Network error". Unstall showed it saw the offline and the online
transitions (badge + popup heartbeat note) but did nothing to the download
at any point. Deep source analysis + web research (Chrome extension docs,
Chromium issue tracker, MDN) isolated five root causes — all fixed here.

**The real reason, in one paragraph:** while offline, the offline hold
(D12) correctly did nothing. After reconnect, the watchdog did kick
(pause+resume), but Chrome's re-request against a freshly reconnected but
still-warming route wedged → the item flipped to `interrupted` /
NETWORK_FAILED. From that moment the only rung that could ever finish the
job — restart — was unreachable: `experimentalRestart` defaults to off and
needs 4 prior attempts. Meanwhile the rung it did use, `resume()`, is
guaranteed to fail on non-resumable downloads — Chromium's own extension
API source rejects it with "DownloadItem.canResume must be true" — so the
ladder burned its budget on doomed resumes (invisible: console-only logs
in a SW that dies ~30 s later) and converged to give-up. Chrome itself has
never auto-resumed interrupted downloads (crbug 40298484, open since
2009) — which is exactly the job Unstall exists to do, and the v0.3.2
ladder structurally could not do it.

| # | Decision | Why |
| --- | --- | --- |
| D44 | `escalate` flag: a resume/kick that actually errored marks the download; the next decision goes to restart | Retrying a refused `resume()` is a dead loop; the error string is the ground truth that rung 1 is closed |
| D45 | `autoRestart` setting (default ON): restart automatically when a network-class interrupt has `canResume === false` or `escalate`; replacement downloads inherit the spent attempts (loop bound = give-up + circuit breaker); `experimentalRestart` keeps its old meaning for merely-stalled items | Chrome's own recovery for a non-resumable "Failed — Network error" is the Retry button — a fresh download. Without a reachable restart rung the mission is structurally impossible; with inheritance, restart loops converge like every other retry |
| D46 | Recovery sweep on the offline → online transition: persisted `net {online, offlineSince}` state + `amnesty()` resets attempts/backoff/escalate/givenUp for everything that stalled or failed during the outage (never user-paused items), plus `online`/`offline` SW event listeners as a fast path (alarm tick remains the reliable path when the SW was dormant) | The failures accumulated during OUR outage were not the hosts' fault; punishing them with earned backoff after reconnect is the watchdog fighting yesterday's war. First tick after reconnect now acts immediately |
| D47 | Diagnostic ring buffer (`unstall:diaglog`, 1000 entries, storage.local): SW starts, net transitions, sweeps, verdicts, ladder actions with verbatim API errors, delta translations; popup Diagnostics section with tail view + Copy report + Clear; entries never contain URLs or filenames (D16 extended to logs) | "It didn't do anything" was unanswerable in the field — the console of a dead SW is not evidence. Now the exact failing call, time and error (e.g. `DownloadItem.canResume must be true`) are on-device and copyable |
| D48 | Kick hardening: `lastActionAt` + 10-min kick-staleness rescue (a wedged wePaused no longer freezes a download as 'kick-in-flight' forever); in-memory `ourPauses` set + an immediate saveState after a kick so the paused/unpaused deltas of OUR kick can never be misattributed to the user (or reset our own attempt counter) | Two latent races found while fixing D45: a lost unpause event wedged the watchdog permanently, and the D18 user-pause attribution had a load/save window that could mislabel our own kick |

Also: `canResume` is now read from the DownloadItem (Chrome + Firefox
expose it) and feeds the decision directly — doomed resumes are skipped
the moment the browser says resumption is impossible. Config guardrail:
`autoRestart` only turns off on an explicit `false` (corrupted/missing
values repair to ON).

### Session 9 checklist

- [x] Root-cause analysis: full source read + Chrome/Chromium/MDN research
      (resume() semantics, canResume, NETWORK_FAILED behavior, crbug
      40298484, M140 resume security fix 436887350 as a watch item — verbatim
      error strings now land in the diaglog if it ever bites)
- [x] R1 — recovery sweep (D46): net transition detection + amnesty +
      online/offline listeners + tick-based fallback
- [x] R2 — mission-completing ladder (D44/D45): canResume-aware decisions,
      escalate-on-error, autoRestart default, attempt inheritance
- [x] Diagnostics (D47): ring buffer + popup tail/Copy/Clear + report
      renderer (PII-free, unit-tested)
- [x] Kick hardening (D48): staleness rescue + ourPauses race guard
- [x] Options page: "Restart downloads that can't resume" toggle (EN/FR)
- [x] 78 unit tests (was 66): canResume paths, escalate, kick-stale,
      amnesty, diaglog ring + report, autoRestart guardrails
- [x] tsc clean, chromium + firefox builds green
- [ ] Maintainer: review + merge PR, tag v0.3.3, upload to AMO/CWS as planned

## Session 10 — 2026-12-17 — v0.3.4 — the v0.3.3 field log: interrupt events were spectators

The maintainer ran the same offline/reconnect test on v0.3.3 and shipped
the diagnostics report (D47 proving its worth on its first day out).
The log corrects Session 9's narrative: the watchdog never acted at all —
`actions=0/0/0`, no kick, no resume, nothing. The exact timeline:

```
18:58:33  net.offline                (download still in_progress at 0 B/s)
18:59:33  net.online  wasOfflineMs=60006
18:59:33  sweep.begin relevant=1 → sweep.amnesty canResume=false
          (still in_progress — Chrome hadn't given up yet)
18:59:44  dl.interrupted canResume=true cls=recoverable reason=NETWORK_FAILED
          ← the extension SAW the death — and only logged it
19:00:33  tick relevant=0            (item gone from the tracked/relevant
19:01:47  dl.interrupted again       set — silently: erased/canceled paths
                                     had no diag entries at all)
19:06:31  test 2: net.offline + dl.interrupted in the same second (944)
19:07:33  net.online → sweep.begin relevant=0
          ← an interrupted download invisible to the sweep forever
```

**The real reason, in one paragraph:** v0.3.3 treated the interrupt EVENT
as a spectator and bet everything on the next tick's `decide()` acting on
the interrupted item. That bet loses three ways in the field. (1) Chrome
flipped the download to interrupted 11 s AFTER the reconnect sweep — the
next regular tick was up to a minute out, and in the log the item left
the tracked set before any tick could act on it. (2) The sweep's relevant
set only contained what the tick searches returned at that one instant —
an interrupted item with missing bookkeeping (state race, SW-death gap,
user cleanup mid-test) was invisible to every recovery path, because
untracked interrupted downloads were filtered out by design. (3) The
`dl.interrupted` handler, the one place that saw the death the moment it
happened with `canResume=true` on the item, reset two bookkeeping fields
and returned — a log line where a rescue belonged.

| # | Decision | Why |
| --- | --- | --- |
| D49 | The interrupt event IS the trigger: `interruptVerdict()` (pure, tested — offline hold, budget, backoff, circuit breaker, D18) decides on the spot, and `applyVerdict()` — the tick's act-case extracted verbatim — executes it. Event-driven and tick-driven attempts are now indistinguishable in rails, stats and the diag log; the tick becomes the safety net, not the only actor | The field log's fatal gap: 18:59:44 had `canResume=true cls=recoverable` — a resume at that moment was the rescue; the handler only logged it. Latency budget collapses from "next tick (≤60 s, if the item survives in the tracked set)" to "the event itself" |
| D50 | Adoption: an untracked interrupted download is picked up (seeded + `dl.adopted` diag) if its reason is recoverable AND its `startTime` is within 24 h (ADOPT_STARTED_WITHIN_MS) | Test 2's `sweep.begin relevant=0` — a dead download with no bookkeeping was invisible forever. 24 h matches the product promise ("finish overnight") without resurrecting ancient history; user cancels and fatal reasons are classified out |
| D51 | All state mutations (tick, onCreated, onErased, every delta branch) run through one serialized job queue (`enqueueStateJob`) | The log shows a boot tick, a net transition and an interrupt delta in the same second — concurrent load→mutate→save cycles on the whole state object are last-writer-wins. One promise chain, no lost writes, no interleaving |
| D52 | Diagnostics cover every exit path: ticks log their `tick` entry even on the offline/paused early returns (they were invisible — 18:58:33 and 19:06:31 have no tick lines in the log); `dl.erased`, `dl.user-canceled`, `dl.adopted`, `interrupt-held-offline` are first-class events | The 19:00–19:02 window of the log was unexplainable because user cleanup and state changes were silent. Next field report must be answerable end-to-end |
| D53 | Interrupted tracked downloads appear in the popup attention list and the toolbar badge immediately (status: stalled → recovering → given-up), with no stall-window wait; `collectStalled` treats dead as the loudest form of "needs attention" | The popup showed 0/0/0/0 while a download lay dead for minutes — the user literally could not see that the watchdog knew. Now the UI narrates the recovery as it happens |

Also fixed in passing: `statusReport`/`refreshBadge` sampled only
`in_progress` items, so even tracked interrupted downloads were absent
from badge and popup (same blind spot, display side).

### Session 10 checklist

- [x] Field-log timeline forensics: every dead zone mapped to a line of code
- [x] D49 — event-driven acting: `interruptVerdict` + shared `applyVerdict`,
      wired into the `dl.interrupted` handler with the offline hold intact
- [x] D50 — adoption: `startedAt` in the view, 24-h window, `dl.adopted` diag
- [x] D51 — serialized state jobs across tick + all event handlers
- [x] D52 — diag on every exit path + erased/user-canceled/adopted/held-offline
- [x] D53 — interrupted items in popup + badge via `collectStalled`
- [x] 94 unit tests (was 78): the exact 18:59:44 / 19:06:31 field-log moments
      pinned as regression cases, adoption matrix, attention-list semantics
- [x] tsc clean, chromium + firefox builds green
- [ ] Maintainer: retest the offline/reconnect scenario on v0.3.4 — the
      diag log should now show `dl.act`/`dl.adopted`/`dl.recovered` instead
      of the silent 0/0/0

## Session 11 — 2026-12-17 — v0.3.5: the amnesia chain

Trigger: the maintainer's v0.3.4 field retest FAILED at 09:04:59 — the
exact regression Session 10 was built to prevent. Timeline: a 3.5 GB
download interrupted at 09:04:28 (NETWORK_FAILED, canResume=true), a
net.online sweep ran at 09:04:33 with relevant=0 (blind), and by
09:04:59 the download's bookkeeping was GONE — pruned by a single
snapshot miss — while `search({id})` still found it at 09:04:28+11s.

Root cause chain: the tick's two state-filtered searches under-reported
at the worst moment (A1/A2), `pruneMissing` deleted on one miss (C1/C2),
the sweep only looked at the (empty) filtered set (C3), completions were
never observed (C4), no wake alarm was armed while holding offline (C6),
and property-only deltas left no trace, so the 09:01:30 wake stayed
unexplained (C10). Fix plan: F1–F6 (audit doc, unstall-audit-and-fix-plan.md)
after cross-checking 15 externally-suggested causes against the docs and
this codebase — 7 real-and-new, 2 already mitigated, 2 overstated, 2
false, 1 not applicable (our listeners are synchronous).

| # | Decision | Why |
| --- | --- | --- |
| D54 | ONE unfiltered snapshot per cycle: `search({limit: 0, orderBy: ['-startTime']})`, all state classification client-side in `filterRelevant` (tick + popup path) | The state-filtered searches are the failure's root: a filtered query that under-reports hides exactly the item we need, and two queries double the race window. An unfiltered, explicitly-ordered query is the only observation that cannot lie by omission; `search({id})` remains the verified fallback |
| D55 | Forgetting is a two-key protocol (`reconcileMissing`): a tracked id needs PRUNE_AFTER_MISS_TICKS=3 consecutive snapshot misses AND a failed by-ID probe before its bookkeeping is dropped; probe hits rejoin the same tick's relevant set | A single miss caused permanent amnesia at 09:04:59 while the probe provably still found the item. Cheap to be wrong the other way: one extra tick of memory for a truly-gone download |
| D56 | The net.online sweep probes every tracked id by ID and merges findings into relevant before the amnesty pass (F3) | The 09:04:33 sweep saw relevant=0 and did nothing while a by-ID search worked. The sweep must trust the call that keeps working when the list query doesn't |
| D57 | Completions are observed and credited: the snapshot's `complete` items reconcile against tracked ids (`dl.complete`, recovered stat, circuit recovery) | Old sample never included 'complete' — a finished download was silently pruned, no credit, no log. The ladder's win was invisible in stats |
| D58 | Offline hold now arms a ~30 s wake-alarm chain while anything is tracked (tick hold + interrupt fast path) | net-online events do not wake a dormant MV3 worker; the reconnect gap was the full regular-tick period (≤60 s). 30 s is Chrome's alarm floor — and the chain stops itself when nothing is tracked |
| D59 | Diagnostics now answer "what did the SW see": every delta logs id+changed keys (`dl.delta`), every tick logs raw snapshot counts (`tick.sample`) | The 09:01:30 wake stayed unexplained because property-only deltas fell through silently. The next field log must separate under-report (ip+int < tracked) from state flicker from a lost event — before v0.3.6 heuristics get built on guesses |

Also in this session (code review of the external AI suggestions,
folded into the v0.3.6 plan): finalUrl restart alternation must skip an
empty or identical finalUrl; the sleep/wake clock clamp must use a
threshold ≤ the stall window (90 s), not 2.5× the tick interval — any
gap big enough to fake a stall must be treated as a jump.

### Session 11 checklist

- [x] F1 — single snapshot in tick() + sampleRelevant() (A1/A2/C8/C9)
- [x] F2 — reconcileMissing forget protocol + dl.forgot/dl.probe-found (C1/C2/A4)
- [x] F3 — sweep-by-ID probes before amnesty (C3/A5)
- [x] F4 — completion observation + recovered credit (C4)
- [x] F5 — offline wake-alarm chain (C6/B4)
- [x] F6 — dl.delta trace + tick.sample counts (C10)
- [x] 103 unit tests (was 94): forget-protocol matrix, full-snapshot
      classification, updated state-sync regression
- [x] tsc clean, chromium + firefox builds green, version 0.3.5
- [ ] Maintainer: retest the offline/reconnect scenario on v0.3.5 — the
      log should now show `tick.sample` with ip/int counts, `dl.act` on
      the sweep or the interrupt fast path, and (if a search miss ever
      happens) `dl.probe-found` rescuing it

## Session 12 — 2026-12-17 — v0.3.6: the audited guards (F7–F13)

Milestone 2 of the fix plan (unstall-audit-and-fix-plan.md, Part B).
v0.3.5 made the watchdog remember; v0.3.6 makes it wise: it now knows
which downloads it must NOT touch (Safe Browsing holds, renderer-scoped
URLs, policy blocks), which URL a restart should try, when a restart is
saving an error page instead of the file, and that a just-reconnected or
just-woken network needs a moment before it is kicked. Every guard came
out of the cross-checked AI Mode audit (7 real-and-new causes) plus the
review round 2 addendum (finalUrl dedup, CLOCK_JUMP ≤ STALL invariant).

| # | Decision | Why |
| --- | --- | --- |
| D60 | Danger gate (F7): `danger` is mapped in toView; acts require danger ∈ {safe, accepted, allowlistedByPolicy}; danger-held items surface as needs-user (badge red + popup pill "needs your OK") and are never auto-accepted | Chrome holds danger-flagged downloads for a USER decision; our stall detector would eventually "fix" a held download by kicking it, and auto-acceptDanger is a security anti-pattern. allowlistedByPolicy is treated like accepted (an enterprise decision was made). Enum values verified against the chrome.downloads reference |
| D61 | Restart URL ladder (F8): attempt N restarts from `url`, attempt N+1 from `finalUrl` — but the finalUrl rung exists only when `finalUrl && finalUrl !== url` (review round 2's guard, verbatim) | Extension-initiated downloads lose the page's cookies/Referer, so one rung 403s or returns HTML while the other works. A download interrupted before following any redirect reports finalUrl === url (Chrome) or empty — alternating there would burn an identical attempt |
| D62 | HTML canary (F8): a restart heir that turns out `mime: text/html`/`.html` while the original was not HTML → cancel the heir, `dl.canary`, advance ONCE to the alternate URL rung, then hands-off; grace and canary context persist on the tracked record (`heir` block) | Those bytes are a login/error page, not the file. The one-shot bound (canaryCount) keeps the recovery from looping; URLs are read from the live item only, never persisted (D16) |
| D63 | Scheme guard (F9): `blob:`/`data:`/`filesystem:` interrupted downloads are hands-off (reason surfaced: "page-tied"), and the restart rung refuses opaque URLs BEFORE cancelling | A renderer-scoped URL cannot be re-created by the SW's download() — restarts are structurally impossible; refusing before cancel() guarantees a routing mistake can never destroy a download we cannot replace |
| D64 | Reconnect settle (F10): net.online sets `onlineSince`; the sweep tick sleeps out the remainder of RECONNECT_SETTLE_MS (2 s, in-SW) before acting; NETWORK_* interrupts in the window (or before the transition is observed) hold via `net.settle-hold` + the 30 s wake chain; unflagged `paused:true` deltas in the window log `dl.paused-caution` but do not set pausedByUser | The field logs show failures seconds after reconnect — DHCP/DNS/captive-portal settling makes instant acts burn budget on NETWORK_CHANGED. The pause caution is C7/D18: the browser itself may pause during a transition |
| D65 | Clock-jump clamp (F11): `applyClockJump` — gap = now − lastTickAt > clockJumpMs(stallAfterSec) ⇒ log `clock.jump`, rebase lastProgressAt for no-progress items; a jump counts as unsettled for the settle gate. Threshold = max(stallMs, tick+jitter) — the invariant CLOCK_JUMP ≤ STALL, not 2.5× tick | The audit's short-lid-close hole: 120 s asleep > 90 s stall window → false kick on wake. Review round 2's own example defeats its 2.5× number; the invariant is the correct form. The floor keeps a normal 60 s cadence from looking like a jump; "skip the pending sweep once" was folded into the settle hold instead — skipping the sweep entirely would strand the D46 amnesty |
| D66 | Policy class (F12): classifyInterrupt gains 'policy' — SERVER_FORBIDDEN on a restart heir, plus FILE_VIRUS_INFECTED / FILE_BLOCKED / FILE_SECURITY_CHECK_FAILED always. Forbidden heirs get POLICY_ATTEMPT_CAP=2 (the url+finalUrl rungs; one probe after the first 403); security blocks get 0 — hands-off immediately, surfaced as needs-user, no give-up stat, no circuit | Spending 8 attempts on a policy refusal is wrong (D2/A12); restarting a virus-blocked file is the wrong direction for a security tool. Enum verified against the docs (FILE_BLOCKED, not FILE_BLOCKED_BY_POLICY) |
| D67 | Heir grace (F13): restart heirs are exempt from stall-kicks until first progress byte or HEIR_GRACE_MS (5 min); erased heirs (dismissed Save-As picker) forget cleanly including the in-memory restartHeirs entry | E7: with "Ask where to save each file" on, an heir sits at 0 B/s in the picker — a kick there cannot help and a failed kick escalates into cancel-then-re-picker loops. Badge turns red for needs-user (F7/F9/F12) — a user decision is as urgent as a give-up |

Also: `heir` {seededAt, rung, wasHtml, canaryCount} + `handsOff` on
TrackedDownload, `onlineSince` on net, `lastTickAt` on state — all
optional, no STATE_VERSION bump (old stores load unchanged). Chrome enum
values (danger/InterruptReason) verified live against the developer docs
before writing the classifier.

### Session 12 checklist

- [x] F7 — danger gate: toView mapping, decide() gate, needs-user surfacing, dl.danger delta log
- [x] F8 — finalUrl/mime mapping, restart URL ladder + dedup guard, HTML canary with one-shot advance
- [x] F9 — scheme guard in decide() + belt-and-braces refusal in the restart rung
- [x] F10 — settle sleep on the sweep tick, settle-hold on the interrupt fast path, pause-delta caution
- [x] F11 — applyClockJump rebase + clock.jump log, threshold ≤ stall window
- [x] F12 — policy class, probe caps, needs-user reason
- [x] F13 — heir grace window, clean erase of heirs, popup reason pills (EN/FR)
- [x] 139 unit tests (was 103): +36 for the seven guards
- [x] tsc clean, chromium + firefox builds green, version 0.3.6
- [ ] Maintainer: field drills per the plan — danger-hold test URL, blob:
      download, lid-close mid-download, public-Wi-Fi captive portal, plus
      the v0.3.5 offline/reconnect retest if not yet done

## Session 13 — 2026-12-18 — v0.4.0: hardening, verification, UX (F14–F21)

Milestone 3 of the fix plan (unstall-audit-and-fix-plan.md, Part B —
committed as docs/failure-cause-audit.md this session). v0.3.5 made the
watchdog remember; v0.3.6 made it wise; v0.4.0 makes it durable and
legible: bookkeeping that survives verification (fingerprint, boot
reconciliation), diagnostics that survive the worker (immediate flushes,
the resume probe), and states a human can read at a glance (guidance
hints, picker narration, private-window awareness, the stale-heartbeat
warning).

| # | Decision | Why |
| --- | --- | --- |
| D68 | Composite fingerprint (F14): seedTrack records `fp {startedAt, totalBytes}` (host already on the record — no URL, D16); `fingerprintMatches` (absent fp or absent startTime fails open; host + startTime exact; totalBytes wildcard when either side is unknown/≤0); the seed loop, the forget protocol's probe and the sweep's probe all validate and re-seed on mismatch (`dl.fingerprint-reseed`) | The plan's invariant #1 — the docs' "ids are persistent across sessions" is a promise, not a proof; validation costs nothing and converts the assumption into a verified fact. Wildcards matter: a chunked download legitimately learns its size only after headers arrive — that must never read as a different download |
| D69 | Storage hygiene + staleness warning (F15): info/warn/error diag entries flush immediately (in-flight chain — concurrent flushes share one promise, never interleaving read-merge-write cycles that would double-count; debug entries keep the 500 ms coalesce); saveState/writeHeartbeat are try/catch-guarded; `isHeartbeatStale` (5 missed regular ticks) surfaces in the popup as a warning line | The audit's Round1#4 residual was exactly the 500 ms window — entries logged within it vanished with a dying SW, and the important events were the point of the recorder. B3: a suspended-and-not-restarted SW leaves the heartbeat frozen while the user believes downloads are watched — silence must be visible |
| D70 | The A8 field test kit (F16): `unstall:probe-resume` message — picks a target (`pickProbeTarget`: oldest tracked interrupted, else oldest interrupted), attempts a real `resume()`, logs and answers with the VERBATIM error string; popup "Probe resume" button renders it. Purely diagnostic: no attempt counting, no state mutation | The escalation tuning (D44/D45) rests on what resume() actually refuses on THIS browser/Chromium build; 436887350 and the enterprise-docs note change scope over time. One click replaces speculation with the ground-truth string, on-device |
| D71 | Needs-user guidance (F17): every needs-user state (danger/scheme/policy) gains a one-line hint — what happened, what Unstall did, what you can do; in-grace heirs surface as `picker-pending` ("starting…") instead of a misleading "stalled" pill; the badge and the needsAttention count both exclude picker-pending (D29 preserved: the two views still share collectStalled, they just agree that narration is not attention) | A pill says WHAT, not WHAT TO DO — the audit's E-layer point was that "blocked" without a next step is a dead end for the user. And a deliberate wait (picker open) shown in red would teach people to distrust the badge |
| D72 | Incognito/profile awareness (F18): `incognito` mapped in toView, a "private" pill on affected items, and a profile line from feature-detected `extension.isAllowedIncognitoAccess` (undefined stays undefined — never a guess) | E1/E2: a private-window download only exists while that window does, and is only watched at all if the extension is allowed there — both facts belong on screen, not in a footnote |
| D73 | Boot reconciliation pass (F19): `planBootReconcile` (pure) walks persisted `wePaused` records, clears the flag, and returns the ids still paused in the browser — the boot tick resumes them immediately; the same pass asserts all four listeners are attached and re-attaches + `boot.listeners` diag if not | The SW boot is the one moment we KNOW a half-finished kick's resume was lost — D48's rescue would otherwise wait out the full 10 min. The listener assert is the free regression guard for the audit's Round1#3 class: registration is synchronous today, and a refactor that breaks it should fail loudly, not drop events |
| D74 | Adoption freshness by failure time (F20): toView maps `endTime`; the 24 h adoption window anchors on `endedAt ?? startedAt` | C5: a 30-h marathon download that died an hour ago deserves the ladder; the old startedAt anchor read it as ancient history. startTime stays the backstop because endTime is unreported while a download is live |
| D75 | Docs (F21): CHANGELOG.md created (per-fix, from v0.2.0 to v0.4.0); the 2026-12-17 audit committed as docs/failure-cause-audit.md with status notes; README + design.md updated for the v0.4.0 user-facing surface | The plan's closing item. The audit lived only in conversation artifacts — the repo is the product's memory (D39); a cause-to-fix coverage table that only exists off-repo cannot guide the next field log |

### Session 13 checklist

- [x] F14 — composite fingerprint: seed-time capture, matcher, validation at
      all three probe sites (tick/sweep/reconcile), re-seed + diag
- [x] F15 — immediate flush for info+ (chained, no double-count), guarded
      writes, stale-heartbeat warning in the popup
- [x] F16 — probe-resume bridge + popup button + verbatim error surfaced
- [x] F17 — needs-user hints (EN/FR), picker-pending narration, badge/count
      exclusion
- [x] F18 — incognito mapping, private pill, profile line
- [x] F19 — boot reconciliation (wedged kicks) + listener assertion
- [x] F20 — endTime mapping + adoption anchored on failure time
- [x] F21 — CHANGELOG.md, docs/failure-cause-audit.md, README, design.md
- [x] 174 unit tests (was 139): fingerprint matrix, mismatch re-seed, boot
      reconcile, immediate flush, probe targeting, picker-pending badge,
      endTime adoption, incognito passthrough, stale heartbeat, guarded writes
- [x] tsc clean, chromium + firefox builds green, version 0.4.0
- [ ] Maintainer: field drills per the plan — the resume probe on a real
      NETWORK_FAILED download, the popup walkthrough for each needs-user
      state, an incognito-window download, plus any v0.3.5/v0.3.6 drills
      not yet done (offline/reconnect, lid-close mid-download)

## Session 14 — 2026-12-18 — v0.4.1: the field-findings patch

The maintainer ran the v0.4.0 field drills for real (Session 13's open
item): a 400 MB-class download from `213-133-102-104.top` taken through
an overnight pause, a wake-from-sleep, a user resume, a second network
cut and reconnect — and this time the AUTOMATIC act path fired end to
end: `sweep → amnesty → settle → kick 1 → kick 2 → retry-take →
recovered` (two kicks, 383.3 MB and 393.7 MB recovered, attempts=0,
givenUp=0; every interval in the 699-entry log recomputed and consistent
with the design — settle 2 s, 90 s stall maturity, 30 s alarm floor).
The one thing the first capture could not prove (the auto-recovery act)
is now proven. v0.4.1 closes the four findings that capture surfaced.

| # | Decision | Why |
| --- | --- | --- |
| D76 | Offline-hold contract made structural (finding 1): `NOTE_OFFLINE_HOLD` in constants, written by the background's offline branch and consumed by a new pure predicate `isOfflineHold(beat)`; popup shows the amber dot + `statusOffline` line (reworded: "Downloads resume automatically once the browser reports the network back"); `tests/contract.test.ts` pins the literal, the predicate (including that the v0.4.0 drift string `'offline'` never matches) and the writeHeartbeat→readHeartbeat round trip; stale beats beat the hold line (a wedged watchdog that last said "holding" surfaces as wedged) | The single biggest contributor to the field confusion was UI that said "everything is normal" while the watchdog correctly held. Two string literals in two files is not a contract — one exported constant plus a shared, unit-tested predicate is. The staleness order matters: silence is a worse finding than a hold |
| D77 | Diaglog atomic swap (finding 2): `doFlush` swaps the buffer out synchronously BEFORE the first await (`pending = buffer; buffer = []`), tracks it in `inFlight` (visible to `getDiagEntries` so reports captured mid-write show the newest lines), restores to the FRONT of the buffer on write failure, and `flushDiag`'s returned promise drains entries pushed during a write ('failed' breaks the loop — no spin against a failing store); `clearDiagLog` awaits the in-flight write before removing | The recorder's core promise (F6: every delta leaves a trace) broke exactly when a slow machine made traces matter — `sweep.begin`/`net.settle` vanished behind a `buffer = []` that ran after the await. The race was intermittent (it did NOT recur in the second capture), which is the argument for the regression test with a deliberately slow storage stub: intermittent races need deterministic proofs |
| D78 | Probe target newest-first (finding 3): `pickProbeTarget` sorts `startedAt` descending in both tiers (tracked first, then any interrupted) | The first field press hit ancient #383 (weeks dead) instead of the seconds-old #948 the user was watching, and returned Chromium's refusal about a file they had never seen. Newest-first is what a human pressing "Probe resume" means |
| D79 | Guidance completion (finding 4): `hintPausedByYou` (EN/FR) under every *paused by you* item — hands-off is kept (D5), the hint says how to undo it; the profile line reworded to be explicitly extension-scoped ("Unstall is not enabled in private windows — downloads started there are not covered. Enable …") and relocated to the popup footer next to the other extension-level facts | A 10-hour freeze with zero in-UI guidance about the undo is the exact E-layer failure the audit flagged for other states. The profile line at the top of the popup read as a statement about the CURRENT download; it is coverage scoping for the whole extension, and now it sits (and reads) like one |

### Session 14 checklist

- [x] Field record verified: every interval in the 699-entry v0.4.0 log
      recomputed (scripts/verify_v041_field.py methodology); the
      auto-recovery act path is proven in the field
- [x] Finding 1 — NOTE_OFFLINE_HOLD + isOfflineHold + amber dot +
      statusOffline reword (EN/FR) + contract tests
- [x] Finding 2 — atomic buffer swap + inFlight visibility + failure
      restore + drain + clear-waits-for-write + 4 regression tests
      (slow-write lost-update, failure restore, mid-write read, clean
      clear)
- [x] Finding 3 — pickProbeTarget newest-first (both tiers), tests updated
- [x] Finding 4 — hintPausedByYou + profile line reworded and moved to the
      footer, EN/FR parity
- [x] 181 unit tests (was 174); tsc clean; chromium + firefox builds
      green; version 0.4.1
- [x] CHANGELOG (0.4.1), README (offline line, paused-by-you hint, footer
      profile line, status narrative)
- [ ] Maintainer: tag v0.4.1 + GitHub release, reload the extension from
      the v0.4.1 zip, one offline drill to see the amber line, then the
      store uploads (AMO new version, Edge Add-ons) per
      docs/amo-submission.md

## Session 15 — 2026-12-18 — v0.4.2: the deep-verification patch

An independent end-to-end audit of the repository at v0.4.1 (fresh clone,
npm ci → 181/181 tests → tsc → both builds → both zips, entry-by-entry
packaging inspection, release-asset diff against the fresh build,
repo-wide hygiene scans, and a line-by-line read of all 17 core modules,
3 entrypoints and 14 test suites). Every published claim reproduced
exactly; the AMO packaging lesson verified fixed; the v0.4.1 release
zips verified content-identical to a fresh build. One latent defect
surfaced — proven with a deterministic reproduction against the real
seedTrack/fingerprintMatches before any fix was written — plus two
stale branch refs from squash merges (deleted; content fully landed on
main). v0.4.2 closes the defect. The F-2/F-3 observations (popup counter
cosmetics, theoretical stats-shape hardening, WORKLOG inside the sources
zip) were audited and deliberately left: not user-relevant, not worth
the churn.

| # | Decision | Why |
| --- | --- | --- |
| D80 | Canary heirs are seeded fingerprint-less: `heirSeed(newId, cancelled)` in state.ts builds the replacement's seed view with `startedAt: undefined`, and handleCanary seeds through it. The pre-fix seed spread the CANCELLED heir, so seedTrack captured its startTime as the new download's fingerprint — and since every download owns its startTime, the next tick's F14 validation always rejected Unstall's own replacement (mismatch → delete → re-seed), dropping the heir block: the F13 grace anchor, the inherited attempts, and the F8 one-canary-per-chain budget. If the alternate URL also served HTML, no canary could fire again and the page completed as the saved file; a misleading `dl.fingerprint-reseed` warning polluted the flight recorder after every successful canary recovery | The audit's suggested one-line fix, promoted to a named pure function so the decision is testable and greppable. Chosen over re-fetching the live item via `api.search({ id: newId })` (the seedIfNew pattern): a just-created download may report totalBytes 0/-1 before headers arrive, so a fetched fingerprint can itself mismatch one tick later; absent-fingerprint is F14's own documented fail-open case, and the heir's survival is exactly what F-1 is about. The ordinary restart path was never affected — onCreated seeds from the live view |

### Session 15 checklist

- [x] Deep verification of v0.4.1 reproduced: 181/181 tests, tsc clean,
      both builds green, manifest at zip root, release zips
      content-identical to fresh build, locales 61/61, no secrets or
      debug leftovers
- [x] F-1 repro written FIRST against the real modules (heir context
      dropped one tick after a canary recovery: fingerprintMismatch →
      re-seed → canaryCount/attempts/rung gone), then removed from the
      tree after the fix — the repro belongs in the regression suite,
      not the repo twice
- [x] D80 — heirSeed (fingerprint-less canary seed) + 3 regression
      tests: the seed carries no fingerprint; the heir record survives
      the next tick's F14 validation with heir block, canary count and
      inherited attempts intact; the pre-fix spread-seed shape is pinned
      as the counter-example
- [x] F-2 — stale squash-merge branches deleted on GitHub
      (chore/amo-packaging-and-hygiene, fix/chrome-offline-recovery;
      both fully landed on main)
- [x] 184 unit tests (was 181); tsc clean; chromium + firefox builds
      green; version 0.4.2
- [x] CHANGELOG (0.4.2), README version narrative, design.md module map
      (heirSeed, 184 tests)
- [ ] Maintainer: tag v0.4.2, then the AMO upload of the v0.4.2 zips
      per docs/amo-submission.md (the corrected v0.4.1 zips remain valid
      — a failed validation creates nothing on AMO, so 0.4.1 was never
      consumed; uploading 0.4.2 as the first listing version is equally
      fine)

## Session 16 — 2026-12-21 — v0.5.0: reliability hardening (improvements engagement, plan items I-4/I-6/I-9/I-17)

Context: the improvements engagement (deep audit of the AI Mode
"Software Projects People Need" conversation — evidence and plan live in
the workspace's `download/improvements/`) re-verified every claim of the
32-row AI audit against this codebase, MDN browser-compat-data and the
cited bug trackers, then planned v0.5.0 around the verified gaps only.

- [x] I-6 — stuck-false navigator.onLine guard: OFFLINE_SUSPECT_MS
      (10 min) + applyNetSuspect() (pure, state.ts) + suspect-aware
      offline-hold and interrupt fast path + NOTE_OFFLINE_SUSPECT popup
      line, contract-tested exactly like the v0.4.1 offline-hold pair.
      Evidence: Chromium 338514113, 586850604, SO 47457357.
- [x] I-17 — Firefox 0-byte kick guard: actionFor() skips the kick for
      0 B stalled downloads when isFirefox (restart instead when a
      restart rung is enabled; the kick stays when restarts are off — it
      is the only rung left). Evidence: apollo-download-manager #408.
- [x] I-4 — Firefox Referer-preserving restarts: buildRestartOptions()
      adds `headers:[{name:'Referer', value:item.referrer}]` on Firefox
      builds only (MDN: Firefox 70+ allows it; Chrome's XHR allow-list
      forbids it). The nameless-retry fallback keeps the context — only
      the filename is dropped.
- [x] I-9 — Firefox incognito-preserving restarts: `incognito:true`
      when item.incognito && isAllowedIncognitoAccess() (re-checked per
      restart, because the user can flip the toggle mid-session; failing
      closed falls back to the normal context). isFirefoxRuntime() keys
      off the manifest's browser_specific_settings — a build-time fact.
- [x] Tests 207 (was 185): +4 detector (I-17), +7 ladder (I-4/I-9),
      +5 state (I-6), +3 heartbeat (I-6), +3 contract (the new note
      pin). tsc clean; rig smoke green; both zips build.
- [x] CHANGELOG (0.5.0), README (restart context, suspect line, safety
      rails), package.json 0.5.0
- [x] Maintainer: merged as #11 (squash `3597a4b`) and tag `v0.5.0`
      placed on the squash commit — the F-002 lesson held.

## Session 17 — 2026-12-21 — v0.6.0: diagnostics & trust (improvements engagement, plan items I-1/I-2/I-3/I-7)

Context: the improvements engagement's v0.6.0 milestone (evidence and
plan: the engagement's LEDGER/WORKLOG in the workspace's
download/improvements/). Four items, zero new permissions, zero new
logging or storage:

- [x] I-1 — plain-English InterruptReason: core/reasons.ts (reasonKey,
      a closed map over Chrome's documented enum; Firefox uses the same
      names in `error`) + 20 reason strings per locale + display in the
      attention hint line and the diag lists. The copyable report and
      the file exports keep raw codes — diffable by design.
      reasons.test.ts pins the map to both locale files (the i18n
      key-usage scan cannot see runtime-selected keys).
- [x] I-2 — per-download timeline: ▸ toggle per attention item expands
      that download's history from the existing diag ring (filter on
      entry.data.id; the expansion state survives the 5 s re-render).
- [x] I-3 — report export: "Save .json" / "Save .md" (blob →
      downloads.download, redacted content unchanged); the watchdog
      exempts its own file — isOwnDownload(): byExtensionId ===
      runtime.id on Chrome (the M-3-correct initiator semantics) or the
      reserved 'unstall-diagnostics-' filename prefix (Firefox never
      reports byExtensionId). diagMarkdown() is pure + tested.
- [x] I-7 — recovery hints: (a) SERVER_FORBIDDEN + known referrer → the
      attention item carries the referrer (in-memory only, D16) and the
      popup renders an "Open the page that started it" action
      (tabs.create, no permission); (b) USER_CANCELED within
      INSTANT_CANCEL_MS (300 ms) of the download's start, excluding our
      own restarts (heir bookkeeping — cross-browser, unlike the
      Chrome-only byExtensionId signal), logged as dl.instant-cancel
      with a popup hint phrased as help, never an accusation.
- [x] StalledItem gained interruptReason + referrer (in-memory only);
      the sampler carries byExtensionId (Chrome initiator passthrough).
- [x] Tests 218 (was 207): +3 reasons, +2 sampler, +4 status, +2
      diaglog. tsc clean; rig smoke green; zips build at 0.6.0.
- [x] CHANGELOG (0.6.0), README (diagnostics narrative + status
      section), package.json 0.6.0.
- [x] Maintainer: merged as #12 (squash `b9c9fa4`) and tag `v0.6.0`
      placed on the squash commit — the F-002 lesson held again.

## Session 18 — 2026-12-21 — v0.7.0: power-user escape hatches (improvements engagement, plan items I-8/I-10/I-11/I-5b)

Context: the improvements engagement's v0.7.0 milestone (evidence and
plan: the engagement's LEDGER/WORKLOG in the workspace's
download/improvements/). Four items, zero new permissions, privacy model
unchanged:

- [x] I-8 — CLI escape hatch: core/cli.ts (curlCommand/aria2Command,
      POSIX-quoted, pure + tested); StalledItem carries the URL for
      plain http(s) links only (blob:/data:/filesystem: never — F9);
      popup shows Copy cURL / Copy aria2c on stalled, given-up and
      needs-user items, clipboard-only on the user's click, with the
      "public/direct links work best" caveat.
- [x] I-11 — auto-restart size cap (default 500 MB, 0 disables): the
      detector guards BOTH restart paths (interrupted+canResume=false
      and the stalled-side restart rungs: escalate / experimental /
      Firefox-0-byte) → hands-off 'size'; the popup surfaces a manual
      "Restart from 0%" button whose click runs the exact ladder rails
      via the unstall:force-restart message (applyVerdict — budget,
      heir bookkeeping, stats, diag; one deliberate override per click).
- [x] I-10 — zombie-trickle floor (opt-in, default 0=off): a rolling
      rate anchor (rateWindowAt/rateWindowBytes on TrackedDownload);
      decide() judges a matured 60 s window against the floor — sub-floor
      POSITIVE progress on a ≥5 MB file is a stall verdict with the
      standard rails. The anchor stays FROZEN while a trickle verdict
      acts, so the crawl itself never resets the attempt budget
      (D12's reset only fires on healthy progress). Unknown totals fall
      back to bytesReceived; byte regression invalidates the window.
- [x] I-5b — five chaos rig modes: ratelimit (429 + Retry-After),
      noranges ('Accept-Ranges: none', honest no-resume), heir403
      (second request to the same URL → 403 — the F8 canary scenario
      end to end), killAt (mid-body socket reset → NETWORK_FAILED), plus
      the 5 KB/s zombie-trickle preset. rig-smoke grew from 7 to 12
      checks, every mode's wire behavior asserted. This also flushed
      out a LATENT rig bug: num() did Number(null)===0, so any omitted
      query parameter silently became 0 (missing stallAfter+stallFor =
      "hang forever at byte 0"). Fixed: missing ≠ 0.
- [x] Settings gain trickleFloorKbps (0–1024) and restartCapMb (0–
      100000), clamped in config.ts (out-of-range → the conservative
      default, never hyperactive); options page shows both; 11 new
      locale keys × EN/FR.
- [x] Tests 238 (was 218): +10 detector (I-10 ×9 incl. convergence,
      I-11 ×6 → net +15 in detector but −2 expectation updates), +1
      config, +1 status, +3 cli. tsc clean; rig smoke 12/12; zips
      build at 0.7.0.
- [x] CHANGELOG (0.7.0), README (escape hatches, safety rails, seven
      settings, status, rig section), package.json 0.7.0.
- [x] Maintainer: merged as #13 (squash `ea9502a`) and tag `v0.7.0`
      placed on the squash commit — the F-002 lesson held again.

## Session 19 — 2026-12-21 — v0.8.0: user control (improvements engagement, backlog items I-14 + I-15)

Context: the improvements engagement's backlog, executed in the recorded
recommendation order (evidence and plan: the engagement's LEDGER/WORKLOG
in the workspace's download/improvements/). I-13 (backoff jitter)
deliberately stays deferred — its own spec is conditional on field
evidence of 429s, which does not exist yet. Two items, zero new
permissions, privacy model unchanged:

- [x] I-14 — per-host rules. Settings gain domainBlocked ("never
      manage": untracked, unlisted, never acted on — enforced at BOTH
      seed paths [tick loop + seedIfNew], in decide() ('domain-blocked'
      ignore, outranking even the danger hold) and in collectStalled,
      so the badge and the attention list cannot disagree with the
      ladder [D26/D29]) and domainPinned (circuit-breaker exemption in
      decide(); the per-download budget still bounds every download).
      The options page gets a Host-rules section (add/remove lists,
      paste normalization to bare hostnames, dedup, 200-per-list cap);
      every popup attention item gets a one-click "Never on this host".
      config.ts exports normalizeHost/MAX_HOST_RULES; rules are
      sanitized on every read (non-array → [], junk dropped).
- [x] I-15 — shortcuts + quiet badge. The declarative `commands`
      manifest key (no permission): _execute_action (MV3) /
      _execute_browser_action (MV2) with Ctrl+Shift+U opens the popup;
      'toggle-watchdog' (Alt+Shift+U) flips the master switch through
      the same rails as the popup's toggle, with badge feedback — a
      2.5 s 'on' flash then the honest recomputed badge (pause needs no
      flash: the badge vanishing IS the off state, D26). quietBadge
      (settings → Advanced, default off, only explicit true survives
      sanitization): computeBadge filters to needs-user/given-up — a
      badge filter, not an attention filter; the popup still narrates.
      All three computeBadge call sites (tick, offline hold,
      refreshBadge) pass it.
- [x] Tests 250 (was 238): +4 detector (blocked ignores stalled AND
      interrupted AND danger-held; pinned bypasses an open circuit;
      host-exact rules), +3 config (v0.8.0 legacy fill; host-rule
      sanitize incl. URL→host, dedup, cap; quietBadge explicit-true
      only), +1 status (blocked host invisible in attention; sibling
      hosts unaffected), +4 badge (quiet: working stalls silent,
      given-up red, needs-user red, never amber). tsc clean; rig smoke
      12/12; zips build at 0.8.0.
- [x] CHANGELOG (0.8.0), README (host rules + shortcuts paragraph,
      circuit-breaker rail, eight settings + host rules, status), i18n
      data-i18n-placeholder support (+13 keys × EN/FR),
      package.json 0.8.0.
- [ ] Maintainer: review + merge, tag v0.8.0 on the squash commit
      (the F-002 lesson), AMO upload per docs/amo-submission.md.
