#!/usr/bin/env python3
"""
Scraper et parseur automatisé des menus du restaurant scolaire du Lycée Kléber (Strasbourg).

- Inspecte dynamiquement https://lycee-kleber.com.fr/restauration/
- Détecte tous les menus hebdomadaires (images JPG/PNG, PDF ou DOCX), les fiches allergènes
  et le lien de réservation / rechargement.
- Extrait les plats structurés par jour (Lundi à Samedi) et par service (Midi / Soir)
  en préservant la fidélité des intitulés et en recolant proprement les retours à la ligne.
- Génère des rendus PNG haute définition (~200 DPI) dans docs/assets/ + conserve une copie
  du fichier original + nettoie automatiquement les anciennes semaines retirées du site.
- Produit docs/menu.json trié intelligemment (gestion du passage d'année, semaine ISO en cours en premier)
  et horodaté en heure de Paris (Europe/Paris).
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import sys
import unicodedata
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse
from zoneinfo import ZoneInfo

import pymupdf as fitz  # PyMuPDF
import numpy as np
import pytesseract
import requests
from bs4 import BeautifulSoup
from docx import Document
from PIL import Image, ImageOps

SOURCE_URL = "https://lycee-kleber.com.fr/restauration/"
PARIS_TZ = ZoneInfo("Europe/Paris")
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 "
    "KleberMenuBot/1.0"
)
REQUEST_TIMEOUT = 25
PDF_RENDER_DPI = 200

ROOT_DIR = Path(__file__).resolve().parent.parent
DOCS_DIR = ROOT_DIR / "docs"
ASSETS_DIR = DOCS_DIR / "assets"
MENU_JSON_PATH = DOCS_DIR / "menu.json"

MONTHS_FR_SHORT = {
    1: "janv.",
    2: "févr.",
    3: "mars",
    4: "avr.",
    5: "mai",
    6: "juin",
    7: "juil.",
    8: "août",
    9: "sept.",
    10: "oct.",
    11: "nov.",
    12: "déc.",
}

DAYS_META = [
    ("lundi", "Lundi", "Lun", 1),
    ("mardi", "Mardi", "Mar", 2),
    ("mercredi", "Mercredi", "Mer", 3),
    ("jeudi", "Jeudi", "Jeu", 4),
    ("vendredi", "Vendredi", "Ven", 5),
    ("samedi", "Samedi", "Sam", 6),
]
DAY_KEY_BY_NORM = {key: meta for key, *rest in DAYS_META for meta in [(key, *rest)]}

# Connectors at the end of a line that always indicate the phrase continues on the next line.
TRAILING_CONNECTORS = {
    "de",
    "d'",
    "d’",
    "du",
    "des",
    "au",
    "aux",
    "à",
    "a",
    "et",
    "ou",
    "en",
    "avec",
    "sans",
    "sur",
    "sous",
    "par",
    "pour",
    "la",
    "le",
    "les",
    "l'",
    "l’",
    "sauce",
    "crème",
    "creme",
    "façon",
    "facon",
    "style",
    "goût",
    "gout",
    "parfum",
    "garam",
}

# Prefixes at the start of a line that continue the previous dish.
LEADING_CONTINUATION_WORDS = (
    "aux ",
    "au ",
    "à ",
    "et ",
    "ou ",
    "avec ",
    "sans ",
    "de ",
    "d'",
    "d’",
    "du ",
    "des ",
    "en ",
    "sur ",
)

# Single-word trailing adjectives / modifiers that continue the previous dish.
SINGLE_WORD_CONTINUATIONS = {
    "végan",
    "vegan",
    "végétarien",
    "végétarienne",
    "vegetarien",
    "vegetarienne",
    "bio",
    "maison",
    "frais",
    "fraîche",
    "fraiche",
    "rouges",
    "rouge",
    "verts",
    "vert",
    "blancs",
    "blanc",
    "noirs",
    "noir",
    "chaud",
    "chaude",
    "froid",
    "froide",
    "nature",
    "rôti",
    "rôtie",
    "roti",
    "rotie",
    "grillé",
    "grillée",
    "grille",
    "grillee",
    "pané",
    "panée",
    "glacé",
    "glacée",
    "masslam",
    "masala",
    "tomate",
    "citron",
    "agrumes",
    "marrons",
    "champignons",
    "charcutière",
    "charcutiére",
    "charcutiere",
    "framboises",
    "croutons",
    "croûtons",
    "miel",
    "moutarde",
    "curry",
    "ciboulette",
    "persillade",
    "estragon",
    "provencale",
    "provençale",
    "normande",
    "forestière",
    "forestiere",
    "bolognaise",
    "carbonara",
    "napolitaine",
    "béchamel",
    "bechamel",
}

# Dish openers that strongly suggest a brand-new menu item even after a wide line.
NEW_DISH_OPENERS = (
    "salade",
    "soupe",
    "potage",
    "velouté",
    "veloute",
    "pizza",
    "gratin",
    "quiche",
    "tarte",
    "poulet",
    "porc",
    "bœuf",
    "boeuf",
    "veau",
    "dinde",
    "canard",
    "poisson",
    "merlu",
    "colin",
    "saumon",
    "cabillaud",
    "filet",
    "escalope",
    "cordon",
    "steak",
    "rôti",
    "roti",
    "sauté",
    "saute",
    "blanquette",
    "couscous",
    "lasagne",
    "pâtes",
    "pates",
    "spaghetti",
    "riz",
    "semoule",
    "purée",
    "puree",
    "frites",
    "haricot",
    "lentille",
    "petit pois",
    "petits pois",
    "brocoli",
    "chou",
    "carotte",
    "légumes",
    "legumes",
    "pdt",
    "pommes de terre",
    "bar à",
    "yaourt",
    "compote",
    "fruit",
    "fromage",
    "dessert",
    "mousse",
    "gâteau",
    "gateau",
    "biscuit",
    "flan",
    "crème",
    "creme",
    "glace",
    "barre glac",
    "smoothie",
    "assiette",
    "plateau",
    "galette",
    "fallafel",
    "falafel",
    "nugget",
    "gnocchi",
    "farfalle",
    "coquillette",
    "tagliatelle",
    "h.vert",
    "charcuterie",
    "rillette",
    "kassler",
    "knack",
    "bouché",
    "boulette",
    "cuisse",
    "colombo",
    "dahl",
    "risotto",
    "émincé",
    "emince",
    "éminicé",
    "cœur de blé",
    "coeur de ble",
    "aubergine",
    "crevette",
    "clémentine",
    "ananas",
    "poire",
    "pomme",
    "banane",
    "orange",
    "opéra",
    "kinder",
    "mache",
    "mâche",
)


def strip_accents(text: str) -> str:
    return "".join(
        ch
        for ch in unicodedata.normalize("NFKD", text)
        if not unicodedata.combining(ch)
    )


def norm_key(text: str) -> str:
    return re.sub(r"\s+", " ", strip_accents(text).lower()).strip()


def clean_spaces(text: str) -> str:
    text = text.replace("\xa0", " ").replace("\u2009", " ").replace("\u202f", " ")
    text = text.replace("’", "'").replace("‘", "'")
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"\s+([,.;:!?])", r"\1", text)
    text = re.sub(r"'\s+", "'", text)
    return text


def format_dish_label(text: str) -> str:
    text = clean_spaces(text)
    if not text:
        return ""
    # Fix rare OCR acute/grave confusion on well-known French culinary words.
    text = re.sub(r"\bcharcutiére\b", "charcutière", text, flags=re.IGNORECASE)
    text = re.sub(r"\bforestiére\b", "forestière", text, flags=re.IGNORECASE)
    text = re.sub(r"\bboulangére\b", "boulangère", text, flags=re.IGNORECASE)
    # Capitalize the first alphabetic character while keeping acronyms (PDT, M&M'S) intact.
    if text[0].islower():
        text = text[0].upper() + text[1:]
    return text


def format_date_short(date_obj: dt.date) -> str:
    return f"{date_obj.day} {MONTHS_FR_SHORT[date_obj.month]}"


def format_date_range(start: dt.date, end: dt.date) -> str:
    if start.year == end.year and start.month == end.month:
        return f"{start.day} – {end.day} {MONTHS_FR_SHORT[end.month]} {end.year}"
    if start.year == end.year:
        return f"{start.day} {MONTHS_FR_SHORT[start.month]} – {end.day} {MONTHS_FR_SHORT[end.month]} {end.year}"
    return (
        f"{start.day} {MONTHS_FR_SHORT[start.month]} {start.year} – "
        f"{end.day} {MONTHS_FR_SHORT[end.month]} {end.year}"
    )


def normalize_year_token(raw_year: str, reference_year: int) -> int | None:
    """Corrige les coquilles d'année du type '20226' -> 2026 ou '26' -> 2026."""
    digits = re.sub(r"\D", "", raw_year)
    if len(digits) == 4:
        y = int(digits)
        if 2018 <= y <= reference_year + 2:
            return y
    if len(digits) == 2:
        return 2000 + int(digits)
    if len(digits) == 5 and digits.startswith("20"):
        # e.g. 20226 -> try removing one repeated digit
        candidates = []
        for i in range(len(digits)):
            cand = int(digits[:i] + digits[i + 1 :])
            if 2018 <= cand <= reference_year + 2:
                candidates.append(cand)
        if candidates:
            return min(candidates, key=lambda c: abs(c - reference_year))
    return None


