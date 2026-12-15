# Unstall v0.3.2 repo kit

Everything needed to turn the v0.3.1 repository into v0.3.2 (brand icon,
browser-context screenshots, FUNDING.yml). Contents:

- `files/` — exactly the 16 files that change vs v0.3.1
  (new: public/icon/*.png ×6, .github/FUNDING.yml, docs/design-assets/*.svg ×2;
   modified: package.json, wxt.config.ts, WORKLOG.md, docs/amo-listing.md,
   docs/screenshots/*.png ×3)
- `apply-v0.3.2.sh` — copies the files into your clone, commits, tags v0.3.2,
  pushes main + tag

## Apply (from your unstall clone, at v0.3.1)

    bash /path/to/unstall-v0.3.2-repo-kit/apply-v0.3.2.sh

## After the push

1. GitHub Release (tag v0.3.2): attach `unstall-v0.3.2-firefox.zip` and
   `unstall-v0.3.2-sources.zip`, paste `v0.3.2-release-notes.md`.
2. AMO: Developer Hub -> Unstall -> Manage Status & Versions ->
   "Upload a New Version" -> upload `unstall-v0.3.2-firefox.zip`.
   Source code question: YES -> attach `unstall-v0.3.2-sources.zip`.
3. AMO listing screenshots (no new version needed): replace the current
   shots with `docs/screenshots/*.png` (popup-en, options-en, popup-fr).

The two AMO zips and release notes live next to this kit in the download
folder — they were built from this exact tree (linter: 0 errors).
