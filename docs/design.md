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

## 3. Detection (Phase 1)

Every heartbeat (1 min): `downloads.search({ state: 'in_progress' })`, then
compare `bytesReceived` against the previous sample. No progress for
`STALL_AFTER_SEC` (90 s) ⇒ stalled. Downloads the user paused are recorded as
such and never touched.

## 4. The resume ladder

1. **resume** — `downloads.resume()`. Gentlest; only helps if the download is
   merely paused.
2. **kick** — `pause()` then `resume()`. Unsticks downloads stuck in a weird
   in-progress-but-dead state (the common case).
3. **restart** — `cancel()` + re-download from the original URL. Destructive
   (loses partial bytes), so it ships behind a flag in Phase 1 and is
   reserved for `interrupted` downloads we cannot revive.

Between attempts: exponential backoff (30 s → 15 min cap), max 8 attempts per
no-progress window. Any byte progress resets the counter to 0. While
`navigator.onLine` is false we hold without counting. After 5 exhausted
downloads from one host, that host's circuit opens: no more auto-retries for
the session; a manual action is surfaced instead.

## 5. State model

`storage.local` holds one small document:

```
{
  settings,
  downloads: Record<id, { snapshot, attempts, nextAttemptAt, lastProgressAt }>,
  openCircuits: string[]
}
```

Host names only — full URLs never leave the browser.

## 6. Privacy posture

Permissions are exactly `downloads`, `storage`, `alarms`. No host
permissions, no remote code, no accounts, no analytics. The extension never
issues its own network requests; it only asks the browser's download manager
to act.
