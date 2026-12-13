# KléberMeal

Mini-application web mobile & ordinateur (PWA) 100 % gratuite et automatisée affichant les menus hebdomadaires du restaurant scolaire du **Lycée Kléber (Strasbourg)** à partir de [lycee-kleber.com.fr/restauration](https://lycee-kleber.com.fr/restauration/).

**Application en ligne** : https://prudhonnathan-dev.github.io/KleberMeal/

## Fonctionnalités

- **Scraping & parsing automatisés** (`scripts/fetch_menu.py` + `.github/workflows/update-menu.yml`) : détecte dynamiquement les menus publiés (JPG/PNG, PDF ou DOCX), extrait Midi & Soir jour par jour, génère la fiche HD (`docs/assets/*.png`), récupère les liens d'allergènes et de réservation Alise, et se met à jour 2 fois par jour via GitHub Actions.
- **Interface claire mobile & ordinateur** (`docs/`) : palette blanche lumineuse (avec bouton clair/sombre), vues *Jour* (Midi & Soir côte à côte sur ordinateur), *Semaine* (grille complète) et *Fiche HD* zoomable, fonctionnement hors ligne via Service Worker.
- **Notifications quotidiennes** : configurables dans l'appli via l'icône cloche (**1 rappel complet** à 07h25 par défaut ou **2 rappels séparés Midi / Soir**), compatibles Push natif (Cloudflare Worker gratuit) et `ntfy` (GitHub Actions).

## Structure du dépôt

```text
.
├── .github/workflows/
│   ├── update-menu.yml       # mise à jour auto 2x/jour des menus
│   └── daily-notify.yml      # rappel quotidien optionnel via ntfy
├── scripts/
│   ├── fetch_menu.py         # scraper + parseur + rendu HD
│   └── send_ntfy.py          # envoi ntfy (heure d'été/hiver auto)
├── worker/                   # Cloudflare Worker gratuit pour Web Push natif
│   ├── src/index.js
│   ├── src/webpush.js
│   ├── scripts/generate-vapid.mjs
│   └── wrangler.toml
├── docs/                     # PWA servie par GitHub Pages
│   ├── index.html
│   ├── styles.css
│   ├── config.js
│   ├── app.js
│   ├── manifest.json
│   ├── sw.js
│   ├── icon.svg / icon-192.png / icon-512.png
│   ├── menu.json
│   └── assets/
├── requirements.txt
└── README.md
```

## Installer KléberMeal sur votre téléphone

- **iPhone / iPad (Safari)** : ouvrez https://prudhonnathan-dev.github.io/KleberMeal/ → **Partager** → **Sur l'écran d'accueil** → **Ajouter**.
- **Android (Chrome)** : ouvrez https://prudhonnathan-dev.github.io/KleberMeal/ → menu **⋮** → **Installer l'application** (ou **Ajouter à l'écran d'accueil**).

## Activer les notifications à heure précise (ex. 7h25)

### Option 1 — Push natif directement depuis KléberMeal (recommandé, 100 % gratuit, heure exacte à la minute)

Fonctionne sur **iPhone (iOS 16.4+ une fois ajoutée à l'écran d'accueil)** et **Android**, avec l'icône KléberMeal et réglage de l'heure à la minute près dans l'appli (1 rappel complet ou 2 rappels Midi/Soir).

```bash
cd worker
npm install
npx wrangler login
npx wrangler kv namespace create SUBSCRIPTIONS
```

1. Copiez l'`id` KV retourné dans `worker/wrangler.toml` à la place de `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`.
2. Générez vos clés VAPID puis enregistrez les 3 secrets Cloudflare :

```bash
npm run generate-vapid
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put VAPID_SUBJECT   # ex: mailto:votre-email@exemple.fr
npx wrangler deploy
```

3. Copiez l'URL `https://klebermeal-push.<votre-compte>.workers.dev` affichée à la fin :
   - soit dans `docs/config.js` (`pushApiUrl: "https://..."`) puis poussez sur `main` (valable pour tous vos appareils),
   - soit directement dans l'appli (icône cloche → *Serveur Push gratuit*).
4. Dans l'appli installée sur votre téléphone, ouvrez la cloche **🔔**, choisissez **07:25** (ou 2 rappels Midi/Soir), puis touchez **Activer les rappels** et **Tester**.

### Option 2 — Alternative rapide via `ntfy` + GitHub Actions (zéro compte Cloudflare)

1. Installez l'application gratuite **ntfy** (iOS / Android) et abonnez-vous à un nom de sujet privé unique (ex. `klebermeal-mon-code-secret`).
2. Sur GitHub : **Settings → Secrets and variables → Actions → New repository secret** :
   - Nom : `NTFY_TOPIC`
   - Valeur : `klebermeal-mon-code-secret`
3. *(Optionnel)* Pour recevoir **2 notifications séparées** (Midi le matin + Soir à 17h) au lieu d'une seule notification complète à ~7h25, créez une variable dans l'onglet **Variables** : `NTFY_MODE` = `split`.
4. Testez immédiatement dans **Actions → Notification quotidienne ntfy → Run workflow**.

## Exécution locale (optionnel)

```bash
# Prérequis Ubuntu/Debian : sudo apt-get install tesseract-ocr tesseract-ocr-fra
pip install -r requirements.txt
python3 scripts/fetch_menu.py
python3 -m http.server 8000 --directory docs
```
