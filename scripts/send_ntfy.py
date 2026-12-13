#!/usr/bin/env python3
"""
Envoie le menu du jour de KléberMeal via ntfy.sh (alternatif 100 % gratuit via GitHub Actions).

- Lit docs/menu.json et sélectionne le jour courant en heure de Paris (Europe/Paris).
- Gère automatiquement le passage heure d'été / heure d'hiver grâce à --expect-paris-hour.
- Modes supportés :
    * both : 1 notification complète (Midi + Soir)
    * midi : notification dédiée au déjeuner
    * soir : notification dédiée au dîner
- Ne fait jamais échouer le workflow si le secret NTFY_TOPIC n'est pas configuré ou pendant les vacances.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import requests

PARIS_TZ = ZoneInfo("Europe/Paris")
ROOT_DIR = Path(__file__).resolve().parent.parent
MENU_JSON_PATH = ROOT_DIR / "docs" / "menu.json"
DEFAULT_APP_URL = "https://prudhonnathan-dev.github.io/KleberMeal/"
DEFAULT_NTFY_SERVER = "https://ntfy.sh"


def find_day(menu_data: dict[str, Any], iso_date: str, force_latest: bool = False) -> dict[str, Any] | None:
    weeks = menu_data.get("weeks") or []
    for week in weeks:
        for day in week.get("days") or []:
            if day.get("date") == iso_date:
                return day
    if force_latest and weeks and weeks[0].get("days"):
        return weeks[0]["days"][0]
    return None


def summarize_main(svc: dict[str, Any] | None) -> str:
    if not svc:
        return ""
    if svc.get("plats"):
        return ", ".join(svc["plats"])
    if svc.get("entrees"):
        return ", ".join(svc["entrees"])
    return ""


def build_message(day: dict[str, Any], mode: str, app_url: str) -> tuple[str, str, str] | None:
    base_url = app_url if app_url.endswith("/") else f"{app_url}/"
    label = f"{day['label']} {day['date_short']}"

    if mode in ("midi", "soir"):
        is_midi = mode == "midi"
        svc = day.get(mode) or {}
        lines = []
        if svc.get("entrees"):
            lines.append(f"🥗 {', '.join(svc['entrees'])}")
        if svc.get("plats"):
            lines.append(f"🍽️ {', '.join(svc['plats'])}")
        if svc.get("desserts"):
            lines.append(f"🍰 {', '.join(svc['desserts'])}")
        if not lines:
            return None
        prefix = "☀️ Midi" if is_midi else "🌙 Soir"
        return (f"{prefix} · {label}", "\n".join(lines), f"{base_url}?service={mode}")

    # mode == "both"
    midi_main = summarize_main(day.get("midi"))
    soir_main = summarize_main(day.get("soir"))
    desserts: list[str] = []
    for svc_key in ("midi", "soir"):
        for item in (day.get(svc_key) or {}).get("desserts") or []:
            if item and item not in desserts:
                desserts.append(item)

    lines = []
    if midi_main:
        lines.append(f"☀️ Midi · {midi_main}")
    if soir_main:
        lines.append(f"🌙 Soir · {soir_main}")
    if desserts:
        lines.append(f"🍰 {' · '.join(desserts)}")
    if not lines:
        return None
    return (f"Menu du {day['label'].lower()} {day['date_short']}", "\n".join(lines), base_url)


def main() -> int:
    parser = argparse.ArgumentParser(description="Envoie le menu du jour KléberMeal sur ntfy.")
    parser.add_argument("--mode", choices=["both", "midi", "soir"], default="both")
    parser.add_argument(
        "--expect-paris-hour",
        type=int,
        default=None,
        help="N'envoie que si l'heure courante Europe/Paris correspond (gère l'heure d'été/hiver).",
    )
    parser.add_argument(
        "--force-latest",
        action="store_true",
        help="Utilise le premier jour disponible si aucun menu n'existe pour aujourd'hui (pratique pour tester).",
    )
    parser.add_argument("--dry-run", action="store_true", help="Affiche la notification sans l'envoyer.")
    args = parser.parse_args()

    now_paris = dt.datetime.now(PARIS_TZ)
    if args.expect_paris_hour is not None and now_paris.hour != args.expect_paris_hour:
        print(
            f"[send_ntfy] Heure Paris actuelle = {now_paris.strftime('%H:%M')} "
            f"(attendu {args.expect_paris_hour:02d}h) — exécution ignorée (DST)."
        )
        return 0

    topic = os.environ.get("NTFY_TOPIC", "").strip().strip("/")
    if not topic and not args.dry_run:
        print("[send_ntfy] Secret NTFY_TOPIC non configuré — envoi ignoré.")
        return 0

    if not MENU_JSON_PATH.exists():
        print(f"[send_ntfy] Fichier introuvable : {MENU_JSON_PATH}", file=sys.stderr)
        return 1

    menu_data = json.loads(MENU_JSON_PATH.read_text(encoding="utf-8"))
    day = find_day(menu_data, now_paris.date().isoformat(), force_latest=args.force_latest)
    if not day:
        print(f"[send_ntfy] Aucun menu publié pour le {now_paris.date().isoformat()} — rien envoyé.")
        return 0

    app_url = os.environ.get("APP_URL", DEFAULT_APP_URL).strip() or DEFAULT_APP_URL
    built = build_message(day, args.mode, app_url)
    if not built:
        print(f"[send_ntfy] Menu vide pour le mode '{args.mode}' — rien envoyé.")
        return 0

    title, body, click_url = built
    if args.dry_run:
        print(f"[DRY RUN] Title: {title}")
        print(f"[DRY RUN] Click: {click_url}")
        print(f"[DRY RUN] Body:\n{body}")
        return 0

    server = os.environ.get("NTFY_SERVER", DEFAULT_NTFY_SERVER).strip().rstrip("/")
    url = f"{server}/{topic}"
    headers = {
        "Title": title.encode("utf-8"),
        "Click": click_url,
        "Tags": "fork_and_knife",
        "Icon": f"{app_url.rstrip('/')}/icon-192.png",
        "Priority": "default",
    }
    resp = requests.post(url, data=body.encode("utf-8"), headers=headers, timeout=20)
    resp.raise_for_status()
    print(f"[send_ntfy] Notification envoyée sur {server}/{topic[:3]}*** ({title}).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