def resolve_iso_year(
    iso_week: int,
    today: dt.date,
    title_text: str = "",
    url: str = "",
) -> int:
    """Détermine l'année ISO exacte d'un menu (gère le passage décembre -> janvier)."""
    # 1. Try explicit date range in document title (e.g. "du 30/11/2026 au 04/12/2026")
    date_matches = re.findall(
        r"(\d{1,2})\s*/\s*(\d{1,2})\s*/\s*(\d{2,5})", title_text
    )
    for d_str, m_str, y_str in date_matches:
        year = normalize_year_token(y_str, today.year)
        if year is None:
            continue
        try:
            parsed = dt.date(year, int(m_str), int(d_str))
            iso_y, iso_w, _ = parsed.isocalendar()
            if iso_w == iso_week:
                return iso_y
        except ValueError:
            continue

    # 2. Try WordPress upload path /wp-content/uploads/YYYY/MM/
    wp_match = re.search(r"/uploads/(20\d{2})/(\d{2})/", url)
    if wp_match:
        up_year = int(wp_match.group(1))
        up_month = int(wp_match.group(2))
        if up_month >= 11 and iso_week <= 6:
            return up_year + 1
        if up_month <= 2 and iso_week >= 48:
            return up_year - 1
        return up_year

    # 3. Fallback: pick ISO year in {Y-1, Y, Y+1} whose Monday is closest to today
    candidates: list[tuple[int, int]] = []
    for y in (today.year - 1, today.year, today.year + 1):
        try:
            mon = dt.date.fromisocalendar(y, iso_week, 1)
            candidates.append((abs((mon - today).days), y))
        except ValueError:
            continue
    if candidates:
        candidates.sort()
        return candidates[0][1]
    return today.isocalendar().year


def make_session() -> requests.Session:
    session = requests.Session()
    session.headers.update(
        {
            "User-Agent": USER_AGENT,
            "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.5",
        }
    )
    return session


