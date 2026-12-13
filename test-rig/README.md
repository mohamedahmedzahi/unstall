# Unstall test rig

A zero-dependency Node server that serves downloads which stall on purpose —
throttled, paused mid-stream, or hung forever. It exists so you can watch
Unstall work without waiting for a real network to misbehave.

## Run it

```bash
npm run rig            # or: node test-rig/server.mjs
```

Open <http://127.0.0.1:8787> in the browser where the development build of
Unstall is loaded, and pick a scenario. The rig supports HTTP `Range`
requests, so an Unstall "kick" (pause + resume) continues the download from
the same byte offset — you will see the percentage continue, not restart.

## Scenarios

| Preset | What the rig does | What Unstall should do |
| --- | --- | --- |
| Recoverable stall | Stops sending for 45 s after 3 MB, then continues | Detect the stall (~90 s default), kick it, watch bytes flow again; the popup shows **recovered +1** |
| Flaky link | Stalls 30 s every 5 MB | Kick after each stall; the attempt counter resets on every recovery, then climbs again |
| Dead server | Stops sending after 2 MB and never resumes | Kick repeatedly with backoff; after the attempt budget is exhausted, **give up**; after 5 give-ups on `127.0.0.1` the **domain circuit opens** and further auto-retries stop |
| No resume support | Ignores `Range` — every kick restarts from byte 0 | Same ladder; you will see the browser restart the file from zero each kick |
| The overnight monster | 2 GB, stalls 60 s every 100 MB | The real use case — leave it running |

## Compress the timers (see a full give-up in minutes)

Unstall's defaults (90 s stall detection, 30 s→15 min backoff, 8 attempts)
are tuned for real use — too slow for a manual test. The settings are read
from `storage.local` on every tick, so you can speed them up live.

**Chrome/Edge** — `chrome://extensions` → Unstall → "service worker" →
open the console, then paste:

```js
(async () => {
  const key = 'unstall:settings';
  const { [key]: s = {} } = await chrome.storage.local.get(key);
  Object.assign(s, {
    stallAfterSec: 15,
    debugMaxAttempts: 3,
    debugBackoffScheduleSec: [5, 10, 20],
  });
  await chrome.storage.local.set({ [key]: s });
  console.log('fast timers on');
})();
```

**Firefox** — `about:debugging#/runtime/this-firefox` → Unstall → *Inspect*
→ console: same snippet with `browser.storage.local`.

Restore the defaults afterwards:

```js
(async () => {
  await chrome.storage.local.set({ 'unstall:settings': undefined });
  await chrome.storage.local.remove('unstall:settings');
})();
```

(Reinstalling the extension also reseeds defaults.)

## Where to watch Unstall act

- **The popup** — heartbeat dot, the *Needs attention* list, the stat tiles
  (active / recovered / gave up / fixes).
- **The service worker console** — lines like:

  ```
  unstall[background] #12: stalled → kick (attempt 1/8)
  unstall[background] #12: moving again after kick — recovered
  unstall[background] #14: attempts exhausted — giving up (host 127.0.0.1, circuit 3)
  ```

- **The browser's own downloads page** — you will see it flicker when a kick
  fires (the pause/resume is visible as a momentary pause).

## Notes

- The payload is deterministic (`byte i = f(i)`), so a resumed range and the
  original bytes always agree — no corruption false positives.
- `stallFor=0` means "hang forever": the socket stays open, no bytes, and the
  only escape is a cancel — which is exactly what the restart rung does.
- The experimental restart rung (cancel + re-download) is **off** by default.
  To try it with the "dead server" preset, set
  `experimentalRestart: true` in the same settings object as above; from the
  4th attempt on, Unstall will cancel and re-download instead of kicking.
