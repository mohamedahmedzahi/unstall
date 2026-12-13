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

## Session 2 — 2026-12-14 — Phase 0 (this commit)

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

### Phase 1 — next

- [ ] `browser.downloads.search({ state: 'in_progress' })` sampler,
      snapshots persisted to `storage.local`
- [ ] Stall detector (no progress for `STALL_AFTER_SEC`)
- [ ] Ladder rungs 1–2 (resume, kick); rung 3 (restart) behind a flag
- [ ] Offline hold + progress reset + backoff + per-domain circuit breaker
- [ ] Test rig: local server that throttles and randomly stalls downloads
- [ ] First pre-release tag (v0.2.0) with zips attached
