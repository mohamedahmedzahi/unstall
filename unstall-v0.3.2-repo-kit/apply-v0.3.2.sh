#!/usr/bin/env bash
# Apply Unstall v0.3.2 to your local git clone and push.
#
# Usage: unzip unstall-v0.3.2-repo-kit.zip, then from inside your unstall clone:
#   bash /path/to/unstall-v0.3.2-repo-kit/apply-v0.3.2.sh
set -euo pipefail

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(pwd)"

[ -f "$REPO_DIR/package.json" ] || { echo "ERROR: run me from inside your unstall git clone (v0.3.1)."; exit 1; }
grep -q '"version": "0.3.1"' "$REPO_DIR/package.json" \
  || { echo "ERROR: expected package.json at 0.3.1 — run 'git pull' and retry."; exit 1; }
[ -d "$REPO_DIR/public/icon" ] && { echo "ERROR: public/icon already exists — v0.3.2 already applied?"; exit 1; }

echo ">> Copying v0.3.2 files (icon, config bump, screenshots, docs)…"
cp -r "$KIT_DIR/files/." "$REPO_DIR/"

grep -q '"version": "0.3.2"' "$REPO_DIR/package.json" || { echo "ERROR: version bump failed."; exit 1; }
ls "$REPO_DIR/public/icon/128.png" >/dev/null || { echo "ERROR: icon files missing."; exit 1; }

echo ">> Committing…"
git add -A
git commit -m "feat: custom brand icon + browser-context screenshots (v0.3.2)

- public/icon/{16..128}.png auto-discovered into manifest.icons;
  browser_action.default_icon mirrors them (D32/D33)
- screenshots re-shot in a Firefox dark window context, 1280x800 (D34)
- .github/FUNDING.yml for GitHub Sponsors (D35)
- addons-linter 0 errors; 66 tests + rig smoke pass"

git tag -a v0.3.2 -m "Unstall v0.3.2 — brand icon and listing polish"

echo ">> Pushing main + tag…"
git push origin main --tags

echo ""
echo "Done. Next:"
echo "  1. GitHub Release:  https://github.com/mohamedahmedzahi/unstall/releases/new?tag=v0.3.2"
echo "     attach unstall-v0.3.2-firefox.zip + unstall-v0.3.2-sources.zip,"
echo "     paste v0.3.2-release-notes.md, publish."
echo "  2. AMO: Developer Hub -> Manage Status & Versions -> Upload a New Version"
echo "     upload unstall-v0.3.2-firefox.zip, sources question = YES,"
echo "     attach unstall-v0.3.2-sources.zip, paste version notes, submit."
