# Submitting Unstall v0.8.0 to AMO — the paste kit

The general flow (account, channels, packaging rule, pitfalls) lives in
[`docs/amo-submission.md`](amo-submission.md); this file is the
v0.8.0-specific content: release notes per locale, the notes to reviewer,
and the new screenshot set. Everything below is paste-ready.

Package: `.output`/release `unstall-0.8.0-firefox.zip` (also on the
GitHub release `v0.8.0`, digest-verified). Sources attachment:
`unstall-0.8.0-sources.zip`. Compatibility: Firefox 140.0+ (matches
`strict_min_version`). Data collection: **None** (consistent with the
manifest's `data_collection_permissions: required: ["none"]`).

## Release notes — English (US)

> **v0.8.0 — User control: per-host rules, keyboard shortcuts, quiet badge**
>
> No new permissions in this release, and the privacy model is unchanged —
> per-host rules store hostnames only, like every other host Unstall keeps
> track of.
>
> - **Per-host rules.** Two lists on the settings page: **Never manage** —
>   a blocked host is fully ignored: not watched, not listed, never acted
>   on, even for downloads that were already being tracked. **Always
>   retry** — a pinned host skips the automatic circuit breaker (the
>   per-download attempt budget still applies, so "always retry" can never
>   become "retry forever"). Every attention item in the popup also gets a one-click
>   **Never on this host** action.
> - **Keyboard shortcuts** — remappable in your browser's
>   extension-shortcut settings: **Ctrl+Shift+U** opens the popup,
>   **Alt+Shift+U** pauses or resumes the watchdog (with visible badge
>   feedback, so a shortcut can never silently disable it).
> - **Quiet badge** (Settings → Advanced, off by default) — the toolbar
>   badge lights only when a download needs your decision or was given up
>   on, not for stalls the ladder is still working through. The popup
>   still narrates everything.
> - Tests: 250 (was 238); TypeScript clean; Chromium + Firefox builds green.
>
> *If your installed version is older than 0.5.0, this update also brings
> plain-language failure reasons, per-download timelines, report export
> (.json/.md), recovery hints, cURL/aria2c copy, the auto-restart size cap
> and the optional trickle floor.*

## Release notes — Français

> **v0.8.0 — Contrôle utilisateur : règles par domaine, raccourcis clavier, badge silencieux**
>
> Aucune nouvelle permission dans cette version, et le modèle de
> confidentialité est inchangé — les règles par domaine n'enregistrent que
> des noms de domaine, comme tous les autres hôtes suivis.
>
> - **Règles par domaine.** Deux listes dans les paramètres : **Ne jamais
>   gérer** — un domaine bloqué est totalement ignoré : ni surveillé, ni
>   listé, jamais touché, y compris pour les téléchargements déjà suivis.
>   **Toujours relancer** — un domaine épinglé ignore le coupe-circuit
>   automatique (le budget de tentatives par téléchargement s'applique
>   toujours : « toujours relancer » ne peut jamais devenir « relancer
>   indéfiniment »). Chaque élément nécessitant votre attention dans la
>   fenêtre propose aussi une action **Jamais sur ce domaine** en un clic.
> - **Raccourcis clavier** — modifiables dans les paramètres des raccourcis
>   d'extensions du navigateur : **Ctrl+Shift+U** ouvre la fenêtre,
>   **Alt+Shift+U** suspend ou reprend la surveillance (avec retour visible
>   sur le badge — un raccourci ne peut jamais la désactiver en silence).
> - **Badge silencieux** (Paramètres → Avancé, désactivé par défaut) — le
>   badge ne s'allume que lorsqu'un téléchargement attend votre décision ou
>   a été abandonné, pas pour les blocages sur lesquels l'échelle travaille
>   déjà. La fenêtre continue de tout afficher.
> - Tests : 250 (contre 238) ; TypeScript sans erreur ; builds Chromium +
>   Firefox au vert.
>
> *Si votre version installée est antérieure à 0.5.0, cette mise à jour
> apporte aussi les raisons d'échec en langage clair, les historiques par
> téléchargement, l'export de rapport (.json/.md), les indices de
> récupération, la copie cURL/aria2c, le plafond de taille de relance et le
> seuil de goutte-à-goutte.*

## Notes for Reviewer (paste verbatim)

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
accounts (the manifest declares data_collection_permissions: none, as it
has since v0.3.1). The package is a Vite build; the attached sources zip
contains the full buildable source (npm install && npm run zip:firefox
reproduces it). This version ships the MV2 build (persistent background
page for reliable timing); the MV3 variant is tracked in the public
roadmap.

Version 0.8.0 is a user-control release: per-host rules (two settings
lists that store hostnames only — a blocked host is ignored, never
touched), keyboard shortcuts registered via the declarative "commands"
manifest key (which grants no permission; Ctrl+Shift+U opens the popup,
Alt+Shift+U toggles the watchdog with visible badge feedback), and a
badge-filter option ("quiet badge", default off). No new permissions, no
new network behaviour, and no data-flow changes versus 0.7.0; the data
collection declaration stays "none".
```

## Screenshots — the v2 set (one media set for ALL locales)

Six new 1280×800 PNGs (AMO's recommended size; also the CWS-preferred
size), rendered from the real v0.8.0 popup/options CSS and the real
locale strings, with benefit-led captions.

**The AMO locale model (verified 2026-12-23):** AMO serves **one
screenshot set to every visitor, in every locale** — Extension Workshop
("Create an appealing listing"): "you can only load one set of
screenshots, although you can localize their descriptions." Captions are
the only localizable part, so a French-UI screenshot in the shared set
is seen by English visitors too.

**Upload 01–04 (EN-UI) to AMO, in this order — the first two carry the
listing's conversion:**

1. `01-hero-en.png` — value proposition + the live popup (toolbar badge strip)
2. `02-attention-en.png` — plain-language reasons, timeline, one-click outs
3. `03-options-en.png` — host rules, quiet badge, shortcuts
4. `04-privacy-en.png` — the zero-telemetry story

Then localize the captions (the only translatable part of screenshots):

| Image | English caption | Légende française |
| --- | --- | --- |
| `01-hero-en.png` | The popup: live status, attention list and lifetime stats — stalls are detected and fixed automatically. | La fenêtre : état en direct, liste d'attention et statistiques — les blocages sont détectés et corrigés automatiquement. |
| `02-attention-en.png` | Every failed download is explained in plain language, with its own timeline and one-click recovery hints. | Chaque échec s'explique en langage clair, avec son historique et des indices de récupération en un clic. |
| `03-options-en.png` | Settings: per-host rules, quiet badge, shortcuts, size cap — nothing that spends your bytes is on by default. | Paramètres : règles par domaine, badge silencieux, raccourcis, plafond de taille — rien de coûteux n'est activé par défaut. |
| `04-privacy-en.png` | Three permissions (downloads, storage, alarms), no network requests of its own, and full URLs never stored. | Trois permissions (downloads, storage, alarms), aucune requête réseau propre, jamais d'URL complète stockée. |

Paste the English captions in the listing editor's default state; switch
the editor's language to **Français** and paste the French captions for
the same images. The French name/summary/description for the same
language view are in [`amo-listing.md`](amo-listing.md) — French visitors
then get a fully French listing; only the images are shared (the store
norm).

`05-hero-fr.png` / `06-attention-fr.png` (the FR-UI shots) are **not**
for the AMO set — they are exactly what the Chrome Web Store's
per-locale sets want (max 5 per locale): EN = 01–04, FR = 05 + 06. The
brand tiles `cws-promo-small-440x280.png` and
`cws-promo-marquee-1400x560.png` slot into the CWS promo image fields.
Optional AMO variant, if you want the shared carousel to advertise the
localization: keep `05-hero-fr.png` as the **last** image with the
caption EN "Also available in French — the interface follows your
browser's language." / FR "Aussi en français — l'interface suit la langue
de votre navigateur." — a deliberate signal, visible to every locale.

`00-contact-sheet.png` (when present) is a review aid only — do not
upload it. Screenshot and caption changes are **listing edits** — they
upload no new version and do not restart the review queue (only a new
package upload does).

The binaries are generated alongside this doc and belong under
`docs/screenshots-v2/` (add them with a normal `git add` when committing —
they are not included in text-only PRs).