def scrape_restauration_page(session: requests.Session) -> dict[str, Any]:
    """Récupère dynamiquement les liens de menus, allergènes, réservation et rappels."""
    resp = session.get(SOURCE_URL, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    resp.encoding = resp.apparent_encoding or "utf-8"

    soup = BeautifulSoup(resp.text, "html.parser")
    content = (
        soup.find("main")
        or soup.find(id="content")
        or soup.find("article")
        or soup
    )

    menu_candidates: list[dict[str, Any]] = []
    allergens: dict[str, dict[str, str]] = {}
    reservation_url: str | None = None
    notices: list[str] = []
    allergen_disclaimer: str | None = None

    # Extract notices and allergen disclaimer from page text
    for el in content.find_all(["p", "h2", "h3", "div"]):
        # Only inspect leaf-ish blocks to avoid duplicating parent containers
        if el.find(["p", "h2", "h3", "table", "ul"]):
            continue
        txt = clean_spaces(el.get_text(" ", strip=True))
        if not txt:
            continue
        low = norm_key(txt)
        if "pas de reservation" in low or "pas de carte" in low:
            cleaned_notice = re.sub(r"^[-\s–—]+", "", txt).strip()
            if cleaned_notice and cleaned_notice not in notices:
                notices.append(cleaned_notice)
        if "allergenes sont susceptibles" in low:
            allergen_disclaimer = re.sub(
                r"^ATTENTION\s*:\s*", "", txt, flags=re.IGNORECASE
            ).strip()
            if allergen_disclaimer:
                allergen_disclaimer = (
                    allergen_disclaimer[0].upper() + allergen_disclaimer[1:]
                )

    supported_exts = {".jpg", ".jpeg", ".png", ".webp", ".pdf", ".docx"}
    excluded_keywords = (
        "allerg",
        "guide",
        "tarif",
        "fonctionnement",
        "flyer",
        "voyage",
        "internes",
        "reglement",
        "charte",
    )

    seen_menu_urls: set[str] = set()
    for a in content.find_all("a", href=True):
        href = urljoin(SOURCE_URL, a["href"].strip())
        txt = clean_spaces(a.get_text(" ", strip=True))
        low_txt = norm_key(txt)
        low_href = href.lower()
        img = a.find("img")
        img_hint = ""
        if img:
            img_hint = f"{img.get('src', '')} {img.get('alt', '')}".lower()

        # Reservation / payment portal (Alise / PaiementDP / Turboself)
        if not reservation_url and any(
            k in (low_href + " " + low_txt + " " + img_hint)
            for k in ("paiementdp", "alise", "turboself", "rechargement")
        ):
            reservation_url = href
            continue

        # Allergen documents (Midi / Soir)
        if "allerg" in low_txt or "allerg" in low_href:
            if "midi" in low_txt or "midi" in low_href:
                allergens["midi"] = {
                    "label": "Allergènes Midi",
                    "raw_label": txt or "Allergènes Midi",
                    "url": href,
                }
            elif "soir" in low_txt or "soir" in low_href:
                allergens["soir"] = {
                    "label": "Allergènes Soir",
                    "raw_label": txt or "Allergènes Soir",
                    "url": href,
                }
            continue

        # Weekly menus
        parsed_path = urlparse(href).path
        ext = Path(parsed_path).suffix.lower()
        if ext not in supported_exts:
            continue
        if any(bad in low_txt or bad in low_href for bad in excluded_keywords):
            continue

        week_num: int | None = None
        m_txt = re.search(r"semaine\s*(?:n[°o]?\s*)?(\d{1,2})\b", low_txt)
        if m_txt:
            week_num = int(m_txt.group(1))
        else:
            m_url = re.search(
                r"(?:menu|semaine)[-_.\s]*(?:s)?(\d{1,2})\b",
                Path(parsed_path).stem.lower(),
            )
            if m_url and ("menu" in low_txt or "menu" in low_href or "semaine" in low_txt):
                week_num = int(m_url.group(1))

        if week_num is not None and 1 <= week_num <= 53:
            if href not in seen_menu_urls:
                seen_menu_urls.add(href)
                menu_candidates.append(
                    {
                        "week": week_num,
                        "link_text": txt or f"Menu semaine {week_num}",
                        "url": href,
                        "ext": ext.lstrip("."),
                    }
                )

    return {
        "menu_links": menu_candidates,
        "allergens": allergens,
        "allergen_disclaimer": allergen_disclaimer
        or "Les allergènes sont susceptibles d'être modifiés, merci de se référer au panneau d'affichage à la restauration scolaire.",
        "reservation_url": reservation_url,
        "notices": notices,
    }


def merge_wrapped_lines(
    lines_with_metrics: list[dict[str, Any]],
) -> list[str]:
    """
    Reconstitue les intitulés de plats coupés sur plusieurs lignes dans une cellule étroite.
    Combine règles syntaxiques françaises (prépositions, adjectifs finaux) et géométrie
    de largeur de ligne (retour à la ligne automatique en bord de cellule).
    """
    if not lines_with_metrics:
        return []

    merged: list[dict[str, Any]] = []
    for item in lines_with_metrics:
        text = clean_spaces(item["text"])
        if not text:
            continue
        w_ratio = float(item.get("w_ratio", 0.0))
        first_word_ratio = float(item.get("first_word_ratio", 0.0))

        if not merged:
            merged.append({"text": text, "w_ratio": w_ratio})
            continue

        prev = merged[-1]
        prev_text = prev["text"]
        prev_low = prev_text.lower()
        cur_low = text.lower()
        prev_last_word = prev_low.split()[-1].strip(".,;:/()")
        cur_words = cur_low.split()

        should_join = False

        # Rule 1: Previous line ends with a French connector / dangling word
        if prev_last_word in TRAILING_CONNECTORS or prev_low.endswith(("d'", "l'", "à la")):
            should_join = True
        # Rule 2: Current line starts with a lowercase French preposition/conjunction
        elif text[0].islower() and any(
            cur_low.startswith(pref) for pref in LEADING_CONTINUATION_WORDS
        ):
            should_join = True
        # Rule 3: Current line is a single trailing qualifier/modifier word
        elif len(cur_words) == 1 and cur_words[0].strip(".,;:") in SINGLE_WORD_CONTINUATIONS:
            should_join = True
        # Rule 4: Geometric soft line-wrap (previous line filled the cell width and
        # a single trailing word overflowed onto the next line)
        elif (
            len(cur_words) == 1
            and prev["w_ratio"] >= 0.85
            and (prev["w_ratio"] + first_word_ratio) >= 0.98
            and not any(cur_low.startswith(op) for op in NEW_DISH_OPENERS)
        ):
            should_join = True

        if should_join:
            sep = "" if prev_text.endswith("'") else " "
            prev["text"] = clean_spaces(prev_text + sep + text)
            prev["w_ratio"] = w_ratio
        else:
            merged.append({"text": text, "w_ratio": w_ratio})

    return [format_dish_label(m["text"]) for m in merged if format_dish_label(m["text"])]


def find_line_peaks(
    profile: np.ndarray, threshold: float, min_gap: int = 15
) -> list[int]:
    """Trouve les centres des lignes de grille noires à partir d'un profil de densité."""
    indices = np.where(profile > threshold)[0]
    if len(indices) == 0:
        return []
    groups: list[list[int]] = []
    cur = [int(indices[0])]
    for idx in indices[1:]:
        idx_i = int(idx)
        if idx_i - cur[-1] <= min_gap:
            cur.append(idx_i)
        else:
            groups.append(cur)
            cur = [idx_i]
    groups.append(cur)
    return [int(round(sum(g) / len(g))) for g in groups]


def ocr_image_cell(
    img_gray: Image.Image,
    box: tuple[int, int, int, int],
    pad: int = 10,
    upscale: int = 2,
) -> list[dict[str, Any]]:
    """Exécute Tesseract FRA sur une cellule découpée avec mesures géométriques par ligne."""
    x0, y0, x1, y1 = box
    if x1 - x0 <= pad * 2 + 8 or y1 - y0 <= pad * 2 + 8:
        return []

    crop = img_gray.crop((x0 + pad, y0 + pad, x1 - pad, y1 - pad))
    arr = np.array(crop)

    # Fast skip for completely blank cells (no dark ink pixels)
    if int((arr < 135).sum()) < 18:
        return []

    # High-contrast linear stretch: pastel cell backgrounds (>185) -> pure white (255),
    # crisp dark typography (<120) -> pure black (0).
    norm = np.clip((arr.astype(np.float32) - 60.0) * (255.0 / 115.0), 0, 255).astype(
        np.uint8
    )
    proc = Image.fromarray(norm)
    if upscale > 1:
        proc = proc.resize(
            (proc.width * upscale, proc.height * upscale),
            Image.Resampling.LANCZOS,
        )
    border = 32
    cell_w = max(1, proc.width)
    proc = ImageOps.expand(proc, border=border, fill=255)

    data = pytesseract.image_to_data(
        proc,
        lang="fra",
        config="--psm 6",
        output_type=pytesseract.Output.DICT,
    )

    lines_map: dict[tuple[int, int, int], dict[str, Any]] = {}
    order: list[tuple[int, int, int]] = []
    for i, raw_tok in enumerate(data["text"]):
        tok = raw_tok.strip()
        if not tok:
            continue
        # Ignore isolated 1-char vertical bar artifacts from borders
        if tok in {"|", "¦", "_", "—"}:
            continue
        key = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
        left = int(data["left"][i]) - border
        width = int(data["width"][i])
        right = left + width
        top = int(data["top"][i]) - border
        if key not in lines_map:
            order.append(key)
            lines_map[key] = {
                "words": [tok],
                "first_word_w": width,
                "left": left,
                "right": right,
                "top": top,
            }
        else:
            lines_map[key]["words"].append(tok)
            lines_map[key]["left"] = min(lines_map[key]["left"], left)
            lines_map[key]["right"] = max(lines_map[key]["right"], right)

    order.sort(key=lambda k: lines_map[k]["top"])
    result: list[dict[str, Any]] = []
    for key in order:
        entry = lines_map[key]
        line_text = clean_spaces(" ".join(entry["words"]))
        if not line_text:
            continue
        result.append(
            {
                "text": line_text,
                "w_ratio": (entry["right"] - entry["left"]) / cell_w,
                "first_word_ratio": entry["first_word_w"] / cell_w,
            }
        )
    return result


def classify_course_header(text: str) -> str | None:
    low = norm_key(text)
    if "entree" in low:
        return "entrees"
    if "plat" in low or "garniture" in low:
        return "plats"
    if "dessert" in low or "fromage" in low:
        return "desserts"
    return None


def classify_day_label(text: str) -> tuple[str, str, str, int] | None:
    low = norm_key(text)
    for key, meta in DAY_KEY_BY_NORM.items():
        if key in low:
            return meta
    return None


def parse_menu_image(img: Image.Image) -> dict[str, Any]:
    """
    Détecte dynamiquement la grille du tableau (colonnes MIDI/SOIR, ENTREES/PLATS/DESSERT,
    lignes LUNDI..SAMEDI + CAFETERIA) et extrait chaque cellule par OCR parallèle.
    """
    img_gray = ImageOps.exif_transpose(img).convert("L")
    arr = np.array(img_gray)
    h, w = arr.shape
    dark = arr < 105

    # 1. Detect strong horizontal lines across the page width
    h_prof = dark.mean(axis=1)
    h_lines = find_line_peaks(h_prof, threshold=0.50, min_gap=max(12, int(h * 0.008)))

    if len(h_lines) < 5:
        return parse_menu_image_fallback(img_gray)

    # Identify title banner vs main table:
    # The title banner sits near the top (typically first two h_lines),
    # and the table starts at the first horizontal line below which vertical lines run down.
    title_text = ""
    table_h: list[int] = h_lines

    # Find vertical lines in the lower 65% of the page (where the day rows always live)
    body_y0 = h_lines[min(2, len(h_lines) - 1)]
    body_y1 = h_lines[-1]
    if body_y1 - body_y0 < int(h * 0.30):
        body_y0 = int(h * 0.25)
        body_y1 = int(h * 0.95)

    v_prof = dark[body_y0:body_y1, :].mean(axis=0)
    v_lines = find_line_peaks(v_prof, threshold=0.50, min_gap=max(15, int(w * 0.01)))

    if len(v_lines) < 4:
        return parse_menu_image_fallback(img_gray)

    # Separate title banner h-lines from table h-lines by checking vertical line continuity
    # between consecutive h-lines. Inside the table, the outer right vertical line v_lines[-1]
    # and column divider v_lines[1] are continuous dark pixels.
    table_start_idx = 0
    for idx in range(len(h_lines) - 1):
        y_a, y_b = h_lines[idx], h_lines[idx + 1]
        if y_b - y_a < 15:
            continue
        mid_span = dark[y_a + 4 : y_b - 4, :]
        # Check if inner vertical column lines exist in this band
        v_hits = sum(
            1
            for vx in v_lines[1:]
            if mid_span[:, max(0, vx - 3) : min(w, vx + 4)].any(axis=1).mean() > 0.65
        )
        if v_hits >= 2:
            table_start_idx = idx
            break

    table_h = h_lines[table_start_idx:]

    # Extract title from the banner above the table (cropping out side cliparts)
    banner_y0 = h_lines[0] if table_start_idx >= 2 else 0
    banner_y1 = h_lines[table_start_idx - 1] if table_start_idx >= 2 else table_h[0]
    if banner_y1 - banner_y0 > 20:
        title_lines = ocr_image_cell(
            img_gray,
            (int(w * 0.13), banner_y0, int(w * 0.865), banner_y1),
            pad=4,
            upscale=2,
        )
        title_text = clean_spaces(" ".join(l["text"] for l in title_lines))
        title_text = re.sub(r"[\s.|/\\]+$", "", title_text).strip()

    # Build OCR jobs for all cells in the table
    n_rows = len(table_h) - 1
    n_cols = len(v_lines) - 1
    jobs: list[tuple[int, int, tuple[int, int, int, int]]] = []
    for r in range(n_rows):
        for c in range(n_cols):
            jobs.append((r, c, (v_lines[c], table_h[r], v_lines[c + 1], table_h[r + 1])))

    grid: list[list[list[dict[str, Any]]]] = [
        [[] for _ in range(n_cols)] for _ in range(n_rows)
    ]

    with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 4)) as ex:
        fut_map = {
            ex.submit(ocr_image_cell, img_gray, box, 10, 2): (r, c)
            for r, c, box in jobs
        }
        for fut in concurrent.futures.as_completed(fut_map):
            r, c = fut_map[fut]
            grid[r][c] = fut.result()

    # Determine service (midi / soir) boundaries from header row 0 using merged-cell vertical dividers
    # Check which v_lines actually exist inside row 0 (e.g. MIDI spans v[1]..v[4], SOIR spans v[4]..v[7])
    row0_y0, row0_y1 = table_h[0], table_h[1]
    row0_band = dark[row0_y0 + 5 : max(row0_y0 + 6, row0_y1 - 5), :]
    active_row0_v = [
        idx
        for idx, vx in enumerate(v_lines)
        if row0_band[:, max(0, vx - 4) : min(w, vx + 5)].any(axis=1).mean() > 0.60
    ]

    # Map each column index -> ("midi" | "soir", "entrees" | "plats" | "desserts")
    col_service: dict[int, str] = {}
    if len(active_row0_v) >= 2:
        for s_idx in range(len(active_row0_v) - 1):
            c_start = active_row0_v[s_idx]
            c_end = active_row0_v[s_idx + 1]
            span_text = " ".join(
                l["text"] for c in range(c_start, c_end) for l in grid[0][c]
            )
            span_low = norm_key(span_text)
            service_name: str | None = None
            if "midi" in span_low or "dejeuner" in span_low:
                service_name = "midi"
            elif "soir" in span_low or "diner" in span_low:
                service_name = "soir"
            if service_name:
                for c in range(c_start, c_end):
                    col_service[c] = service_name

    # Find which row has ENTREES / PLATS / DESSERT headers
    course_row_idx = -1
    col_course: dict[int, str] = {}
    for r in range(min(3, n_rows)):
        detected: dict[int, str] = {}
        for c in range(n_cols):
            txt = " ".join(l["text"] for l in grid[r][c])
            course = classify_course_header(txt)
            if course:
                detected[c] = course
        if len(detected) >= 2:
            course_row_idx = r
            col_course = detected
            break

    # Fallback column service assignment if header row 0 was merged unusually
    if not col_service and col_course:
        seen_entrees = 0
        for c in sorted(col_course):
            if col_course[c] == "entrees":
                seen_entrees += 1
            col_service[c] = "soir" if seen_entrees >= 2 else "midi"

    days_parsed: list[dict[str, Any]] = []
    cafeteria_items: list[str] = []

    data_start_row = max(1, course_row_idx + 1)
    for r in range(data_start_row, n_rows):
        first_col_text = clean_spaces(" ".join(l["text"] for l in grid[r][0]))
        first_col_low = norm_key(first_col_text)

        if "cafet" in first_col_low:
            for c in range(1, n_cols):
                cafeteria_items.extend(merge_wrapped_lines(grid[r][c]))
            continue

        day_meta = classify_day_label(first_col_text)
        if not day_meta:
            continue

        day_key, day_label, day_short, weekday = day_meta
        day_obj: dict[str, Any] = {
            "key": day_key,
            "label": day_label,
            "short_label": day_short,
            "weekday": weekday,
            "midi": {"entrees": [], "plats": [], "desserts": []},
            "soir": {"entrees": [], "plats": [], "desserts": []},
        }

        for c in range(1, n_cols):
            service = col_service.get(c)
            course = col_course.get(c)
            if not service or not course:
                continue
            items = merge_wrapped_lines(grid[r][c])
            day_obj[service][course].extend(items)

        days_parsed.append(day_obj)

    return {
        "title": title_text,
        "modified": "modif" in norm_key(title_text),
        "days": days_parsed,
        "cafeteria": cafeteria_items,
    }


