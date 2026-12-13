# Submitting Unstall to addons.mozilla.org (AMO)

Everything here is **free** — AMO charges nothing for a developer account or
listed add-ons. The only step that needs a human is creating the account and
clicking upload; this guide walks the whole path.

## What you need

| File | Role |
| --- | --- |
| `.output/unstall-0.3.1-firefox.zip` (after `npm run zip:firefox`, or from a [CI artifact](https://github.com/mohamedahmedzahi/unstall/actions)) | **the add-on package** you upload |
| the repository tree minus `node_modules/`, `.output/`, `.wxt/` (zipped) | **source code for reviewers** — required because the package contains a bundled/minified (Vite) build |
| `docs/screenshots/popup-en.png`, `popup-fr.png`, `options-en.png` | listing screenshots (1280×800) |
| `docs/amo-listing.md` | ready-to-paste name/summary/description/tags in EN and FR |

## Steps

1. **Account** — register at <https://addons.mozilla.org/> (free, email
   verification only). You become a developer the first time you submit.
2. **Start a submission** — Developer Hub → *Submit a New Add-on* → choose
   **"On this site"** (listed distribution, so people can find it by search).
3. **Upload the package** — select `unstall-0.3.1-firefox.zip`.
4. **Version notes** — paste the "What's new" section of the release notes.
5. **License** — MIT (link the repo's LICENSE if asked; choose the "MIT /
   X11" option when presented).
6. **Listing details** — paste from `docs/amo-listing.md`; upload the
   screenshots; pick the closest category to *downloads / tools* (the exact
   category list changes over time — choose whatever fits, it is editable).
7. **Data collection disclosure** — AMO asks what user data the add-on
   collects. Answer: **none**. That is literally true: no network requests,
   no analytics, no accounts, no identifiers; `storage.local` holds only
   watchdog counters (host names, byte offsets, attempt counts). The
   manifest declares this since v0.3.1 via
   `browser_specific_settings.gecko.data_collection_permissions` with
   `required: ["none"]` — the explicit no-collection value — so keep the
   questionnaire answer consistent with that declaration.
8. **Notes to reviewer** — paste the block below.
9. **Submit** — listed add-ons get a human review; the queue is typically a
   few days to about two weeks. Reviewer feedback (if any) arrives by email
   and can be answered from the submission page. Re-upload a fixed version
   with a bumped `version` in `package.json` when iterating.

## Notes to reviewer (paste verbatim)

```text
Unstall restarts stalled downloads using only the browser's own downloads
API. All code runs locally; the extension makes no network requests of its
own and stores only watchdog bookkeeping (host names, byte offsets, attempt
counts) plus user settings in storage.local.

Permission justifications:
- "downloads" — the extension's purpose: observe, pause/resume, cancel and
  re-start downloads on the user's behalf, with bounded retries.
- "storage"   — persist watchdog state and user settings locally.
- "alarms"    — a 1-minute sampling heartbeat (service-worker friendly).

No host permissions. No remote code. No data collection, no telemetry, no
accounts. The package is a Vite build; the attached sources zip contains the
full buildable source (npm install && npm run zip:firefox reproduces it).
This version ships the MV2 build (persistent background page for reliable
timing); the MV3 variant is tracked in the public roadmap.
```

## Common pitfalls

- **Do not upload the sources zip as the add-on package** — the package is
  the `firefox.zip`, the sources zip is an attachment for review.
- Every upload needs a **unique version** — bump `package.json` and rebuild.
- If AMO's upload page warns about "unknown/obfuscated code", that is the
  normal bundled-build path: attach the sources zip and paste the note above.
- Do not add permissions "to be safe" — reviewers judge the minimal set; our
  three (`downloads`, `storage`, `alarms`) map 1:1 to features.
- **A rejected upload blocks Continue, not the account** — a failed
  validation creates nothing on AMO; fix the package and re-upload on the
  same page. v0.3.0 was rejected exactly once for the missing
  `data_collection_permissions` key (mandatory for new add-ons since
  2025-11-03); v0.3.1 declares it, so keep it in the manifest from now on.

## Alternative: self-distribution (also free)

If you ever want an installable `.xpi` without a public listing: Developer
Hub → *Submit a New Add-on* → **"On your own"** (unlisted). AMO signs the
package and you distribute it yourself; it can later be switched to listed.
Both routes are free.
