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