def parse_menu_image_fallback(img_gray: Image.Image) -> dict[str, Any]:
    """Repli OCR pleine page si un futur document ne comporte pas de grille standard."""
    txt = pytesseract.image_to_string(img_gray, lang="fra", config="--psm 6")
    lines = [clean_spaces(l) for l in txt.splitlines() if clean_spaces(l)]
    title = lines[0] if lines else ""
    days: list[dict[str, Any]] = []
    current_day: dict[str, Any] | None = None
    for line in lines[1:]:
        day_meta = classify_day_label(line)
        if day_meta and len(line) < 25:
            day_key, day_label, day_short, weekday = day_meta
            current_day = {
                "key": day_key,
                "label": day_label,
                "short_label": day_short,
                "weekday": weekday,
                "midi": {"entrees": [], "plats": [], "desserts": []},
                "soir": {"entrees": [], "plats": [], "desserts": []},
            }
            days.append(current_day)
        elif current_day is not None:
            current_day["midi"]["plats"].append(format_dish_label(line))
    return {
        "title": title,
        "modified": "modif" in norm_key(title),
        "days": days,
        "cafeteria": [],
    }


def parse_structured_table_rows(rows: list[list[str]], title_text: str = "") -> dict[str, Any]:
    """Parse une matrice de texte (issue d'un PDF natif ou d'un DOCX) en jours/services."""
    if not rows:
        return {"title": title_text, "modified": "modif" in norm_key(title_text), "days": [], "cafeteria": []}

    col_service: dict[int, str] = {}
    col_course: dict[int, str] = {}
    course_row_idx = -1

    for r_idx, row in enumerate(rows[:4]):
        low_cells = [norm_key(c or "") for c in row]
        if any("midi" in c or "dejeuner" in c for c in low_cells) or any(
            "soir" in c or "diner" in c for c in low_cells
        ):
            cur_service: str | None = None
            for c_idx, cell in enumerate(low_cells):
                if "midi" in cell or "dejeuner" in cell:
                    cur_service = "midi"
                elif "soir" in cell or "diner" in cell:
                    cur_service = "soir"
                if cur_service:
                    col_service[c_idx] = cur_service
        detected = {
            c_idx: classify_course_header(cell)
            for c_idx, cell in enumerate(row)
            if classify_course_header(cell or "")
        }
        if len(detected) >= 2:
            course_row_idx = r_idx
            col_course = {k: v for k, v in detected.items() if v is not None}

    if not col_service and col_course:
        seen_entrees = 0
        for c_idx in sorted(col_course):
            if col_course[c_idx] == "entrees":
                seen_entrees += 1
            col_service[c_idx] = "soir" if seen_entrees >= 2 else "midi"

    days_parsed: list[dict[str, Any]] = []
    cafeteria_items: list[str] = []

    for row in rows[max(0, course_row_idx + 1) :]:
        if not row:
            continue
        first_cell = clean_spaces(row[0] or "")
        if "cafet" in norm_key(first_cell):
            for cell in row[1:]:
                for line in (cell or "").splitlines():
                    formatted = format_dish_label(line)
                    if formatted:
                        cafeteria_items.append(formatted)
            continue

        day_meta = classify_day_label(first_cell)
        if not day_meta:
            continue

        day_key, day_label, day_short, weekday = day_meta
        day_obj: dict[str, Any] = {
            "key": day_key,
            "label": day_label,
            "short_label": day_short,
            "weekday": weekday,
            "midi": {"entrees": [], "plats": [], "desserts": []},
            "soir": {"entrees": [], "plats": [], "desserts": []},
        }
        for c_idx in range(1, len(row)):
            service = col_service.get(c_idx)
            course = col_course.get(c_idx)
            if not service or not course:
                continue
            raw_lines = [
                {"text": l, "w_ratio": 0.0, "first_word_ratio": 0.0}
                for l in (row[c_idx] or "").splitlines()
                if clean_spaces(l)
            ]
            day_obj[service][course].extend(merge_wrapped_lines(raw_lines))
        days_parsed.append(day_obj)

    return {
        "title": title_text,
        "modified": "modif" in norm_key(title_text),
        "days": days_parsed,
        "cafeteria": cafeteria_items,
    }


