# Contributing to Unstall

Thanks for helping! Small, focused PRs win.

## Setup

```bash
git clone https://github.com/mohamedahmedzahi/unstall
cd unstall
npm install
npm run dev
```

Node 20.19+ required. `npm run compile` must pass; CI typechecks and builds
both Chromium and Firefox — keep both green.

## Ground rules

- **Privacy is the product**: no new permissions, no network calls, no
  telemetry. A change that needs a host permission will not be accepted.
- TypeScript, strict mode, small modules under `src/core` — follow the
  existing structure.
- Conventional commit messages (`feat:`, `fix:`, `chore:`, `docs:`).
- Branch from `main`, PR back to `main`, one logical change per PR.
- Record any non-obvious choice as a new `D#` row in WORKLOG.md.

## Testing your change

Reproduce a stall locally: throttle the network (DevTools → Slow 3G) and cut
the connection mid-download, or use the Phase 1 test rig once it lands under
`testrig/`. Watch Unstall revive the download without touching ones you
paused yourself.
