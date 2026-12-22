# Unstall — AMO listing copy (ready to paste)

EN fields first, then FR. The summary must stay under 250 characters —
both below are well inside.

## English

**Name**

Unstall

**Summary**

A watchdog for your downloads: detects stalled transfers and restarts them
automatically — locally, no accounts, no telemetry.

**Description**

Browsers pause or interrupt big downloads silently. You leave a 2 GB file
downloading overnight, come back in the morning, and discover it died hours
ago. Unstall is the safety net that presses the retry button for you.

Every minute it samples your download queue and compares progress. No bytes
for 90 seconds (configurable) means "stalled", and a gentle ladder of fixes
kicks in:

1. resume — for downloads that ended up paused;
2. kick — pause + resume, the fix for in-progress-but-dead transfers (the
   common case). Servers that honor Range continue from the same byte;
3. restart — cancel and re-download, off by default because it discards
   partial bytes.

Safety rails, because an auto-retry tool that surprises people gets
uninstalled:

- never touches a download you paused yourself;
- bounded retries with backoff (30 s → 15 min), resetting on any progress;
- offline hold: no attempts and no counting while the network is down;
- per-domain circuit breaker: five exhausted downloads from one host stop
  auto-retries for 24 hours;
- zero host permissions — only "downloads", "storage" and "alarms". No
  network requests, no accounts, no telemetry; full URLs are never stored.

The toolbar badge counts downloads that need attention (red once anything
was given up), the popup shows live status and lifetime stats, and the
options page tunes the stall threshold and attempt budget.

Unstall works in English and French. It is open source (MIT) — the test
rig that reproduces stalling servers ships in the repository.

**Tags**

downloads, resume, retry, stall, watchdog, download manager, privacy

**Links**

Homepage: https://github.com/mohamedahmedzahi/unstall
Support site: https://github.com/mohamedahmedzahi/unstall/issues

**Contributions URL** (Additional Details section of Edit Product Page)

https://github.com/sponsors/mohamedahmedzahi — set this up *after* the
GitHub Sponsors profile is approved. GitHub Sponsors pays out to Tunisia
via a local bank account, so no PayPal/international card is required.

**Screenshots**

`docs/screenshots-v2/01-hero-en.png` … `04-privacy-en.png` — the v2 set,
1280×800. AMO serves one screenshot set to every locale; captions are the
only translatable part — paste the EN + FR captions from
[`amo-submission-v0.8.0.md`](amo-submission-v0.8.0.md).

---

## Français

**Nom**

Unstall

**Résumé**

Un chien de garde pour vos téléchargements : détecte les transferts bloqués
et les relance automatiquement — en local, sans compte, sans télémétrie.

**Description**

Les navigateurs interrompent silencieusement les gros téléchargements. Vous
lancez un fichier de 2 Go pour la nuit, et au matin vous découvrez qu'il est
mort depuis des heures. Unstall est le filet de sécurité qui appuie sur le
bouton Réessayer à votre place.

Chaque minute, il échantillonne la file de téléchargements et compare la
progression. Aucun octet pendant 90 secondes (configurable) signifie
« bloqué », et une échelle de correctifs progressifs se déclenche :

1. resume — pour les téléchargements mis en pause ;
2. kick — pause puis reprise, le correctif pour les transferts morts en
   cours (le cas le plus fréquent). Les serveurs compatibles Range
   reprennent au même octet ;
3. redémarrage complet — annulation et re-téléchargement, désactivé par
   défaut car il perd les octets déjà reçus.

Des garde-fous, car un outil de relance automatique qui surprend ses
utilisateurs finit désinstallé :

- ne touche jamais un téléchargement que vous avez mis en pause vous-même ;
- tentatives bornées avec temporisation croissante (30 s → 15 min),
  remises à zéro au moindre progrès ;
- attente hors ligne : aucun essai ni comptage pendant que le réseau est
  coupé ;
- disjoncteur par domaine : cinq téléchargements abandonnés sur un même
  hôte suspendent les relances automatiques pendant 24 heures ;
- aucune permission d'hôte — seulement « downloads », « storage » et
  « alarms ». Aucune requête réseau, aucun compte, aucune télémétrie ; les
  URL complètes ne sont jamais stockées.

Le badge de la barre d'outils compte les téléchargements nécessitant votre
attention (rouge dès qu'un abandon a eu lieu), la fenêtre affiche l'état en
direct et les statistiques, et la page des paramètres ajuste le seuil de
blocage et le budget de tentatives.

Unstall fonctionne en anglais et en français. Code source ouvert (MIT) — le
banc d'essai qui simule des serveurs qui bloquent est inclus dans le dépôt.

**Mots-clés**

téléchargements, reprise, relance, bloqué, vie privée

**Captures d'écran**

Sur AMO : les mêmes images que la version anglaise
(`docs/screenshots-v2/01…04`), avec les légendes françaises de
[`amo-submission-v0.8.0.md`](amo-submission-v0.8.0.md). Les captures
d'interface française (`docs/screenshots-v2/05-hero-fr.png`,
`06-attention-fr.png`) servent au Chrome Web Store, où les jeux
d'images sont bien par langue.