def save_hd_png(img: Image.Image, target_path: Path) -> None:
    """Enregistre une image HD optimisée (palette adaptative 256 couleurs pour un rendu net et léger)."""
    rgb = ImageOps.exif_transpose(img).convert("RGB")
    # Limit extreme widths while keeping ~200 DPI A4 landscape crispness (2481px wide)
    max_dim = 2600
    if max(rgb.size) > max_dim:
        rgb.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
    quantized = rgb.quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    quantized.save(target_path, format="PNG", optimize=True)


def parse_pdf_file(pdf_path: Path, asset_prefix: str) -> tuple[dict[str, Any], list[str]]:
    """Rend chaque page PDF en PNG 200 DPI et extrait les tableaux (natif ou OCR si scanné)."""
    doc = fitz.open(pdf_path)
    page_assets: list[str] = []
    rendered_images: list[Image.Image] = []
    all_text_parts: list[str] = []
    native_table_rows: list[list[str]] = []

    zoom = PDF_RENDER_DPI / 72.0
    mat = fitz.Matrix(zoom, zoom)

    for page_idx, page in enumerate(doc, start=1):
        pix = page.get_pixmap(matrix=mat, alpha=False)
        pil_img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
        rendered_images.append(pil_img)

        out_name = f"{asset_prefix}-page-{page_idx}.png"
        save_hd_png(pil_img, ASSETS_DIR / out_name)
        page_assets.append(f"assets/{out_name}")

        all_text_parts.append(page.get_text("text") or "")
        try:
            tables = page.find_tables()
            for tbl in tables.tables:
                extracted = tbl.extract()
                if extracted:
                    native_table_rows.extend(
                        [[c or "" for c in row] for row in extracted]
                    )
        except Exception:
            pass

    doc.close()

    full_text = clean_spaces(" ".join(all_text_parts))
    title_match = re.search(
        r"((?:MODIFICATION\s+du\s+)?Menu\s+[^|\n]{5,90})",
        full_text,
        flags=re.IGNORECASE,
    )
    title_text = clean_spaces(title_match.group(1)) if title_match else ""

    if len(full_text) >= 60 and native_table_rows:
        parsed = parse_structured_table_rows(native_table_rows, title_text=title_text)
        if parsed["days"]:
            return parsed, page_assets

    # Scanned or vector-table PDF: run our high-precision image grid + OCR parser on page 1
    if rendered_images:
        parsed = parse_menu_image(rendered_images[0])
        if title_text and not parsed.get("title"):
            parsed["title"] = title_text
        return parsed, page_assets

    return {"title": title_text, "modified": False, "days": [], "cafeteria": []}, page_assets


