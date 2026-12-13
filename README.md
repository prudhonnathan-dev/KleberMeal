# KléberMeal

Mini-application web mobile (PWA) 100 % gratuite et automatisée affichant les menus hebdomadaires du restaurant scolaire du **Lycée Kléber (Strasbourg)** à partir de [lycee-kleber.com.fr/restauration](https://lycee-kleber.com.fr/restauration/).

**Application en ligne** : https://prudhonnathan-dev.github.io/KleberMeal/

## Fonctionnement

- **Scraping & parsing automatique** (`scripts/fetch_menu.py`) : détecte dynamiquement les menus hebdomadaires publiés (images JPG/PNG, PDF ou DOCX), extrait la grille jour par jour (Midi / Soir, Entrées / Plats / Dessert), génère une fiche originale HD (`docs/assets/*.png`), récupère les liens d'allergènes et de réservation, puis nettoie les anciennes semaines.
- **Mise à jour automatique** (`.github/workflows/update-menu.yml`) : GitHub Actions s'exécute deux fois par jour (matin et fin d'après-midi, heure de Paris) ainsi qu'à la demande (`workflow_dispatch`), et ne pousse un commit que si `docs/menu.json` ou `docs/assets/` a changé.
- **PWA mobile hors ligne** (`docs/`) : sélection automatique de la semaine en cours (ou la plus proche), du jour actuel (bascule sur lundi de la semaine suivante le dimanche si disponible) et du service pertinent (`Midi` avant 14h30, `Soir` après 14h30, heure de Paris), bascule instantanée vers la **Fiche HD** zoomable, mode clair/sombre automatique et cache Service Worker.

## Structure du dépôt

```text
.
├── .github/workflows/update-menu.yml
├── scripts/fetch_menu.py
├── requirements.txt
├── docs/
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   ├── manifest.json
│   ├── sw.js
│   ├── icon.svg
│   ├── menu.json
│   └── assets/
└── README.md
```

## Déploiement GitHub Pages (`/docs`)

1. Dans le dépôt GitHub, ouvrez **Settings → Pages**.
2. Sous **Build and deployment**, sélectionnez **Deploy from a branch**, branche **`main`**, dossier **`/docs`**.
3. L'application est accessible sur : https://prudhonnathan-dev.github.io/KleberMeal/
4. Pour déclencher manuellement une mise à jour immédiate : **Actions → Mise à jour du menu Lycée Kléber → Run workflow**.

## Installer l'appli sur l'écran d'accueil du téléphone

### iPhone / iPad (Safari)
1. Ouvrez l'URL GitHub Pages dans **Safari**.
2. Touchez le bouton **Partager** (carré avec flèche vers le haut).
3. Choisissez **Sur l'écran d'accueil**, puis **Ajouter**.

### Android (Chrome)
1. Ouvrez l'URL GitHub Pages dans **Chrome**.
2. Touchez le menu **⋮** en haut à droite (ou la bannière d'installation).
3. Choisissez **Installer l'application** ou **Ajouter à l'écran d'accueil**.

## Exécution locale (optionnel)

```bash
# Prérequis Ubuntu/Debian : sudo apt-get install tesseract-ocr tesseract-ocr-fra
pip install -r requirements.txt
python3 scripts/fetch_menu.py
python3 -m http.server 8000 --directory docs
```
