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
- [ ] v0.2.0 tag with zips attached (after this commit is pushed)

### Phase 2 — next

- [ ] Options page (stall threshold, attempts, notifications)
- [ ] Recovery toast notifications (adds `notifications` permission — decide)
- [ ] Firefox AMO submission (self-distribution review)
- [ ] i18n: French locale
- [ ] Hardening: SW restart races, storage quota guards, error telemetry (local only)