def parse_docx_file(docx_path: Path) -> dict[str, Any]:
    """Extrait les tableaux d'un fichier DOCX."""
    doc = Document(docx_path)
    title_parts = [clean_spaces(p.text) for p in doc.paragraphs if clean_spaces(p.text)]
    title_text = next((t for t in title_parts if "menu" in norm_key(t)), title_parts[0] if title_parts else "")

    rows: list[list[str]] = []
    for tbl in doc.tables:
        for row in tbl.rows:
            rows.append([cell.text.strip() for cell in row.cells])
    return parse_structured_table_rows(rows, title_text=title_text)


def sanitize_title_year(title: str, iso_year: int) -> str:
    """Corrige l'affichage des coquilles d'année dans le titre (ex: 23/11/20226 -> 23/11/2026)."""
    if not title:
        return ""
    def _repl(m: re.Match[str]) -> str:
        d, mo, y = m.group(1), m.group(2), m.group(3)
        fixed_y = normalize_year_token(y, iso_year)
        return f"{int(d):02d}/{int(mo):02d}/{fixed_y or y}"

    cleaned = re.sub(r"(\d{1,2})\s*/\s*(\d{1,2})\s*/\s*(\d{2,5})", _repl, title)
    return clean_spaces(cleaned)


def has_any_items(day: dict[str, Any], service: str) -> bool:
    svc = day.get(service) or {}
    return any(bool(svc.get(k)) for k in ("entrees", "plats", "desserts"))


