import os
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any

import requests


HAL_API_URL = "https://api.archives-ouvertes.fr/search/"
OPENALEX_API_URL = "https://api.openalex.org/works"
OPENALEX_CS_CONCEPT_ID = "C41008148"  # Computer science


def _clean_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, list):
        # HAL fields may be lists (multilingual / multiple values)
        parts = [str(v).strip() for v in value if str(v).strip()]
        return " ".join(parts)
    return re.sub(r"\s+", " ", str(value)).strip()


def _parse_iso_datetime(value: str | None) -> datetime | None:
    if not value or not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None
    # Handles YYYY-MM-DD, YYYY-MM-DDTHH:MM:SSZ, with offsets, etc.
    try:
        if len(raw) == 10:
            return datetime.fromisoformat(raw).replace(tzinfo=timezone.utc)
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _to_local(dt: datetime | None, fuseau_local) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(fuseau_local)


def _is_recent(dt_local: datetime | None, limite_local: datetime) -> bool:
    return dt_local is not None and dt_local >= limite_local


def _request_json(url: str, params: dict[str, Any], timeout: int = 30) -> dict[str, Any]:
    headers = {
        "User-Agent": "NewsApp/1.0 (+https://github.com/)",
        "Accept": "application/json",
    }
    resp = requests.get(url, params=params, headers=headers, timeout=timeout)
    resp.raise_for_status()
    return resp.json()


def _normalize_lang_code(value: Any) -> str | None:
    raw = _clean_text(value).lower()
    if not raw:
        return None
    # HAL/OpenAlex peuvent retourner "en", "fr", "English", etc.
    aliases = {
        "english": "en",
        "eng": "en",
        "french": "fr",
        "fra": "fr",
        "fre": "fr",
    }
    code = aliases.get(raw, raw)
    # HAL peut renvoyer plusieurs langues ("fr en") : on garde la première.
    code = re.split(r"[\s,;]+", code)[0] if code else code
    # Garde un code court type ISO 639-1/2 quand possible
    match = re.match(r"^[a-z]{2,3}(?:[-_][a-z0-9]+)?$", code)
    if not match:
        return None
    return code.split("-")[0].split("_")[0]


def _normalize_hal_doc(doc: dict[str, Any], fuseau_local) -> dict[str, Any] | None:
    titre = _clean_text(doc.get("title_s"))
    lien = _clean_text(doc.get("uri_s"))
    if not titre or not lien:
        return None

    # Option A: submittedDate is the freshness reference
    dt_utc = _parse_iso_datetime(_clean_text(doc.get("submittedDate_s")))
    dt_local = _to_local(dt_utc, fuseau_local)

    resume = _clean_text(doc.get("abstract_s"))
    auteurs = doc.get("authFullName_s") or []
    if isinstance(auteurs, list):
        auteurs_txt = ", ".join([str(a).strip() for a in auteurs[:5] if str(a).strip()])
    else:
        auteurs_txt = _clean_text(auteurs)
    if auteurs_txt and resume:
        resume = f"Auteurs: {auteurs_txt}. {resume}"
    elif auteurs_txt and not resume:
        resume = f"Auteurs: {auteurs_txt}."

    langue = _normalize_lang_code(doc.get("language_s"))

    return {
        "categorie": "Thèses reconnues",
        "source": "HAL (Thèses doctorat informatique)",
        "titre": titre,
        "lien": lien,
        "date_locale": dt_local,
        "resume": resume,
        "langue": langue,
    }


def fetch_hal_phd_last_24h(
    fuseau_str: str = "Europe/Paris",
    fenetre_heures: float = 24.0,
    rows: int = 100,
) -> list[dict[str, Any]]:
    from zoneinfo import ZoneInfo

    fuseau_local = ZoneInfo(fuseau_str)
    limite_local = datetime.now(fuseau_local) - timedelta(hours=fenetre_heures)
    rows = max(1, min(int(rows), 500))

    params = {
        "q": "*:*",
        "fq": [
            "docType_s:THESE",
            "domain_s:0.info*",
            "submittedDate_tdate:[NOW-24HOURS TO NOW]",
        ],
        "sort": "submittedDate_s desc",
        "rows": rows,
        "fl": "title_s,abstract_s,authFullName_s,uri_s,submittedDate_s,defenseDate_s,language_s",
        "wt": "json",
    }

    print("→ Récupération HAL (thèses doctorat informatique, 24h, submittedDate)...")
    try:
        data = _request_json(HAL_API_URL, params=params, timeout=30)
    except Exception as e:
        print(f"  ⚠ HAL indisponible: {e}")
        return []

    docs = (((data.get("response") or {}).get("docs")) or [])
    articles: list[dict[str, Any]] = []
    seen: set[str] = set()
    for doc in docs:
        item = _normalize_hal_doc(doc, fuseau_local)
        if not item:
            continue
        if item["lien"] in seen:
            continue
        # Sécurité: garde-fou 24h local (même si API déjà filtrée)
        if not _is_recent(item["date_locale"], limite_local):
            # si la date manque, on n'inclut pas (fenêtre 24h demandée)
            continue
        seen.add(item["lien"])
        articles.append(item)

    print(f"  {len(articles)} thèse(s) HAL retenue(s).")
    return articles


