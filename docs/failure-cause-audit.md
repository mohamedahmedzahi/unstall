# Unstall — audit of the AI Mode consultation + consolidated fix plan

2026-12-17. Input: the uploaded AI Mode transcript (3 rounds: 7 + 8 proposed
causes, then the AI's own retraction of 2). Every claim below was checked
against (a) the official chrome.downloads documentation, (b) our actual
v0.3.4 source, and (c) live web verification. Part B is the full fix plan.

**Status (2026-12-18):** v0.3.5 (F1–F6), v0.3.6 (F7–F13) and v0.4.0
(F14–F21) are implemented — see WORKLOG.md Sessions 11–13 and CHANGELOG.md.
This file is the committed record of the audit; the source-line references
below point at the v0.3.4 code the audit was performed against, kept as
history.

---

## Part A — Word-by-word audit of the AI Mode conversation

### Round 0 (the generic "how to build one" answer) — verdict: SOUND, nothing new

Every technical statement is correct and already embodied in Unstall:
resumable vs hard failures (our ladder rungs), MV3 SW lifetime limits
(our B-layer), `runtime.lastError` handling + retry caps (D45/D46-era),
connectivity gating before resume (D12). The three cited references were
**all verified real**: Auto Resume Downloads (store id
pifbhionjpacnpjoaomhdpbekkdphdgd), Resume Failed Downloads
(pfldigbopapfghejdjiofjnoigflbnkj), Retry Maniac
(github.com/neeyatlotlikar/Retry-Maniac). The "r/chrome reports are
mixed" line is anecdote — unverified, but consistent with everything we
know about why these simple extensions underperform (they lack the
state-machine hardening we're building).

### Round 1 (7 proposed causes)

| # | Claim | Verdict | Evidence |
|---|---|---|---|
| 1 | `danger` / Safe Browsing hold states block resume; item shows in_progress at 0 B/s | **REAL — NEW, must fix** | `DownloadDangerType` includes `accepted`; docs define `acceptDanger()`. **Our code maps no `danger` field at all** (sampler.ts toView) — a danger-held download would eventually trip our stall detector and get kicked/restarted. Never auto-accept (security); gate acts and surface to user |
| 2 | `url` vs `finalUrl` drift on restart escalation | **REAL — NEW, must fix** | Our restart rung uses `fresh.url` only (ladder.ts:47–52); `finalUrl` is not even mapped (sampler.ts). Single-redirect-token and IP-bound-CDN cases each defeat one of the two choices — we need both as alternating attempts |
| 3 | Top-level listener registration race — "could explain your 09:01:30 sw.start with no dl.* entry" | **REAL AS A CLASS — but NOT APPLICABLE to us; its explanation of our log is wrong** | Verified: all our listeners register synchronously inside the defineBackground callback before any await (background.ts:96–152). A delta that woke the SW would have been delivered. The 09:01:30 wake is a property-only delta hitting our **silent default branch** — the C10 instrumentation gap, which the fix plan closes |
| 4 | Unawaited `storage.local.set` cut off by SW termination | **REAL AS A CLASS — mostly handled; one residual** | All our saveState/writeStore calls are awaited. Residual: the diag ring buffer coalesces on a 500 ms timer (diaglog.ts:67) — entries logged within 500 ms of SW death are lost. Cheap hardening |
| 5 | OS sleep / lid-close clock skew distorts `wasOfflineMs`, stall math, backoff | **REAL — NEW, must fix** | Our stall math is `now - lastProgressAt` (markProgress), backoff and KICK_STALE_MS the same — all jump across sleep. On wake, items look instantly "stalled" and the first alarm fires before DHCP/DNS settle |
| 6 | `blob:` / `data:` URLs can't be restarted from the SW (renderer-scoped) | **REAL — NEW, must fix** | No scheme check anywhere in our code (verified). Restart rung would call `downloads.download({url: 'blob:…'})` and fail or dangle |
| 7 | Save As dialog blocks a restarted download (picker pending → 0 B/s stall) | **PARTIALLY REAL (AI itself downgraded it)** | `download()` defaults saveAs:false / conflictAction:'uniquify' (docs), but the user's global "ask where to save" setting still prompts. Residual risk is real for us: an heir sitting in the picker at 0 B/s could trip the stall detector → kick. Needs heir grace, not dismissal |

### Round 2 (8 proposed causes)

| # | Claim | Verdict | Evidence |
|---|---|---|---|
| 1 | Download ids are ephemeral / reset to 1 per session | **FALSE — AI's own retraction CORRECT** | Docs verbatim: id is "An identifier that is persistent across browser sessions" (also visible in the transcript's own search snippet). Keep the composite-fingerprint idea anyway — it's free defense |
| 2 | Mixed-content / insecure download blocking (http file from https page) | **REAL — NEW** | Chrome blocks insecure downloads progressively (fully enforced for executables since ~M94, expanded after). A policy-blocked item can't be resumed past; burning 8 attempts is wrong. Our classifyInterrupt has no concept of policy blocks |
| 3 | `totalBytes: -1` (chunked, no Content-Length) → canResume false | **REAL — but ALREADY HANDLED by us** | Docs confirm "-1 if unknown". Our stall math is byte-delta based (no percentage math), and detector.ts:63 already routes `canResume === false` straight to the restart rung. No change beyond a diag note |
| 4 | Cookie/Referer/Sec-Fetch loss on `download()` from the SW context | **REAL — NEW, must fix** | Extension-initiated downloads carry the extension's initiator, not the page's → SameSite/Referer-gated URLs return 403 or an HTML login page saved as the file. `headers[]` cannot forge Cookie/Referer (browser-controlled). Mitigation = the HTML canary + finalUrl alternation |
| 5 | storage.local quota / serialization failures | **OVERSTATED for us (AI downgraded it — agreed)** | Our diag ring is capped (DIAGLOG_MAX_ENTRIES); state is small. Hygiene only: try/catch + await everywhere |
| 6 | Download Bubble dismissal throttles `onChanged` deltas | **FALSE — AI's own retraction CORRECT** | The extensions DownloadsEventRouter observes DownloadItem at the profile layer; the bubble is UI-only. Dropped |
| 7 | Extension reload orphans a pause we made (`ourPauses` in memory) | **REAL AS A CLASS — already largely mitigated in our code** | We persist `wePaused` in state (state.ts), the paused-delta branch checks `!tracked.wePaused` before mislabeling (background.ts:521), and D48 wedged rescue resumes stale kicks (detector.ts:73–81). Residual: boot-time reconciliation pass worth adding |
| 8 | Captive-portal / ERR_NETWORK_CHANGED window: `navigator.onLine` flips true before sockets work | **REAL — NEW, must fix** | Classic behavior on public Wi-Fi / router reboot. An instant post-reconnect resume() re-interrupts and burns an attempt. Needs a settle delay + settle-window amnesty |

### Round 3 (the AI's self-audit) — verdict: mostly right, with 3 corrections

- Retractions of session-ids and bubble-throttling: **both correct**.
- Downgrades of quota and Save As: **correct** (I keep a residual for Save As heirs).
- The 11 it kept: **9 fully confirmed** (danger, url/finalUrl, clock skew, blob:, mixed-content, totalBytes:-1, cookie-loss, orphaned-pauses, captive-portal).
- **Correction 1**: listener-race is real as a class but does not apply to our code — verified synchronous registration. Its claim that this explains our 09:01:30 wake is wrong; the silent delta branch (C10) is the actual explanation, and F6's delta-key logging will prove it on the next field log.
- **Correction 2**: orphaned-pauses is already mitigated by our persisted wePaused + D48 — residual only.
- **Correction 3**: totalBytes:-1 has no practical impact on us (byte-delta stall math + canResume gate already in place).
- Its closing advice ("attach listeners synchronously on tick 0") — already true in background.ts.
- Its three invariants (composite fingerprint, settle delay, HTML canary): **all three adopted** into the plan below.

**Net intake from the whole conversation: 7 genuinely new causes** (danger
hold, url/finalUrl drift, clock skew, blob:/data:, mixed-content block,
cookie/referer loss on restart, captive-portal window), **2 real-but-already-mitigated**
(unawaited writes residual, orphaned pauses residual), **2 overstated**, **2 false**,
plus **1 class-real but not-applicable-to-us** (listener race — with a regression
guard added anyway for free).

---

## Addendum — review round 2 (2026-12-17, implementation feedback)

The AI's second pass reviewed this plan and offered two implementation
details. Both analyzed against the docs, Chromium internals, and our code:

**1. finalUrl dedup guard — ACCEPTED into F8.** Claim: a download that
failed before following any redirect (e.g. DNS failure) has `finalUrl`
identical to `url` or empty, so the restart ladder must skip the
finalUrl rung when `!fresh.finalUrl || fresh.finalUrl === fresh.url`.
Correct, with one refinement: in Chromium the URL chain always contains
at least the original URL, so `finalUrl` mirrors `url` when no redirect
happened — the empty case is cross-browser defense (Firefox), not
observed Chrome behavior. The guard is right either way and goes into
F8 verbatim: `finalUrl && finalUrl !== url` is the operative check.

**2. Short-sleep threshold — direction accepted, number rejected.**
Claim: CLOCK_JUMP_MS at ~5 min misses short lid-closes (e.g. 90–120 s),
which then trip the 90 s stall detector on the first wake tick. The
arithmetic is right — but the AI's own fix (2.5 × TICK_INTERVAL ≈ 150 s)
still leaves the hole: a 120 s lid-close is below 150 s, so no clamp,
while `now − lastProgressAt` ≈ 120 s > 90 s stalls → false kick on a
healthy download. Its example is not fixed by its own number. The
correct invariant is **CLOCK_JUMP_MS ≤ STALL_MS** — any gap large enough
to fake a stall must be treated as a jump (~90 s at current settings,
1.5 × tick). Supporting argument: asymmetric costs — a false jump costs
one tick of stall-detection latency (rebase, skip one sweep); a missed
jump burns an attempt and can hit ERR_NETWORK_CHANGED right after wake.
F11 will implement the invariant, not the 2.5× number.

The rest of the review was praise/restatement of this plan — no action.

---

## Part B — THE FIX PLAN (all fixes, phased)

v0.3.5 is implemented (see its status note); v0.3.6 adds the audited
guards; v0.4.0 hardens and surfaces.

### Milestone v0.3.5 — kill the 09:04:59 failure chain (P0)

> **STATUS: IMPLEMENTED 2026-12-17** — all six fixes landed (WORKLOG
> Session 11, D54–D59). 103 unit tests green (was 94), tsc clean,
> Chrome + Firefox builds green, version 0.3.5. Diff saved as
> v0.3.5-changes.patch. Implementation deltas vs. the specs below:
> `tick.sample` logs {all, ip, int, done, tracked, relevant} rather
> than a separate canResume-transition event (canResume is already on
> every dl.interrupted/dl.adopted entry); the forget protocol probes
> AFTER 3 misses (not "3 misses including the probe tick"); the sweep
> probe pass also handles probe-found completes via creditCompletion.
> Awaiting the maintainer's offline/reconnect field retest — the log
> should now show `tick.sample` counts, `dl.act` on the sweep or
> interrupt fast path, and `dl.probe-found` if a search miss recurs.

**F1 — Single-snapshot sampling.**
Replace the two state-filtered searches in `tick()` (background.ts:227–228)
and `statusReport()` (683–684) with one `search({ limit: 0, orderBy: ['-startTime'] })`
+ client-side classification in `filterRelevant`.
Kills A1 (state-filter bug), A2 (limit/order), C8/C9 (sample race, no-fallback-path).
Tests: unit tests for filterRelevant over a full mock list; a regression
test asserting no call site uses a state-filtered search.

**F2 — Prune grace + by-ID re-verify.**
`pruneMissing` (background.ts:252) deletes a tracked id only after (a) 3
consecutive ticks where the snapshot missed it AND (b) a final
`search({id})` probe also misses it. Log `dl.forgot {id, ticks, probe}`.
Kills C1/C2 (single-miss amnesia) and makes A4 (lost onErased) harmless.
Tests: unit test the new PruneGuard state machine (miss → hold → probe → forget).

**F3 — Sweep re-verifies every tracked item by ID.**
The net.online sweep iterates tracked interrupted items individually via
`search({id})` (proven to work — 09:04:28), amnesties and acts on each,
independent of the bulk snapshot. Kills C3 (sweep blindness) and backstops
A5 (lost interrupt delta).
Tests: integration test — snapshot misses an item, sweep still acts.

**F4 — Complete-state observation.**
The snapshot includes `complete`; a tracked item found complete logs
`dl.complete`, credits the `recovered` stat, and cleans up bookkeeping.
Kills C4 (silent prune of completed items; no credit/no log today).

**F5 — Wake alarm while holding offline.**
When the interrupt handler holds offline (the `interrupt-held-offline`
branch), arm a 30 s alarm chain until online; on wake+online, act by ID
immediately. Kills C6 (no wake armed) and shrinks the B4 gap
(online/offline events don't fire in Chrome SWs) from ≤60 s to ≤30 s.

**F6 — Delta & search diagnostics (the decider).**
Every onChanged delta logs id + changed keys (debug); canResume transitions
logged; each tick logs raw snapshot counts
{all, in_progress, interrupted, complete}; SW boot logs its wake reason.
Kills C10, explains 09:01:30-class wakes, and makes the NEXT field log
conclusively separate A1 (search under-report) from A3 (state flicker)
from A4 (lost erase event).

### Milestone v0.3.6 — audited new guards (P1)

> **STATUS: IMPLEMENTED 2026-12-17** — all seven guards landed (WORKLOG
> Session 12, D60–D67). 139 unit tests, tsc clean, both builds green,
> version 0.3.6.

**F7 — Danger gate (Safe Browsing hold).**
Map `danger` in toView; any act (kick/resume/restart) requires
`danger ∈ {safe, accepted}`; danger-held items get badge "user action" +
popup copy, never auto-accepted (acceptDanger is a user-facing prompt;
auto-accepting is a security anti-pattern). Covers new cause A11.

**F8 — Restart URL ladder + HTML canary.**
Map `finalUrl` and `mime` in toView. The restart rung alternates:
attempt N uses `url`, attempt N+1 uses `finalUrl` (each recorded on the
heir). Canary: if a restart heir turns out `mime: text/html` (or an .html
file) while the original wasn't HTML → cancel the heir, log `dl.canary`,
advance to the next strategy or hands-off with reason. Covers Round1#2,
Round2#4 (cookie/referer loss), and mitigates D1/D2/D10.

**F9 — Scheme guard.**
`blob:`, `data:`, `filesystem:` schemes → never restart; classify as
unrecoverable with an explicit popup reason ("download is tied to the
page that created it"). Covers Round1#6 (new D14).

**F10 — Reconnect settle delay + amnesty + pause-delta caution.**
After the net.online transition, the first act waits RECONNECT_SETTLE_MS
(≈2 s); an interrupt with a NETWORK_* reason landing inside the settle
window does not consume an attempt. In the same window, an unflagged
`paused:true` delta is logged but NOT written as `pausedByUser` (it may
be Chrome reacting to the transition — our C7/D18 caution).
Covers Round2#8 (captive portal), D5, and the C7 misattribution window.

**F11 — Clock-jump / sleep clamp.**
On tick, if `now - lastTickAt` exceeds CLOCK_JUMP_MS (~5 min): treat as
sleep/wake — rebase stall windows for in-flight items (lastProgressAt =
now when no progress happened across the gap), skip the pending sweep
once, log `clock.jump {gapMs}`. Covers Round1#5 (new B9).

**F12 — Policy-block classification.**
classifyInterrupt gains a `policy` class: SERVER_FORBIDDEN on a restart
heir, or insecure-download contexts → single probe, then hands-off with
reason (don't spend 8 attempts on a policy block). Covers Round2#2 (new
A12) and sharpens D2.

**F13 — Heir grace.**
Restarted heirs are exempt from stall-kick until first progress byte OR
HEIR_GRACE_MS (covers the global "Ask where to save each file" picker
pending at 0 B/s — Round1#7). The grace also covers picker-cancel: if the
heir is erased (user dismissed the picker), forget it cleanly.

### Milestone v0.4.0 — hardening, verification, UX (P2)

> **STATUS: IMPLEMENTED 2026-12-18** — all eight items landed (WORKLOG
> Session 13, D68–D75). 174 unit tests, tsc clean, both builds green,
> version 0.4.0.

**F14 — Composite fingerprint.** Tracked items store {id, startTime, url};
by-ID probes validate the fingerprint and re-seed on mismatch. (Invariant
#1 — free defense, even though ids ARE persistent per docs.)
*Implementation note: the stored fingerprint is {startTime, totalBytes} + the
already-stored host — the plan's shorthand "url" would violate D16 (URLs are
never persisted); host + times + size give the same collision resistance.*

**F15 — Storage hygiene + staleness warning.** Every storage set awaited +
try/catch; info-level diag entries flush immediately (skip the 500 ms
coalesce — kills the Round1#4 residual); popup warns if the heartbeat is
stale ("watchdog hasn't ticked — reload the extension" — covers B3).

**F16 — A8 field test kit.** One-shot diagnostic action: attempt resume()
on a real interrupted download, log the verbatim error string. Verifies
the Chromium 436887350 resume-restriction scope (incl. the "Secure
Enterprise Browser" docs note) in practice, so escalation tuning is
fact-based.

**F17 — Popup "needs user action" states.** Danger-held, insecure-block,
expired/forbidden URL, blob-download, picker-pending — each with one
line: what happened, what Unstall did, what the user can do. (Surfacing
for D8 and the E layer.)

**F18 — Incognito/profile awareness.** Popup shows its profile context;
`item.incognito` items flagged (E1/E2).

**F19 — Boot reconciliation pass.** On boot tick, explicitly reconcile
tracked items with persisted `wePaused` (resume wedged kicks — extends
D48), and assert expected listeners are attached (regression guard for
the listener-race class, which we verified we don't have).

**F20 — Adoption freshness by failure time.** Use endTime (when present)
for the 24 h adoption window instead of startedAt (C5 completion).

**F21 — Docs.** Update the cause-analysis master list with this audit's
verdicts; CHANGELOG per fix.

### Coverage cross-check (every known cause → a fix)

- A1/A2/A3 → F1 · A4 → F2 · A5 → F2/F3/F6 · A6 → existing escalate + F6/F8
  · A7 → context · A8 → F16 · A9 → both paths + F6 · A10 → F6 · A11 → F7
  · A12 → F12 · A13 → existing canResume gate (no-op, documented)
- B1 → persisted state (done) + F15 · B2 → F2/F3 · B3 → F15 · B4 → F5/F10
  · B5 → explicitly deferred (storage-level writer epoch; low probability,
  high complexity — the job queue + prune grace already bound the damage)
  · B6 → accepted by design · B7 → F19 guard · B8 → F15 · B9 → F11
- C1/C2 → F2 · C3 → F3 · C4 → F4 · C5 → F20 · C6 → F5 · C7 → F10 ·
  C8/C9 → F1 · C10 → F6 · C11(new: restart URL) → F8 · C12(new: canary) →
  F8 · C13(new: quota hygiene) → F15 · C14(new: orphan pauses) → F19
- D1 → F8 · D2 → F8/F12 · D3/D4 → kick rung + F10 · D5 → F10 · D6 → backoff
  (done) · D7 → fatal class (done) · D8 → F17 · D9 → observe · D10 → F8 ·
  D11 → F6 observation · D12(new: mixed content) → F12 · D13(new: chunked)
  → existing gate · D14(new: blob/data) → F9 · D15(new: cookie loss) → F8
  · D16(new: captive portal) → F10
- E1/E2 → F18 · E3 → docs · E4 → F6 · E5 → F15 · E6 → F1 · E7(new: picker)
  → F13

### Verification per milestone

- v0.3.5: unit tests (filterRelevant, PruneGuard, sweep-by-ID) + full
  unit suite green + the field drill: start download → cut internet →
  wait for "Failed — Network error" → reconnect. Expected log: sweep
  sees the item by id, `dl.act resume`, badge recovering, `recovered=1`.
  The new F6 diagnostics must show the snapshot counts so the A1-vs-A3
  question is settled from the same log.
- v0.3.6: per-guard unit tests + field drills: danger-hold (test URL that
  triggers a warning), blob: download (a client-side download test page),
  sleep/wake (close the lid mid-download), public-Wi-Fi-style captive
  portal if reproducible.
- v0.4.0: F16's resume-error probe + popup walkthrough for each
  "needs user action" state.

---

## Sources used for this audit

- chrome.downloads API reference (id persistence, danger/accepted,
  acceptDanger, saveAs/conflictAction defaults, totalBytes −1, search limit 0)
- Our v0.3.4 source, verified line-by-line: background.ts:96–152
  (listener order), :227–228/:683–684 (searches), :252 (prune), :521
  (wePaused guard); sampler.ts toView (unmapped danger/finalUrl/mime);
  ladder.ts:45–58 (restart uses url only); detector.ts:63 (canResume
  gate), :73–81 (D48 wedged rescue); diaglog.ts:65–71 (500 ms flush)
- Verified references: Retry Maniac repo, both Chrome Web Store listings
- The uploaded AI Mode transcript itself (all three rounds)
