# Contributing to Unstall

Thanks for helping! Small, focused PRs win.

## Setup

```bash
git clone https://github.com/mohamedahmedzahi/unstall
cd unstall
npm install
npm run dev
```

Node 22.12+ required (vitest 5 and wxt 0.21 both need Node 22). `npm run
compile` and `npm test` must pass; CI
typechecks, unit-tests, smoke-tests the rig and builds both Chromium and
Firefox — keep all green.

## Ground rules

- **Privacy is the product**: no new permissions, no network calls, no
  telemetry. A change that needs a host permission will not be accepted.
- TypeScript, strict mode, small modules under `src/core` — follow the
  existing structure. Decision logic goes in a pure function with injected
  dependencies (see `detector.ts` / `ladder.ts` / `badge.ts`); wiring stays
  in `background.ts`.
- Any user-facing string goes through `src/core/i18n.ts` (`t()` or a
  `data-i18n` attribute) with entries in **both**
  `public/_locales/en/messages.json` and `fr/messages.json` — the i18n test
  fails CI otherwise.
- Conventional commit messages (`feat:`, `fix:`, `chore:`, `docs:`).
- Branch from `main`, PR back to `main`, one logical change per PR.
- Record any non-obvious choice as a new `D#` row in WORKLOG.md.

## Testing your change

Reproduce a stall locally with the test rig — `npm run rig`, then open
http://127.0.0.1:8787 and pick a scenario (test-rig/README.md explains how
to compress the timers so a full give-up cycle takes minutes instead of
hours). Tip: with default settings a 45 s stall heals on its own under the
90 s threshold; use the *flaky link* or *dead server* preset with the fast
timers to watch kicks, give-ups and the circuit breaker. Pure logic changes
should come with a unit test under `tests/`.