def _rebuild_openalex_abstract(inverted_index: dict[str, list[int]] | None) -> str:
    if not isinstance(inverted_index, dict) or not inverted_index:
        return ""
    positions: list[tuple[int, str]] = []
    for word, idxs in inverted_index.items():
        if not isinstance(idxs, list):
            continue
        for i in idxs:
            if isinstance(i, int):
                positions.append((i, word))
    if not positions:
        return ""
    positions.sort(key=lambda x: x[0])
    # Sécurité taille
    positions = positions[:500]
    text = " ".join(word for _, word in positions)
    return re.sub(r"\s+", " ", text).strip()


def _normalize_openalex_work(work: dict[str, Any], fuseau_local) -> dict[str, Any] | None:
    titre = _clean_text(work.get("display_name") or work.get("title"))
    if not titre:
        return None

    doi = _clean_text(work.get("doi"))
    lien = doi or _clean_text(work.get("id"))
    if not lien:
        return None
    if lien.startswith("https://doi.org/https://doi.org/"):
        lien = lien.replace("https://doi.org/https://doi.org/", "https://doi.org/", 1)

    # OpenAlex publication_date is date-only; use it as UTC midnight then convert local
    dt_utc = _parse_iso_datetime(_clean_text(work.get("publication_date")))
    if dt_utc is None:
        dt_utc = _parse_iso_datetime(_clean_text(work.get("from_created_date")))
    dt_local = _to_local(dt_utc, fuseau_local)

    resume = _rebuild_openalex_abstract(work.get("abstract_inverted_index"))
    source_name = (((work.get("primary_location") or {}).get("source") or {}).get("display_name"))
    source_name = _clean_text(source_name)
    if source_name and resume:
        resume = f"Source: {source_name}. {resume}"
    elif source_name:
        resume = f"Source: {source_name}."

    langue = _normalize_lang_code(work.get("language"))

    return {
        "categorie": "Recherche informatique",
        "source": "OpenAlex (Informatique, publié)",
        "titre": titre,
        "lien": lien,
        "date_locale": dt_local,
        "resume": resume,
        "langue": langue,
    }


def fetch_openalex_cs_published_last_24h(
    fuseau_str: str = "Europe/Paris",
    fenetre_heures: float = 24.0,
    max_results: int = 200,
) -> list[dict[str, Any]]:
    from zoneinfo import ZoneInfo

    fuseau_local = ZoneInfo(fuseau_str)
    now_local = datetime.now(fuseau_local)
    limite_local = now_local - timedelta(hours=fenetre_heures)
    # OpenAlex publication_date est une date (sans heure). On récupère J-1/J-2 puis on filtre.
    from_date = (now_local.date() - timedelta(days=2)).isoformat()
    cutoff_date = (limite_local.date() - timedelta(days=1))  # marge sûre pour la fenêtre 24h
    max_results = max(1, min(int(max_results), 400))

    mailto = os.getenv("OPENALEX_MAILTO", "").strip()
    params: dict[str, Any] = {
        "filter": ",".join([
            f"concepts.id:{OPENALEX_CS_CONCEPT_ID}",
            f"from_publication_date:{from_date}",
            "has_doi:true",
            "is_paratext:false",
            "type:article|review",
            "primary_location.source.type:journal|conference",
        ]),
        "sort": "publication_date:desc",
        "per-page": min(200, max_results),
        "cursor": "*",
    }
    if mailto:
        params["mailto"] = mailto

    print("→ Récupération OpenAlex (informatique, publiés, 24h)...")
    articles: list[dict[str, Any]] = []
    seen: set[str] = set()

    try:
        while len(articles) < max_results:
            data = _request_json(OPENALEX_API_URL, params=params, timeout=30)
            results = data.get("results") or []
            if not results:
                break

            stop_old = False
            for work in results:
                item = _normalize_openalex_work(work, fuseau_local)
                if not item or not item["lien"] or item["lien"] in seen:
                    continue

                dt = item["date_locale"]
                if dt is None:
                    continue
                # publication_date est date-only => comparaison par date (fenêtre 24h approximée mais robuste)
                if dt.date() < cutoff_date:
                    stop_old = True
                    continue
                if dt.date() < limite_local.date():
                    # trop ancien pour la fenêtre ciblée (avec marge date-only)
                    continue

                seen.add(item["lien"])
                articles.append(item)
                if len(articles) >= max_results:
                    break

            next_cursor = (data.get("meta") or {}).get("next_cursor")
            if not next_cursor or stop_old:
                break
            params["cursor"] = next_cursor
            time.sleep(0.2)
    except Exception as e:
        print(f"  ⚠ OpenAlex indisponible: {e}")
        return articles

    print(f"  {len(articles)} article(s) OpenAlex retenu(s).")
    return articles


def fetch_theses_du_jour(
    fuseau_str: str = "Europe/Paris",
    fenetre_heures: float = 24.0,
) -> list[dict[str, Any]]:
    """Récupère les 2 nouvelles catégories: thèses HAL reconnues + articles OpenAlex publiés."""
    articles: list[dict[str, Any]] = []
    articles.extend(fetch_hal_phd_last_24h(fuseau_str=fuseau_str, fenetre_heures=fenetre_heures))
    articles.extend(fetch_openalex_cs_published_last_24h(fuseau_str=fuseau_str, fenetre_heures=fenetre_heures))

    # Dédoublonnage global par lien
    dedup: list[dict[str, Any]] = []
    seen: set[str] = set()
    for a in articles:
        lien = (a.get("lien") or "").strip()
        if lien and lien in seen:
            continue
        if lien:
            seen.add(lien)
        dedup.append(a)
    return dedup