def process_week(
    session: requests.Session,
    candidate: dict[str, Any],
    today: dt.date,
    keep_assets: set[str],
) -> dict[str, Any]:
    """Télécharge, archive, rend en PNG HD et parse un fichier de menu hebdomadaire."""
    url = candidate["url"]
    ext = candidate["ext"]
    iso_week = int(candidate["week"])

    resp = session.get(url, timeout=REQUEST_TIMEOUT)
    resp.raise_for_status()
    raw_bytes = resp.content
    content_sha = hashlib.sha256(raw_bytes).hexdigest()[:12]

    # Temporary parse first so we can read the title's year before naming final assets
    tmp_path = ASSETS_DIR / f"_tmp_week_{iso_week}_{content_sha}.{ext}"
    tmp_path.write_bytes(raw_bytes)

    parsed: dict[str, Any]
    pil_for_png: Image.Image | None = None

    if ext in {"jpg", "jpeg", "png", "webp"}:
        pil_for_png = Image.open(tmp_path)
        pil_for_png.load()
        parsed = parse_menu_image(pil_for_png)
    elif ext == "pdf":
        # Resolve year quickly using text from page 1 before naming assets
        with fitz.open(tmp_path) as d_tmp:
            sample_txt = d_tmp[0].get_text("text") if len(d_tmp) > 0 else ""
        iso_year_guess = resolve_iso_year(iso_week, today, sample_txt, url)
        asset_prefix = f"semaine-{iso_year_guess}-{iso_week:02d}"
        parsed, page_assets = parse_pdf_file(tmp_path, asset_prefix)
    elif ext == "docx":
        parsed = parse_docx_file(tmp_path)
        page_assets = []
    else:
        parsed = {"title": "", "modified": False, "days": [], "cafeteria": []}
        page_assets = []

    raw_title = parsed.get("title") or ""
    iso_year = resolve_iso_year(iso_week, today, raw_title, url)
    asset_prefix = f"semaine-{iso_year}-{iso_week:02d}"

    # Finalize original file asset
    original_filename = f"{asset_prefix}-original.{ext}"
    original_path = ASSETS_DIR / original_filename
    shutil.move(str(tmp_path), str(original_path))
    keep_assets.add(original_filename)

    if ext in {"jpg", "jpeg", "png", "webp"} and pil_for_png is not None:
        png_filename = f"{asset_prefix}-page-1.png"
        save_hd_png(pil_for_png, ASSETS_DIR / png_filename)
        page_assets = [f"assets/{png_filename}"]
        keep_assets.add(png_filename)
    elif ext == "pdf":
        # If guessed year differed from resolved year, rename page PNGs cleanly
        renamed_pages: list[str] = []
        for idx, rel in enumerate(page_assets, start=1):
            old_p = DOCS_DIR / rel
            new_name = f"{asset_prefix}-page-{idx}.png"
            new_p = ASSETS_DIR / new_name
            if old_p.exists() and old_p != new_p:
                shutil.move(str(old_p), str(new_p))
            renamed_pages.append(f"assets/{new_name}")
            keep_assets.add(new_name)
        page_assets = renamed_pages

    # Attach exact ISO dates to each parsed day
    monday = dt.date.fromisocalendar(iso_year, iso_week, 1)
    days_enriched: list[dict[str, Any]] = []
    for day in parsed.get("days", []):
        weekday = int(day["weekday"])
        day_date = monday + dt.timedelta(days=weekday - 1)
        day_entry = {
            "key": day["key"],
            "label": day["label"],
            "short_label": day["short_label"],
            "weekday": weekday,
            "date": day_date.isoformat(),
            "date_short": format_date_short(day_date),
            "midi": day["midi"],
            "soir": day["soir"],
        }
        days_enriched.append(day_entry)

    days_enriched.sort(key=lambda d: d["weekday"])
    last_weekday = days_enriched[-1]["weekday"] if days_enriched else 5
    end_date = monday + dt.timedelta(days=max(4, last_weekday - 1))

    has_midi = any(has_any_items(d, "midi") for d in days_enriched)
    has_soir = any(has_any_items(d, "soir") for d in days_enriched)

    clean_title = sanitize_title_year(raw_title, iso_year) or (
        f"Menu de la semaine {iso_week} du {monday.strftime('%d/%m/%Y')} au {end_date.strftime('%d/%m/%Y')}"
    )

    return {
        "id": f"{iso_year}-W{iso_week:02d}",
        "iso_year": iso_year,
        "iso_week": iso_week,
        "label": f"Semaine {iso_week}",
        "date_range": format_date_range(monday, end_date),
        "start_date": monday.isoformat(),
        "end_date": end_date.isoformat(),
        "modified": bool(parsed.get("modified")),
        "title": clean_title,
        "has_midi": has_midi,
        "has_soir": has_soir,
        "source_url": url,
        "source_format": ext,
        "source_hash": content_sha,
        "original_asset": f"assets/{original_filename}",
        "pages": page_assets,
        "cafeteria": parsed.get("cafeteria") or [],
        "days": days_enriched,
    }


