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
| Firefox `browser.downloads.resume()` refuses `NETWORK_FAILED` while UI Retry works | Firefox ships restart-first (Phase 3) |
| alarms floor: 1 min on Firefox | detection latency budget is ~1–2 min |

## 3. Detection (Phase 1, implemented)

Every heartbeat (1 min): `downloads.search({ state: 'in_progress' })` (plus
`interrupted` items we already track), normalized into a cross-browser view
(`src/core/sampler.ts`). No `bytesReceived` progress for `stallAfterSec`
(default 90 s) ⇒ stalled. Downloads the user paused are recorded as such and
never touched (D17: any pause we did not flag as ours is treated as the
user's).

## 4. The resume ladder

1. **resume** — `downloads.resume()`. Gentlest; helps paused downloads and
   re-requests interrupted ones (Chrome).
2. **kick** — `pause()` then `resume()`. Unsticks downloads stuck in an
   in-progress-but-dead state (the common case). Servers that honor `Range`
   continue from the same byte.
3. **restart** — `cancel()` + re-download from the original URL. Destructive
   (loses partial bytes), behind the `experimentalRestart` flag, and only
   from the 4th attempt on.

Between attempts: exponential backoff (30 s → 15 min cap), max 8 attempts
per no-progress window. Any byte progress resets the counter to 0. While
`navigator.onLine` is false we hold without counting. After 5 exhausted
downloads from one host, that host's circuit opens for 24 h (and closes
early the moment any download on the host moves again).

Interrupt classification: `NETWORK_*`, `SERVER_*`, `CRASH` and unknown
reasons are recoverable (bounded attempts); `FILE_*` is fatal (browser's to
surface); `USER_*` untouchable.

## 5. State model

`storage.local` holds one small document:

```
{
  version: 1,
  downloads: { [id]: { host, lastBytes, lastProgressAt, attempts, nextAttemptAt,
                       pausedByUser, wePaused, givenUp, lastAction } },
  domains:   { [host]: { count, until } },   // circuit breaker
  stats:     { recovered, givenUp, actions: { resume, kick, restart } },
  updatedAt
}
```

Host names only — full URLs and filenames are never persisted (D16). The
ladder re-reads the live download item at action time to get the URL for a
restart; the popup's status response includes display names resolved
on-the-fly, in memory only.

## 6. Privacy posture

Permissions are exactly `downloads`, `storage`, `alarms`. No host
permissions, no remote code, no accounts, no analytics. The extension never
issues its own network requests; it only asks the browser's download manager
to act.

## 7. Module map (Phase 1)

```
src/core/            pure, unit-tested (49 tests, no browser needed)
  constants.ts       tunables — every value is a WORKLOG decision
  types.ts           domain types
  sampler.ts         search normalization, host extraction, interrupt classes
  detector.ts        decide() → Verdict  (the watchdog's brain)
  backoff.ts         D12 backoff schedule + clamp
  circuit.ts         domain circuit breaker
  ladder.ts          performAction() — the only place that touches downloads
  state.ts           pure state mutations (seed/prune/mark*)
  config.ts          settings + guardrails
  storage.ts         persistence (storage.local)
  heartbeat.ts       tick + wake alarms
  downloads-api.ts   thin browser adapter, injected for tests
src/entrypoints/
  background.ts      wiring: events → decisions → actions → persistence
  popup/             live status, needs-attention list, stats, pause toggle
test-rig/            deliberately misbehaving download server (zero deps)
scripts/rig-smoke.mjs CI-checked rig smoke test
```

Per tick: sample → `decide` per download (pure) → `performAction` for the
ones that need it → persist → heartbeat. A one-shot `unstall.wake` alarm
fires early when a backoff or stall maturity lands before the next regular
tick (D19).
