# Submitting Unstall to addons.mozilla.org (AMO)

Everything here is **free** — AMO charges nothing for a developer account or
listed add-ons. The only step that needs a human is creating the account and
clicking upload; this guide walks the whole path.

## What you need

| File | Role |
| --- | --- |
| `.output/unstall-<version>-firefox.zip` (after `npm run zip:firefox`, or from a [CI artifact](https://github.com/mohamedahmedzahi/unstall/actions)) | **the add-on package** you upload |
| the repository tree minus `node_modules/`, `.output/`, `.wxt/` (zipped) | **source code for reviewers** — required because the package contains a bundled (Vite) build |
| `docs/screenshots/popup-en.png`, `popup-fr.png`, `options-en.png` | listing screenshots (1280×800) — already on the listing since v0.3.1 |
| `docs/amo-listing.md` | ready-to-paste name/summary/description/tags in EN and FR |

## Packaging rule (the v0.4.1 lesson)

**`manifest.json` must sit at the ROOT of the zip you upload.** AMO rejects
anything else with:

> No manifest.json was found at the root of the extension. The package file
> must be a ZIP of the extension's files themselves, not of the containing
> directory.

The first v0.4.1 upload failed exactly this way: the zip was built around the
`.output/firefox-mv2/` folder, so every file sat one level too deep (the
chrome twin wraps `chrome-mv3/`). The manifest and the code were fine — only
the archive layout was wrong.

- ✅ `npm run zip:firefox` — WXT writes `.output/unstall-<version>-firefox.zip`
  with the correct layout. Always prefer this.
- ✅ Hand-zipping: from INSIDE `.output/firefox-mv2/`, zip its contents
  (`manifest.json`, `background.js`, `_locales/`, …), not the folder.
- ❌ Zipping `.output/firefox-mv2` (or any wrapper directory) itself.

A failed validation creates nothing on AMO — the version number stays
usable; re-upload the corrected package on the same upload page.

## Steps (first submission)

1. **Account** — register at <https://addons.mozilla.org/> (free, email
   verification only). You become a developer the first time you submit.
2. **Start a submission** — Developer Hub → *Submit a New Add-on* → choose
   **"On this site"** (listed distribution, so people can find it by search).
3. **Upload the package** — select the firefox zip (see the packaging rule).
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
9. **Submit** — listed add-ons get a human review; 2026 queues run roughly
   3 days to 3 weeks. Reviewer feedback (if any) arrives by email and can
   be answered from the submission page. Re-upload a fixed version with a
   bumped `version` in `package.json` when iterating.

## Uploading a NEW version (updates)

1. Bump `version` in `package.json` (WXT copies it into the manifest) — a
   version number can never be reused on an add-on, deleted versions
   included.
2. `npm run zip:firefox` → `.output/unstall-<version>-firefox.zip`
   (packaging rule above).
3. Developer Hub → *My Add-ons* → **Unstall** → **Upload New Version**.
4. Upload the zip → *Validation Results* → 0 errors → **Continue**.
5. Version details form:
   - **Channel**: listed (this add-on is listed).
   - **Release notes**: one text area per enabled locale (English (US) +
     Français); some Markdown is supported.
   - **License**: keep MIT.
   - **Compatibility**: Firefox 140.0 and later (matches
     `strict_min_version`).
   - **Notes for Reviewer**: paste the block below.
   - **Source code**: attach the sources zip (bundled build).
6. **Submit** — the new version **replaces any version awaiting review**
   and joins the back of the human-review queue. Do not upload again while
   pending unless fixing a problem: each fresh upload restarts the queue.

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

For fix-only releases, append one scoping line (reviewers approve faster
when the delta is explicit), e.g. for 0.4.1: "Version 0.4.1 is a fixes-only
release (popup offline status, diagnostics write race, probe targeting, UI
guidance). No new permissions, no new network behaviour, no data-flow
changes versus 0.3.1."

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
  same page. v0.3.0 was rejected once for the missing
  `data_collection_permissions` key (mandatory for new add-ons since
  2025-11-03); v0.3.1 declares it, so keep it in the manifest from now on.
  v0.4.1 was rejected once for the zip-wraps-a-folder layout (see the
  packaging rule); the rebuilt zip uploads cleanly and the version number
  survived the failure.

## Alternative: self-distribution (also free)

If you ever want an installable `.xpi` without a public listing: Developer
Hub → *Submit a New Add-on* → **"On your own"** (unlisted). AMO signs the
package and you distribute it yourself; it can later be switched to listed.
Both routes are free.