def sort_weeks_smartly(weeks: list[dict[str, Any]], today: dt.date) -> list[dict[str, Any]]:
    """
    Trie les semaines en gérant le passage d'année :
    - Semaine ISO en cours en premier
    - Puis les semaines à venir les plus proches (ordre chronologique)
    - Puis les semaines passées les plus récentes
    """
    current_iso = today.isocalendar()
    current_monday = dt.date.fromisocalendar(current_iso.year, current_iso.week, 1)

    def sort_key(w: dict[str, Any]) -> tuple[int, int]:
        w_monday = dt.date.fromisoformat(w["start_date"])
        delta_days = (w_monday - current_monday).days
        # Group 0: current week (delta == 0) and upcoming weeks (delta > 0), nearest first
        # Group 1: past weeks (delta < 0), most recent first
        if delta_days >= 0:
            return (0, delta_days)
        return (1, abs(delta_days))

    return sorted(weeks, key=sort_key)


def cleanup_stale_assets(keep_assets: set[str]) -> list[str]:
    removed: list[str] = []
    if not ASSETS_DIR.exists():
        return removed
    for entry in ASSETS_DIR.iterdir():
        if entry.is_file() and entry.name not in keep_assets:
            entry.unlink()
            removed.append(entry.name)
    return removed


def payload_without_timestamps(data: dict[str, Any]) -> dict[str, Any]:
    copy = dict(data)
    copy.pop("updated_at", None)
    copy.pop("updated_at_display", None)
    return copy


def main() -> int:
    parser = argparse.ArgumentParser(description="Extrait les menus du Lycée Kléber.")
    parser.add_argument(
        "--force-timestamp",
        action="store_true",
        help="Met à jour l'horodatage même si les données du menu n'ont pas changé.",
    )
    args = parser.parse_args()

    DOCS_DIR.mkdir(parents=True, exist_ok=True)
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    now_paris = dt.datetime.now(PARIS_TZ)
    today_paris = now_paris.date()

    session = make_session()
    print(f"[fetch_menu] Inspection de {SOURCE_URL} ...")
    scraped = scrape_restauration_page(session)
    menu_links = scraped["menu_links"]
    print(f"[fetch_menu] {len(menu_links)} menu(s) détecté(s) sur la page.")

    if not menu_links:
        print("[fetch_menu] Aucun lien de menu détecté sur la page.", file=sys.stderr)
        return 1

    keep_assets: set[str] = set()
    weeks_by_id: dict[str, dict[str, Any]] = {}

    for cand in menu_links:
        print(f"[fetch_menu] Traitement semaine {cand['week']} ({cand['url']}) ...")
        week_data = process_week(session, cand, today_paris, keep_assets)
        # Deduplicate same ISO week if listed twice on the page (keep latest)
        weeks_by_id[week_data["id"]] = week_data

    weeks_sorted = sort_weeks_smartly(list(weeks_by_id.values()), today_paris)
    removed = cleanup_stale_assets(keep_assets)
    if removed:
        print(f"[fetch_menu] Anciens fichiers nettoyés : {', '.join(removed)}")

    new_payload: dict[str, Any] = {
        "school": {
            "name": "Lycée Kléber",
            "city": "Strasbourg",
            "source_url": SOURCE_URL,
            "reservation_url": scraped["reservation_url"],
        },
        "updated_at": now_paris.isoformat(timespec="seconds"),
        "updated_at_display": now_paris.strftime("%d/%m/%Y à %Hh%M"),
        "timezone": "Europe/Paris",
        "notices": scraped["notices"],
        "allergens": {
            "disclaimer": scraped["allergen_disclaimer"],
            "midi": scraped["allergens"].get("midi"),
            "soir": scraped["allergens"].get("soir"),
        },
        "weeks": weeks_sorted,
    }

    # Avoid timestamp-only churn in git commits if menu content hasn't changed
    if MENU_JSON_PATH.exists() and not args.force_timestamp:
        try:
            existing = json.loads(MENU_JSON_PATH.read_text(encoding="utf-8"))
            if payload_without_timestamps(existing) == payload_without_timestamps(new_payload):
                print("[fetch_menu] Aucun changement de contenu — docs/menu.json conservé tel quel.")
                return 0
        except Exception:
            pass

    MENU_JSON_PATH.write_text(
        json.dumps(new_payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"[fetch_menu] docs/menu.json généré avec succès ({len(weeks_sorted)} semaine(s)).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
