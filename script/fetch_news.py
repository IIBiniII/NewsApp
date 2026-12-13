import fcntl
import json
import math
import os
import re
import sys
import time
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher
from pathlib import Path
from typing import Callable, TypeVar
from zoneinfo import ZoneInfo

import feedparser
import numpy as np
from langchain_google_genai import ChatGoogleGenerativeAI, GoogleGenerativeAIEmbeddings
from pydantic import BaseModel, Field

from fetch_theses import fetch_theses_du_jour


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

BASE_DIR = Path(__file__).resolve().parent.parent


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_csv(name: str, default: list[str]) -> list[str]:
    raw = os.getenv(name)
    if raw is None:
        return list(default)
    items = [x.strip().lower() for x in raw.split(",") if x.strip()]
    return items or list(default)


def _normaliser_scope(scope: str | None) -> str:
    val = (scope or "all").strip().lower()
    if val not in {"all", "news", "theses"}:
        raise ValueError("PIPELINE_SCOPE/--scope invalide (attendu: all|news|theses)")
    return val


def _arg_scope() -> str | None:
    args = sys.argv[1:]
    for i, arg in enumerate(args):
        if arg.startswith("--scope="):
            return arg.split("=", 1)[1]
        if arg == "--scope" and i + 1 < len(args):
            return args[i + 1]
    return None


PIPELINE_SCOPE = _normaliser_scope(_arg_scope() or os.getenv("PIPELINE_SCOPE", "all"))

# Clés API Gemini (séparation possible news/thèses).
# Règle: si une clé spécifique manque, fallback sur GEMINI_KEY.
# Si GEMINI_KEY manque mais qu'une seule clé spécifique est définie, on l'utilise pour les deux.
GEMINI_KEY_GLOBAL = (os.getenv("GEMINI_KEY") or "").strip()
GEMINI_KEY_NEWS = (os.getenv("GEMINI_KEY_NEWS") or "").strip() or GEMINI_KEY_GLOBAL
GEMINI_KEY_THESES = (os.getenv("GEMINI_KEY_THESES") or "").strip() or GEMINI_KEY_GLOBAL
if not GEMINI_KEY_NEWS and GEMINI_KEY_THESES:
    GEMINI_KEY_NEWS = GEMINI_KEY_THESES
if not GEMINI_KEY_THESES and GEMINI_KEY_NEWS:
    GEMINI_KEY_THESES = GEMINI_KEY_NEWS


def get_api_key_for_category(categorie: str) -> str:
    if est_categorie_these_ou_recherche(categorie):
        return GEMINI_KEY_THESES
    return GEMINI_KEY_NEWS


def has_required_api_keys_for_scope(scope: str) -> bool:
    if scope == "news":
        return bool(GEMINI_KEY_NEWS)
    if scope == "theses":
        return bool(GEMINI_KEY_THESES)
    # all: au moins une clé exploitable (la résolution ci-dessus réplique déjà la clé unique)
    return bool(GEMINI_KEY_NEWS or GEMINI_KEY_THESES or GEMINI_KEY_GLOBAL)


def get_modele_analyse_for_category(categorie: str) -> str:
    """Modèle LLM associé à la catégorie (news vs thèses/recherche)."""
    if est_categorie_these_ou_recherche(categorie):
        return MODELE_ANALYSE_THESES
    return MODELE_ANALYSE_NEWS


def _libelle_cle(cle: str) -> str:
    """Libellé de journalisation d'une clé API (sans exposer son contenu)."""
    if not cle:
        return "absente"
    if cle == GEMINI_KEY_NEWS and cle == GEMINI_KEY_THESES:
        return "commune"
    if cle == GEMINI_KEY_NEWS:
        return "news"
    if cle == GEMINI_KEY_THESES:
        return "thèses"
    if cle == GEMINI_KEY_GLOBAL:
        return "globale"
    return "autre"


DATA_PATH = BASE_DIR / "data" / "articles_jour.json"
ANALYSE_PATH = BASE_DIR / "data" / "article_jour_analyse.json"
JOURNAL_DIR = BASE_DIR / "data" / "journal"
EMBEDDINGS_DIR = BASE_DIR / "data" / "embeddings"
LOCK_PATH = BASE_DIR / "data" / ".fetch_news.lock"

# Version du format du journal et du prompt : à incrémenter pour invalider le cache.
JOURNAL_VERSION = 1
PROMPT_VERSION = 1

# V1 : journal du jour uniquement, purgé au-delà de 7 jours.
RETENTION_JOURS = 7

MODELE_EMBEDDING = "gemini-embedding-001"
MODELE_ANALYSE = (os.getenv("MODELE_ANALYSE") or "").strip() or "gemini-3.5-flash-lite"
# Modèles d'analyse séparables par groupe (valeurs par défaut = MODELE_ANALYSE).
MODELE_ANALYSE_NEWS = (os.getenv("MODELE_ANALYSE_NEWS") or "").strip() or MODELE_ANALYSE
MODELE_ANALYSE_THESES = (os.getenv("MODELE_ANALYSE_THESES") or "").strip() or MODELE_ANALYSE
SEUIL_DOUBLON = 0.85
TAILLE_LOT_ANALYSE = 20
TAILLE_LOT_EMBEDDING = 100
PAUSE_ENTRE_LOTS = 4.0

# Pré-tri par thèmes (avant analyse LLM) pour limiter la consommation de quota.
PRETRI_BUDGET_TOKENS_TOTAL = int(os.getenv("PRETRI_BUDGET_TOKENS_TOTAL", "20000"))
PRETRI_REPARTITION = {
    "info": 0.70,    # Avancé informatique
    "global": 0.30,  # Grandes info du jour
}
PRETRI_THEME_SEUIL_MIN = float(os.getenv("PRETRI_THEME_SEUIL_MIN", "0.20"))
PRETRI_MAX_THESES = int(os.getenv("PRETRI_MAX_THESES", "8"))
PRETRI_MAX_THESES_TOKENS = int(os.getenv("PRETRI_MAX_THESES_TOKENS", "2500"))
PRETRI_ARXIV_TYPES_AUTORISES = {"new"}
# Filtre AVANT embedding (thèses arXiv) : limite le volume envoyé au calcul d'embeddings.
PRETRI_MAX_THESES_AVANT_EMBEDDING = int(os.getenv("PRETRI_MAX_THESES_AVANT_EMBEDDING", "200"))

# Plafonds de fiches LLM par catégorie de thèses/recherche (le cap global reste PRETRI_MAX_THESES).
PRETRI_CAP_THESES_PAR_CATEGORIE = {
    "Thèses reconnues": int(os.getenv("PRETRI_MAX_THESES_HAL", "4")),
    "Recherche informatique": int(os.getenv("PRETRI_MAX_THESES_RECHERCHE", "2")),
}

# Filtre langue (THÈSES/RECHERCHE uniquement, avant embedding/pré-tri)
THESES_LANG_ALLOWED = set(_env_csv("THESES_LANG_ALLOWED", ["fr", "en"]))
THESES_LANG_UNKNOWN_POLICY = (os.getenv("THESES_LANG_UNKNOWN_POLICY", "exclude").strip().lower() or "exclude")
if THESES_LANG_UNKNOWN_POLICY not in {"exclude", "keep"}:
    THESES_LANG_UNKNOWN_POLICY = "exclude"

# Texte utilisé pour les embeddings (économie de tokens sur les thèses)
THESES_EMBEDDING_TEXT_MODE = (os.getenv("THESES_EMBEDDING_TEXT_MODE", "title").strip().lower() or "title")
if THESES_EMBEDDING_TEXT_MODE not in {"title", "title_resume"}:
    THESES_EMBEDDING_TEXT_MODE = "title"
NEWS_EMBEDDING_TEXT_MODE = (os.getenv("NEWS_EMBEDDING_TEXT_MODE", "title_resume").strip().lower() or "title_resume")
if NEWS_EMBEDDING_TEXT_MODE not in {"title", "title_resume"}:
    NEWS_EMBEDDING_TEXT_MODE = "title_resume"

THEMES_PRETRI: dict[str, list[str]] = {
    "Avancé informatique": [
        "intelligence artificielle agents LLM outils pour développeurs assistants de code modèles open source",
        "cybersécurité vulnérabilités CVE fuite de données malware ransomware protection infrastructure",
        "cloud infrastructure Linux open source bases de données performance systèmes distribués DevOps",
        "régulation numérique plateformes vie privée protection des données IA droits numériques",
        "matériel informatique GPU puces semi-conducteurs innovation hardware software grand public tech",
    ],
    "Les grandes info du jour": [
        "politique internationale géopolitique conflits diplomatie sécurité mondiale",
        "économie inflation emploi entreprises énergie pouvoir d'achat politiques publiques",
        "société éducation santé environnement justice faits majeurs d'actualité",
        "technologie numérique impact sociétal régulation désinformation plateformes",
    ],
    "Thèses reconnues": [
        "thèse doctorat informatique systèmes logiciels vérification formelle sécurité méthodes formelles",
        "apprentissage automatique intelligence artificielle traitement automatique du langage vision robotique",
        "systèmes distribués cloud bases de données réseaux cybersécurité optimisation performance",
    ],
    "Recherche informatique": [
        "large language models agents reasoning retrieval evaluation software engineering systems",
        "machine learning applied methods optimization robustness security privacy computer vision NLP",
        "computer systems databases distributed systems networking performance human computer interaction",
    ],
}

RSS = _env_bool("RUN_RSS", True)
IA = _env_bool("RUN_IA", True)

FLUX_PAR_CATEGORIE: dict[str, list[str]] = {
    "Avancé informatique": [
        "https://next.ink/feed",
        "https://korben.info/feed",
        "https://www.briefia.fr/rss.xml",
        "https://www.briefia.fr/rss/secteur/tech.xml",
        "https://www.frenchweb.fr/feed",
    ],
    "Les grandes info du jour": [
        "https://www.lemonde.fr/rss/une.xml",
        "https://www.francetvinfo.fr/titres.rss",
        "https://www.lefigaro.fr/rss/figaro_actualites.xml",
        "https://www.france24.com/fr/rss",
        "https://www.economie.gouv.fr/rss",
    ],
}

# Catégories alimentées par script/fetch_theses.py (HAL/OpenAlex)
CATEGORIES_THESES = ["Thèses reconnues", "Recherche informatique"]


# ---------------------------------------------------------------------------
# Modèles de données
# ---------------------------------------------------------------------------

@dataclass
class Article:
    categorie: str
    source: str
    titre: str
    lien: str
    date_locale: datetime | None
    resume: str
    article_id: str = ""
    langue: str | None = None


class ArticleResume(BaseModel):
    titre: str = Field(description="Titre clair en français")
    lien: str = Field(description="URL d'origine de l'article")
    categorie: str = Field(description="Catégorie de l'article")
    resume_court: str = Field(description="Résumé concis en 1 ou 2 phrases")


class LotArticles(BaseModel):
    articles: list[ArticleResume] = Field(default_factory=list)


class ScoresMulticriteres(BaseModel):
    incitation_au_clic: int = Field(
        ge=0,
        le=10,
        description="0 = titre sobre et factuel, 10 = très putaclic / sensationnaliste",
    )
    importance_info: int = Field(
        ge=0,
        le=10,
        description="0 = anecdotique, 10 = information majeure à fort intérêt général ou sectoriel",
    )
    impact_temporel_actuel: int = Field(
        ge=0,
        le=10,
        description="0 = lointain, spéculatif ou sans urgence, 10 = conséquence directe et immédiate aujourd'hui",
    )
    profondeur_technique_ou_scientifique: int = Field(
        ge=0,
        le=10,
        description="0 = superficiel / généraliste, 10 = avancée technique, publication ou analyse substantielle",
    )
    fiabilite_et_factuel: int = Field(
        ge=0,
        le=10,
        description="0 = opinion vague ou spéculation, 10 = fait précis, daté et bien cadré",
    )


class ArticleAnalyse(BaseModel):
    article_id: str = Field(description="Identifiant exact de l'article, ex. A1")
    titre: str = Field(description="Titre clair et fidèle en français")
    lien: str = Field(description="URL d'origine inchangée")
    categorie: str = Field(description="Catégorie d'origine inchangée")
    resume_court: str = Field(description="Synthèse concise et factuelle en 1 à 2 phrases")
    ids_articles_proches: list[str] = Field(
        default_factory=list,
        description="Liste des IDs d'articles très proches détectés sur le même sujet",
    )
    est_doublon_probable: bool = Field(
        default=False,
        description="True si un autre article du lot couvre déjà exactement le même fait principal",
    )
    scores: ScoresMulticriteres


class LotArticlesAnalyse(BaseModel):
    articles: list[ArticleAnalyse] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Similarité textuelle
# ---------------------------------------------------------------------------

def _normaliser_texte(texte: str) -> str:
    """Minuscules, sans accents, sans ponctuation ni espaces superflus."""
    texte = unicodedata.normalize("NFKD", texte or "")
    texte = "".join(c for c in texte if not unicodedata.combining(c))
    texte = texte.lower()
    texte = re.sub(r"[^a-z0-9\s]", " ", texte)
    return re.sub(r"\s+", " ", texte).strip()


def similarite_texte(a: str, b: str) -> float:
    """Retourne un score entre 0.0 et 1.0."""
    na, nb = _normaliser_texte(a), _normaliser_texte(b)
    if not na or not nb:
        return 0.0
    return SequenceMatcher(None, na, nb).ratio()


def score_proximite(
    art1: Article,
    art2: Article,
    champ: str = "les_deux",
    poids_titre: float = 0.65,
) -> float:
    """
    Calcule la proximité entre deux articles selon :
    - 'titre' : compare uniquement les titres
    - 'resume' : compare uniquement les résumés
    - 'les_deux' : moyenne pondérée du titre et du résumé
    """
    if champ == "titre":
        return similarite_texte(art1.titre, art2.titre)

    if champ == "resume":
        return similarite_texte(art1.resume, art2.resume)

    if champ == "les_deux":
        s_titre = similarite_texte(art1.titre, art2.titre)
        # Si l'un des résumés est vide, on se base sur le titre
        if not art1.resume.strip() or not art2.resume.strip():
            return s_titre
        s_resume = similarite_texte(art1.resume, art2.resume)
        return poids_titre * s_titre + (1.0 - poids_titre) * s_resume

    raise ValueError("champ doit valoir 'titre', 'resume' ou 'les_deux'")


def trouver_articles_proches(
    articles: list[Article],
    seuil: float = 0.72,
    champ: str = "les_deux",
    poids_titre: float = 0.65,
    meme_categorie_uniquement: bool = False,
) -> list[tuple[Article, Article, float]]:
    """
    Retourne une liste triée de (article_1, article_2, score)
    dont la similarité est >= seuil.
    """
    proches: list[tuple[Article, Article, float]] = []
    n = len(articles)

    for i in range(n):
        for j in range(i + 1, n):
            a1, a2 = articles[i], articles[j]
            if meme_categorie_uniquement and a1.categorie != a2.categorie:
                continue

            score = score_proximite(a1, a2, champ=champ, poids_titre=poids_titre)
            if score >= seuil:
                proches.append((a1, a2, round(score, 3)))

    # Tri du plus proche au moins proche
    proches.sort(key=lambda item: item[2], reverse=True)
    return proches


# ---------------------------------------------------------------------------
# Réessai des appels LLM
# ---------------------------------------------------------------------------

T = TypeVar("T")


# Le step GitHub Actions est limité à 5 min : on garde une marge pour sauvegarder
# le journal avant que le runner ne tue le processus.
DUREE_MAX_RUN = 5 * 60
MARGE_AVANT_FIN = 20
_DEBUT_RUN = time.monotonic()


class QuotaEpuiseError(RuntimeError):
    """Quota journalier épuisé : inutile de réessayer avant le reset."""


class QuotaMinuteError(RuntimeError):
    """Quota par minute atteint : l'attente nécessaire dépasse le run."""

    def __init__(self, message: str, delai: float | None = None) -> None:
        super().__init__(message)
        self.delai = delai


def _erreur_quota_journalier(message: str) -> bool:
    return "PerDay" in message or "per_day" in message


def _erreur_quota_minute(message: str) -> bool:
    return (
        "PerMinute" in message
        or "per_minute" in message
        or "RESOURCE_EXHAUSTED" in message
        or re.search(r"\b429\b", message) is not None
    )


def _delai_reessai(message: str) -> float | None:
    """Lit le délai conseillé par l'API (retry in 27s, retryDelay, Retry-After)."""
    motifs = (
        r"retry in\s+([0-9]+(?:\.[0-9]+)?)\s*s",
        r"retryDelay[^0-9]*([0-9]+(?:\.[0-9]+)?)\s*s",
        r"retry_delay\s*\{\s*seconds:\s*([0-9]+)",
        r"Retry-After[:\s]+([0-9]+(?:\.[0-9]+)?)",
    )
    for motif in motifs:
        trouve = re.search(motif, message, re.IGNORECASE)
        if trouve:
            return float(trouve.group(1))
    return None


def _temps_restant() -> float:
    return DUREE_MAX_RUN - (time.monotonic() - _DEBUT_RUN)


def _erreur_definitive(message: str) -> bool:
    marqueurs = (
        "INVALID_ARGUMENT",
        "PERMISSION_DENIED",
        "UNAUTHENTICATED",
        "NOT_FOUND",
        "API_KEY_INVALID",
        "API key not valid",
        "invalid model",
    )
    if any(marqueur in message for marqueur in marqueurs):
        return True
    return re.search(r"\b(400|401|403|404)\b", message) is not None


def appeler_avec_reessai(
    fonction: Callable[..., T],
    *args,
    tentatives_max: int = 5,
    delai_initial: float = 5.0,
    facteur: float = 2.0,
    **kwargs,
) -> T:
    """Appelle `fonction` et réessaie avec un backoff exponentiel en cas d'échec.

    Les erreurs définitives (clé refusée, modèle inexistant...) sont relancées
    immédiatement. Un quota journalier épuisé lève `QuotaEpuiseError` sans
    consommer les tentatives. Un quota par minute est attendu si le délai
    annoncé tient dans le temps restant du run, sinon `QuotaMinuteError`.
    """
    delai = delai_initial
    tentative = 0
    while tentative < tentatives_max:
        try:
            return fonction(*args, **kwargs)
        except Exception as erreur:
            message = str(erreur)
            if _erreur_quota_journalier(message):
                raise QuotaEpuiseError(message) from erreur
            if _erreur_quota_minute(message):
                delai_quota = _delai_reessai(message)
                if (
                    delai_quota is not None
                    and delai_quota + MARGE_AVANT_FIN <= _temps_restant()
                ):
                    attente = delai_quota + MARGE_AVANT_FIN
                    print(
                        f"Quota par minute atteint : attente de {attente:.0f}s "
                        "avant de réessayer."
                    )
                    time.sleep(attente)
                    continue
                raise QuotaMinuteError(message, delai_quota) from erreur
            if _erreur_definitive(message):
                raise
            tentative += 1
            if tentative >= tentatives_max:
                raise
            print(
                f"Échec de l'appel LLM (tentative {tentative}/{tentatives_max}) : "
                f"{message}. Nouvelle tentative dans {delai:.0f}s..."
            )
            time.sleep(delai)
            delai *= facteur


# ---------------------------------------------------------------------------
# Similarité par embeddings
# ---------------------------------------------------------------------------

def similarite_cosinus(v1: list[float], v2: list[float]) -> float:
    a = np.array(v1, dtype=np.float32)
    b = np.array(v2, dtype=np.float32)
    denom = np.linalg.norm(a) * np.linalg.norm(b)
    if denom == 0:
        return 0.0
    return float(np.dot(a, b) / denom)


def construire_texte_embedding(article: Article | dict) -> str:
    """Construit le texte envoyé à l'embedding.

    - Thèses/recherche: titre seul par défaut (économie de tokens).
    - News: titre + début de résumé (comportement historique).
    """
    if isinstance(article, dict):
        categorie = str(article.get("categorie") or "")
        titre = str(article.get("titre") or "").strip()
        resume = str(article.get("resume") or "").strip()
    else:
        categorie = article.categorie
        titre = (article.titre or "").strip()
        resume = (article.resume or "").strip()

    if est_categorie_these_ou_recherche(categorie):
        if THESES_EMBEDDING_TEXT_MODE == "title_resume" and resume:
            return f"{titre}. {resume[:250]}" if titre else resume[:250]
        # Mode "title" (défaut): fallback minimal si titre vide
        return titre or resume[:140]

    # News
    if NEWS_EMBEDDING_TEXT_MODE == "title":
        return titre or resume[:200]
    if resume:
        return f"{titre}. {resume[:400]}" if titre else resume[:400]
    return titre


def _normaliser_langue_article(value: str | None) -> str | None:
    if not value:
        return None
    raw = str(value).strip().lower()
    if not raw:
        return None
    aliases = {"english": "en", "eng": "en", "french": "fr", "fra": "fr", "fre": "fr"}
    code = aliases.get(raw, raw)
    m = re.match(r"^[a-z]{2,3}(?:[-_][a-z0-9]+)?$", code)
    if not m:
        return None
    return code.split("-")[0].split("_")[0]


def langue_autorisee_pour_these(article: Article | dict) -> tuple[bool, str | None, str]:
    """Retourne (autorisé, langue_norm, raison).

    Le filtre ne s'applique qu'aux catégories HAL/OpenAlex (`Thèses reconnues`,
    `Recherche informatique`) ; les news et le legacy `Thèse sortie` ne sont pas filtrés.
    """
    cat = article.get("categorie") if isinstance(article, dict) else article.categorie
    if cat not in {"Thèses reconnues", "Recherche informatique"}:
        return True, None, ""

    raw_lang = article.get("langue") if isinstance(article, dict) else getattr(article, "langue", None)
    lang = _normaliser_langue_article(raw_lang)
    if lang in THESES_LANG_ALLOWED:
        return True, lang, ""
    if lang is None:
        if THESES_LANG_UNKNOWN_POLICY == "keep":
            return True, None, ""
        return False, None, "Langue inconnue (thèse/recherche) exclue avant embedding"
    return False, lang, f"Langue non autorisée pour thèse/recherche ({lang})"


def estimer_tokens_texte(texte: str | None) -> int:
    """Estimation simple et conservative (sans appel API)."""
    if not texte:
        return 0
    # Approximation mix FR/EN : ~4 caractères/token, arrondi au supérieur.
    return max(1, math.ceil(len(texte) / 4))


def extraire_type_annonce_arxiv(article: Article | dict) -> str | None:
    resume = article.get("resume", "") if isinstance(article, dict) else (article.resume or "")
    titre = article.get("titre", "") if isinstance(article, dict) else (article.titre or "")
    texte = f"{resume}\n{titre}"
    match = re.search(r"Announce Type:\s*([a-z-]+)", texte, re.IGNORECASE)
    return match.group(1).lower() if match else None


def est_these_arxiv(article: Article | dict) -> bool:
    categorie = article.get("categorie") if isinstance(article, dict) else article.categorie
    source = (article.get("source") if isinstance(article, dict) else article.source) or ""
    lien = (article.get("lien") if isinstance(article, dict) else article.lien) or ""
    return categorie == "Thèse sortie" and ("arxiv" in source.lower() or "arxiv.org" in lien.lower())


def calculer_tokens_article(article: Article) -> dict[str, int]:
    texte_titre_resume = f"{article.titre or ''}\n{article.resume or ''}".strip()
    texte_embedding = construire_texte_embedding(article)
    # Prompt d'analyse ~ cadre + métadonnées + extrait résumé (tronqué dans le prompt).
    texte_analyse = (
        f"{article.article_id} {article.categorie} {article.source} {article.titre} {article.lien}\n"
        f"{(article.resume or '')[:280]}"
    )
    overhead_prompt = 220  # instructions + schéma de réponse attendu (estimation)
    return {
        "tokens_est_titre_resume": estimer_tokens_texte(texte_titre_resume),
        "tokens_est_embedding": estimer_tokens_texte(texte_embedding),
        "tokens_est_analyse": estimer_tokens_texte(texte_analyse) + overhead_prompt,
    }


def enrichir_articles_tokens(journal: dict) -> int:
    """Ajoute les estimations de tokens sur les articles du journal (sans écraser si déjà présentes)."""
    maj = 0
    for entree in journal.get("articles", []):
        art = Article(
            categorie=entree.get("categorie", ""),
            source=entree.get("source", ""),
            titre=entree.get("titre", ""),
            lien=entree.get("lien", ""),
            date_locale=_parser_date_locale(entree.get("date_locale")),
            resume=entree.get("resume", ""),
            article_id=entree.get("article_id", ""),
            langue=entree.get("langue"),
        )
        tokens = calculer_tokens_article(art)
        changed = False
        for k, v in tokens.items():
            if entree.get(k) != v:
                entree[k] = v
                changed = True
        if changed:
            maj += 1
    return maj


def est_categorie_these_ou_recherche(categorie: str) -> bool:
    return categorie in {"Thèse sortie", "Thèses reconnues", "Recherche informatique"}


def _slug_theme(texte: str) -> str:
    base = _normaliser_texte(texte)[:50].replace(" ", "_")
    return base or "theme"


def charger_embeddings_themes() -> dict[str, np.ndarray]:
    """Calcule (ou récupère du cache disque) les embeddings des thèmes de pré-tri.

    Chaque catégorie utilise la clé API qui lui est associée (news vs thèses).
    """
    cache_path = EMBEDDINGS_DIR / f"themes_{MODELE_EMBEDDING.replace('/', '_')}.npz"
    attendu: dict[str, tuple[str, str]] = {}
    for categorie, themes in THEMES_PRETRI.items():
        for idx, theme in enumerate(themes):
            cle = f"{_normaliser_texte(categorie)[:20]}__{idx}__{_slug_theme(theme)}"
            attendu[cle] = (categorie, theme)

    embeddings = charger_embeddings(cache_path)
    manquants = {k: v for k, v in attendu.items() if k not in embeddings}
    if not manquants:
        return {k: embeddings[k] for k in attendu if k in embeddings}

    print(f"→ Calcul de {len(manquants)} embedding(s) de thème(s) (pré-tri)...")

    par_cle: dict[str, list[tuple[str, str]]] = {}
    for cle_theme, (categorie, theme) in manquants.items():
        par_cle.setdefault(get_api_key_for_category(categorie), []).append((cle_theme, theme))

    for cle, elements in par_cle.items():
        if not cle:
            categories = ", ".join(sorted({attendu[k][0] for k, _ in elements}))
            raise RuntimeError(
                "Aucune clé API Gemini disponible pour les embeddings de thèmes "
                f"(catégories: {categories}). "
                "Définir GEMINI_KEY_NEWS, GEMINI_KEY_THESES ou GEMINI_KEY."
            )
        modele = GoogleGenerativeAIEmbeddings(
            model=MODELE_EMBEDDING,
            api_key=cle,
            output_dimensionality=768,
        )
        cles = [k for k, _ in elements]
        textes = [t for _, t in elements]
        print(f"  Clé {_libelle_cle(cle)} : {len(textes)} thème(s).")
        vecteurs = appeler_avec_reessai(modele.embed_documents, textes)
        for cle_theme, vecteur in zip(cles, vecteurs):
            embeddings[cle_theme] = np.asarray(vecteur, dtype=np.float32)

    sauvegarder_embeddings(cache_path, embeddings)
    return {k: embeddings[k] for k in attendu if k in embeddings}


def score_theme_article(article: dict, article_embedding: np.ndarray, theme_embeddings: dict[str, np.ndarray]) -> tuple[float | None, str | None]:
    """Retourne (score_max, theme_label) pour l'article dans sa catégorie."""
    categorie = article.get("categorie", "")
    themes = THEMES_PRETRI.get(categorie, [])
    if not themes or article_embedding is None:
        return None, None

    meilleur_score = None
    meilleur_theme = None
    for idx, theme in enumerate(themes):
        cle = f"{_normaliser_texte(categorie)[:20]}__{idx}__{_slug_theme(theme)}"
        vec_theme = theme_embeddings.get(cle)
        if vec_theme is None:
            continue
        score = similarite_cosinus(article_embedding, vec_theme)
        if meilleur_score is None or score > meilleur_score:
            meilleur_score = score
            meilleur_theme = theme
    return (round(float(meilleur_score), 4) if meilleur_score is not None else None), meilleur_theme


def construire_groupes_doublons(articles: list[dict], paires: list[tuple[str, str, float]]) -> dict[str, str]:
    """Retourne article_id -> id représentant de cluster (union-find sur paires)."""
    parent = {a.get("article_id"): a.get("article_id") for a in articles if a.get("article_id")}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    for id1, id2, _score in paires:
        if id1 in parent and id2 in parent:
            union(id1, id2)

    return {aid: find(aid) for aid in parent}


def calculer_paires_intra_categorie(
    articles: list[Article],
    embeddings: dict[str, np.ndarray],
    seuil: float = SEUIL_DOUBLON,
) -> list[tuple[str, str, float]]:
    """Calcule les paires proches uniquement à l'intérieur d'une même catégorie."""
    par_categorie: dict[str, list[tuple[str, np.ndarray]]] = {}
    for article in articles:
        if article.article_id in embeddings:
            par_categorie.setdefault(article.categorie, []).append(
                (article.article_id, embeddings[article.article_id])
            )

    resultats: list[tuple[str, str, float]] = []
    for categorie, disponibles in par_categorie.items():
        if len(disponibles) < 2:
            continue
        for i in range(len(disponibles)):
            id1, vec1 = disponibles[i]
            for j in range(i + 1, len(disponibles)):
                id2, vec2 = disponibles[j]
                score = similarite_cosinus(vec1, vec2)
                if score >= seuil:
                    resultats.append((id1, id2, round(score, 3)))
        print(f"  - {categorie}: {len(disponibles)} article(s) comparés")
    resultats.sort(key=lambda x: x[2], reverse=True)
    print(f"  {len(resultats)} paire(s) de doublons intra-catégorie détectée(s) (seuil {seuil}).")
    return resultats


def choisir_representant_cluster(ids_cluster: list[str], articles_par_id: dict[str, dict]) -> str:
    def cle(article_id: str):
        a = articles_par_id.get(article_id, {})
        score = a.get("pretri_score_theme")
        score = float(score) if isinstance(score, (int, float)) else -1.0
        ts = _parser_date_locale(a.get("date_locale"))
        ts_val = ts.timestamp() if ts else 0.0
        resume_len = len((a.get("resume") or ""))
        return (score, ts_val, resume_len)
    return sorted(ids_cluster, key=cle, reverse=True)[0]


def appliquer_filtre_avant_embedding(journal: dict) -> dict:
    """Filtre déterministe AVANT embeddings pour réduire le volume des thèses/recherche.

    - Filtre langue (thèses/recherche uniquement, FR/EN par défaut).
    - Pour les thèses arXiv (legacy), conserve seulement les types autorisés.
    - Plafond global des articles thèses/recherche les plus récents avant embedding.
    """
    articles = journal.get("articles", [])
    stats = {
        "candidats_total": 0,
        "retenus": 0,
        "ignores_langue": 0,
        "ignores_type_arxiv": 0,
        "ignores_plafond": 0,
        "plafond_avant_embedding": PRETRI_MAX_THESES_AVANT_EMBEDDING,
        "types_arxiv_autorises": sorted(PRETRI_ARXIV_TYPES_AUTORISES),
        "langues_autorisees": sorted(THESES_LANG_ALLOWED),
        "langue_inconnue": THESES_LANG_UNKNOWN_POLICY,
    }

    candidats: list[dict] = []
    for a in articles:
        if not est_categorie_these_ou_recherche(a.get("categorie", "")):
            continue
        if not article_dans_scope(a.get("categorie", "")):
            # Hors scope (ex: run news) : ne pas marquer ni plafonner ces articles.
            continue
        if a.get("analyse") is not None:
            continue
        stats["candidats_total"] += 1

        # Réinitialiser un éventuel skip d'un run précédent : le filtre est recalculé
        # à chaque run (la langue ou les plafonds peuvent avoir changé).
        if str(a.get("statut", "")).startswith("skip_pre_embedding_"):
            a["statut"] = "recu"
            a["pretri_decision"] = None
            a["pretri_reason"] = None

        # Langue (thèses/recherche uniquement)
        ok_lang, lang_norm, raison_lang = langue_autorisee_pour_these(a)
        a["langue_detectee"] = lang_norm or a.get("langue")
        if not ok_lang:
            a["pretri_decision"] = "skip_lang"
            a["pretri_reason"] = raison_lang
            a["statut"] = "skip_pre_embedding_lang"
            stats["ignores_langue"] += 1
            continue

        # Legacy arXiv: si le type est présent, on filtre sur "new" uniquement
        announce_type = extraire_type_annonce_arxiv(a)
        if announce_type is not None:
            a["pretri_arxiv_announce_type"] = announce_type
            if announce_type not in PRETRI_ARXIV_TYPES_AUTORISES:
                a["pretri_decision"] = "skip_pre_embedding_arxiv_type"
                a["pretri_reason"] = (
                    f"Entrée arXiv exclue avant embedding (announce type={announce_type}, "
                    f"autorisé={','.join(sorted(PRETRI_ARXIV_TYPES_AUTORISES))})"
                )
                a["statut"] = "skip_pre_embedding_arxiv_type"
                stats["ignores_type_arxiv"] += 1
                continue

        candidats.append(a)

    # Plafond global thèses/recherche (les plus récents)
    candidats.sort(key=lambda x: get_article_date(x), reverse=True)
    retenus = candidats[:PRETRI_MAX_THESES_AVANT_EMBEDDING]
    retenus_ids = {a.get("article_id") for a in retenus}
    stats["retenus"] = len(retenus)

    for a in candidats:
        if a.get("article_id") in retenus_ids:
            # Réactiver les anciens skips pretri si désormais retenu
            if a.get("statut") == "skip_pretri":
                a["statut"] = "recu"
                a["pretri_decision"] = None
                a["pretri_reason"] = None
            continue
        if a.get("analyse") is not None:
            continue
        a["pretri_decision"] = "skip_pre_embedding_cap"
        a["pretri_reason"] = (
            f"Exclu avant embedding (plafond {PRETRI_MAX_THESES_AVANT_EMBEDDING} thèses/recherche les plus récentes)"
        )
        a["statut"] = "skip_pre_embedding_cap"
        stats["ignores_plafond"] += 1

    journal["pretri_avant_embedding"] = stats
    return stats


def appliquer_pretri_selection(
    journal: dict,
    embeddings: dict[str, np.ndarray],
    paires: list[tuple[str, str, float]],
    theme_embeddings: dict[str, np.ndarray],
) -> dict:
    """Calcule score thème + décision de sélection LLM selon budget tokens estimés."""
    articles = journal.get("articles", [])
    articles_par_id = {a.get("article_id"): a for a in articles if a.get("article_id")}

    # 1) Scores thèmes
    for a in articles:
        aid = a.get("article_id")
        emb = embeddings.get(aid)
        if emb is None:
            a["pretri_score_theme"] = None
            a["pretri_theme"] = None
            continue
        score, theme = score_theme_article(a, emb, theme_embeddings)
        a["pretri_score_theme"] = score
        a["pretri_theme"] = theme

    # 2) Doublons (intra-catégorie, paires déjà filtrées plus bas mais on sécurise)
    groupes = construire_groupes_doublons(articles, paires)
    clusters: dict[str, list[str]] = {}
    for aid, root in groupes.items():
        clusters.setdefault(root, []).append(aid)
    representants = {}
    for root, ids in clusters.items():
        rep = choisir_representant_cluster(ids, articles_par_id)
        for aid in ids:
            representants[aid] = rep

    # 3) Buckets / budgets (70% info, 30% global, thèses plafonnées)
    total_budget = max(0, PRETRI_BUDGET_TOKENS_TOTAL)
    budget_info = int(total_budget * PRETRI_REPARTITION.get("info", 0.70))
    budget_global = int(total_budget * PRETRI_REPARTITION.get("global", 0.30))
    budget_theses = min(PRETRI_MAX_THESES_TOKENS, budget_info)
    budget_info_articles = max(0, budget_info - budget_theses)

    budgets_restants = {
        "info": budget_info_articles,
        "global": budget_global,
        "these": budget_theses,
    }
    compte_bucket = {"info": 0, "global": 0, "these": 0}
    compte_categorie_these: dict[str, int] = {cat: 0 for cat in PRETRI_CAP_THESES_PAR_CATEGORIE}

    # Réinitialiser décisions des articles non analysés
    for a in articles:
        if a.get("analyse") is not None:
            a["pretri_decision"] = "deja_analyse"
            a["pretri_reason"] = "Analyse déjà présente"
            continue
        if a.get("statut") == "echec":
            a["pretri_decision"] = "echec"
            a["pretri_reason"] = "Échec définitif précédent"
            continue
        a["pretri_decision"] = None
        a["pretri_reason"] = None

    # Candidats
    candidats = []
    for a in articles:
        if a.get("analyse") is not None or a.get("statut") == "echec":
            continue
        aid = a.get("article_id")
        cat = a.get("categorie", "")
        bucket = "global" if cat == "Les grandes info du jour" else ("info" if cat == "Avancé informatique" else ("these" if est_categorie_these_ou_recherche(cat) else "autre"))
        a["pretri_bucket"] = bucket
        a["pretri_is_duplicate"] = representants.get(aid) != aid
        a["pretri_representant_id"] = representants.get(aid)

        # Hors scope du run (ex: scope=news -> thèses/recherche non traitées)
        if not article_dans_scope(cat):
            a["pretri_decision"] = "hors_scope"
            a["pretri_reason"] = f"Hors scope du run ({PIPELINE_SCOPE})"
            continue

        # Règles dures
        if str(a.get("statut", "")).startswith("skip_pre_embedding_"):
            a["pretri_decision"] = a.get("statut")
            a["pretri_reason"] = a.get("pretri_reason") or "Exclu avant embedding"
            continue

        if a["pretri_is_duplicate"]:
            a["pretri_decision"] = "skip_duplicate"
            a["pretri_reason"] = f"Doublon probable du cluster (représentant: {a['pretri_representant_id']})"
            a["statut"] = "skip_pretri"
            continue

        if cat == "Thèse sortie" and est_these_arxiv(a):
            t = extraire_type_annonce_arxiv(a)
            a["pretri_arxiv_announce_type"] = t
            if t not in PRETRI_ARXIV_TYPES_AUTORISES:
                a["pretri_decision"] = "skip_arxiv_non_new"
                a["pretri_reason"] = f"Thèse arXiv ignorée pour le moment (announce type={t or 'inconnu'})"
                a["statut"] = "skip_pretri"
                continue
        elif cat == "Thèse sortie":
            a["pretri_arxiv_announce_type"] = extraire_type_annonce_arxiv(a)

        score = a.get("pretri_score_theme")
        if score is None:
            # Sans embedding/score thème, on ne tente pas de pré-tri fin: laisser passer en dernier recours.
            score_tri = -1.0
        else:
            score_tri = float(score)

        # Seuil de pertinence (évite d'envoyer des articles trop éloignés des thèmes)
        if isinstance(score, (int, float)) and float(score) < PRETRI_THEME_SEUIL_MIN and cat != "Thèse sortie":
            a["pretri_decision"] = "skip_theme"
            a["pretri_reason"] = f"Score thème trop faible ({float(score):.3f} < {PRETRI_THEME_SEUIL_MIN})"
            a["statut"] = "skip_pretri"
            continue

        candidats.append((score_tri, get_article_date(a), a))

    # Tri: meilleur score thème puis plus récent
    candidats.sort(key=lambda x: (x[0], x[1]), reverse=True)

    for score_tri, _ts, a in candidats:
        bucket = a.get("pretri_bucket", "autre")
        cout = int(a.get("tokens_est_analyse") or 0)
        if bucket not in budgets_restants:
            a["pretri_decision"] = "skip_pretri"
            a["pretri_reason"] = "Bucket non configuré"
            a["statut"] = "skip_pretri"
            continue

        # Cap spécifique thèses (global + par catégorie de source)
        if bucket == "these":
            cat_article = a.get("categorie", "")
            cap_cat = PRETRI_CAP_THESES_PAR_CATEGORIE.get(cat_article)
            if compte_bucket["these"] >= PRETRI_MAX_THESES:
                a["pretri_decision"] = "skip_budget"
                a["pretri_reason"] = f"Plafond thèses atteint ({PRETRI_MAX_THESES} articles max)"
                a["statut"] = "skip_pretri"
                continue
            if cap_cat is not None and compte_categorie_these.get(cat_article, 0) >= cap_cat:
                a["pretri_decision"] = "skip_budget"
                a["pretri_reason"] = (
                    f"Plafond {cat_article} atteint ({cap_cat} fiches max)"
                )
                a["statut"] = "skip_pretri"
                continue

        if cout > budgets_restants[bucket]:
            a["pretri_decision"] = "skip_budget"
            a["pretri_reason"] = f"Budget tokens {bucket} insuffisant ({cout} > {budgets_restants[bucket]} restants)"
            a["statut"] = "skip_pretri"
            continue

        # Sélectionné
        a["pretri_decision"] = "select"
        a["pretri_reason"] = f"Sélectionné (score thème {score_tri:.3f}, coût estimé {cout} tokens)"
        a["statut"] = "a_analyser"
        budgets_restants[bucket] -= cout
        compte_bucket[bucket] += 1
        cat_article = a.get("categorie", "")
        if cat_article in compte_categorie_these:
            compte_categorie_these[cat_article] += 1

    resume = {
        "budget_total_tokens_est": total_budget,
        "budgets_initiaux": {
            "info": budget_info_articles,
            "global": budget_global,
            "these": budget_theses,
        },
        "budgets_restants": budgets_restants,
        "selectionnes": compte_bucket,
        "selectionnes_par_categorie_these": compte_categorie_these,
        "caps_categorie_these": dict(PRETRI_CAP_THESES_PAR_CATEGORIE),
        "skips": {},
    }
    for a in articles:
        d = a.get("pretri_decision")
        if d and d.startswith("skip_"):
            resume["skips"][d] = resume["skips"].get(d, 0) + 1
    journal["pretri"] = resume
    return resume


def charger_embeddings(chemin: Path) -> dict[str, np.ndarray]:
    """Charge un fichier .npz d'embeddings, ou renvoie un dictionnaire vide."""
    if not chemin.exists():
        return {}
    try:
        with np.load(chemin) as donnees:
            return {cle: donnees[cle].astype(np.float32) for cle in donnees.files}
    except Exception as erreur:
        print(f"  ⚠ Fichier d'embeddings illisible ({chemin}) : {erreur}. Recalcul complet.")
        return {}


def sauvegarder_embeddings(chemin: Path, embeddings: dict[str, np.ndarray]) -> None:
    """Écrit le fichier .npz de façon atomique."""
    chemin.parent.mkdir(parents=True, exist_ok=True)
    temporaire = chemin.parent / f"{chemin.name}.tmp.npz"
    np.savez_compressed(temporaire, **embeddings)
    os.replace(temporaire, chemin)


def completer_embeddings(
    articles: list[Article],
    embeddings: dict[str, np.ndarray],
    chemin: Path,
    taille_lot: int = TAILLE_LOT_EMBEDDING,
) -> int:
    """Calcule uniquement les embeddings manquants, lot par lot, avec sauvegarde.

    Les articles sont regroupés par clé API (news vs thèses) afin de respecter
    la séparation des quotas et des clés.
    """
    manquants = [a for a in articles if a.article_id and a.article_id not in embeddings]
    if not manquants:
        print(f"  Embeddings déjà en cache : {len(embeddings)} vecteur(s) disponible(s).")
        return 0

    lots_par_cle: dict[str, list[Article]] = {}
    for article in manquants:
        cle = get_api_key_for_category(article.categorie)
        lots_par_cle.setdefault(cle, []).append(article)

    print(
        f"→ Calcul de {len(manquants)} embedding(s) manquant(s) "
        f"(taille de lot : {taille_lot})..."
    )

    total = 0
    for cle, articles_cle in lots_par_cle.items():
        if not cle:
            categories = ", ".join(sorted({a.categorie for a in articles_cle}))
            raise RuntimeError(
                "Aucune clé API Gemini disponible pour les embeddings "
                f"(catégories: {categories}). "
                "Définir GEMINI_KEY_NEWS, GEMINI_KEY_THESES ou GEMINI_KEY."
            )
        print(
            f"  Clé {_libelle_cle(cle)} : {len(articles_cle)} embedding(s) à calculer."
        )
        embeddings_model = GoogleGenerativeAIEmbeddings(
            model=MODELE_EMBEDDING,
            api_key=cle,
            output_dimensionality=768,
        )

        total_cle = 0
        for debut in range(0, len(articles_cle), taille_lot):
            lot = articles_cle[debut:debut + taille_lot]
            textes = [construire_texte_embedding(a) for a in lot]
            vecteurs = appeler_avec_reessai(embeddings_model.embed_documents, textes)
            for article, vecteur in zip(lot, vecteurs):
                embeddings[article.article_id] = np.asarray(vecteur, dtype=np.float32)
            total_cle += len(vecteurs)
            total += len(vecteurs)
            sauvegarder_embeddings(chemin, embeddings)
            print(
                f"  [{_libelle_cle(cle)}] {total_cle}/{len(articles_cle)} "
                "embedding(s) généré(s) et sauvegardé(s)."
            )

    return total


def calculer_paires_depuis_embeddings(
    articles: list[Article],
    embeddings: dict[str, np.ndarray],
    seuil: float = SEUIL_DOUBLON,
) -> list[tuple[str, str, float]]:
    """Calcule les paires proches à partir des embeddings en cache (aucun appel API)."""
    disponibles = [
        (a.article_id, embeddings[a.article_id])
        for a in articles
        if a.article_id in embeddings
    ]
    if len(disponibles) < 2:
        return []

    resultats: list[tuple[str, str, float]] = []
    for i in range(len(disponibles)):
        id1, vec1 = disponibles[i]
        for j in range(i + 1, len(disponibles)):
            id2, vec2 = disponibles[j]
            score = similarite_cosinus(vec1, vec2)
            if score >= seuil:
                resultats.append((id1, id2, round(score, 3)))
    resultats.sort(key=lambda x: x[2], reverse=True)
    print(f"  {len(resultats)} paire(s) d'articles proches détectée(s) (seuil {seuil}).")
    return resultats


# ---------------------------------------------------------------------------
# Récupération des flux RSS
# ---------------------------------------------------------------------------

def nettoyer_texte(texte: str) -> str:
    # Supprime les balises HTML éventuelles et compresse les espaces
    sans_html = re.sub(r"<[^>]+>", " ", texte or "")
    return re.sub(r"\s+", " ", sans_html).strip()


def extraire_date_locale(entry: dict, fuseau_local: ZoneInfo) -> datetime | None:
    # feedparser fournit `published_parsed` en UTC (time.struct_time)
    struct_time = entry.get("published_parsed") or entry.get("updated_parsed")
    if not struct_time:
        return None

    dt_utc = datetime(*struct_time[:6], tzinfo=timezone.utc)
    return dt_utc.astimezone(fuseau_local)


def est_article_exclu(categorie: str, source: str, lien: str, titre: str = "", resume: str = "") -> bool:
    """Filtre les contenus hors périmètre (ex: bioRxiv / contenus non pertinents)."""
    texte_source = f"{source} {lien}".lower()
    if categorie in {"Thèse sortie", "Thèses reconnues", "Recherche informatique"} and "biorxiv" in texte_source:
        return True
    return False


def article_dans_scope(categorie: str, scope: str | None = None) -> bool:
    scope = _normaliser_scope(scope or PIPELINE_SCOPE)
    if scope == "all":
        return True
    is_these = est_categorie_these_ou_recherche(categorie)
    return is_these if scope == "theses" else (not is_these)


def recuperer_articles_du_jour(
    fuseau_str: str = "Europe/Paris",
    fenetre_heures: float = 24.0,
    scope: str | None = None,
) -> list[Article]:
    scope = _normaliser_scope(scope or PIPELINE_SCOPE)
    fuseau_local = ZoneInfo(fuseau_str)
    limite = datetime.now(fuseau_local) - timedelta(hours=fenetre_heures)
    articles_du_jour: list[Article] = []
    liens_vus: set[str] = set()

    print(
        f"→ Récupération des articles publiés dans les dernières "
        f"{fenetre_heures:.0f} h ({fuseau_str})... [scope={scope}]"
    )

    if scope in {"all", "news"}:
        for categorie, urls in FLUX_PAR_CATEGORIE.items():
            print(f"\n  [{categorie}] {len(urls)} flux")
            for url in urls:
                print(f"    → {url}")
                flux = feedparser.parse(
                    url,
                    agent="NewsApp/1.0 (+https://localhost)",
                )
                source_nom = flux.feed.get("title", url).strip()

                for entry in flux.entries:
                    date_locale = extraire_date_locale(entry, fuseau_local)
                    if date_locale is None or date_locale < limite:
                        continue

                    lien = (entry.get("link") or "").strip()
                    if lien and lien in liens_vus:
                        continue
                    if lien:
                        liens_vus.add(lien)

                    titre = nettoyer_texte(entry.get("title", "Sans titre"))
                    resume = nettoyer_texte(entry.get("summary") or entry.get("description") or "")
                    if est_article_exclu(categorie, source_nom, lien, titre, resume):
                        continue

                    articles_du_jour.append(
                        Article(
                            categorie=categorie,
                            source=source_nom,
                            titre=titre,
                            lien=lien,
                            date_locale=date_locale,
                            resume=resume,
                        )
                    )
    else:
        print("  (RSS news ignorées: scope=theses)")

    # --- Thèses / recherche (HAL + OpenAlex) via script dédié ---
    if scope in {"all", "theses"}:
        print("\n  [Thèses / Recherche] récupération via script/fetch_theses.py")
        try:
            theses = fetch_theses_du_jour(fuseau_str=fuseau_str, fenetre_heures=fenetre_heures)
        except Exception as e:
            print(f"  ⚠ Erreur récupération thèses/recherche: {e}")
            theses = []

        for item in theses:
            categorie = (item.get("categorie") or "").strip()
            source_nom = (item.get("source") or "").strip()
            titre = nettoyer_texte(item.get("titre") or "")
            lien = (item.get("lien") or "").strip()
            resume = nettoyer_texte(item.get("resume") or "")
            langue = (item.get("langue") or "").strip().lower() or None
            date_locale = item.get("date_locale")
            if isinstance(date_locale, str):
                date_locale = _parser_date_locale(date_locale)

            if not categorie or not titre or not lien:
                continue
            if date_locale is None or date_locale < limite:
                # garde-fou 24h
                continue
            if lien in liens_vus:
                continue
            if est_article_exclu(categorie, source_nom, lien, titre, resume):
                continue

            liens_vus.add(lien)
            articles_du_jour.append(
                Article(
                    categorie=categorie,
                    source=source_nom,
                    titre=titre,
                    lien=lien,
                    date_locale=date_locale,
                    resume=resume,
                    langue=langue,
                )
            )
    else:
        print("  (Thèses/recherche ignorées: scope=news)")

    print(f"\n  {len(articles_du_jour)} article(s) retenu(s) après filtrage.")
    return articles_du_jour


# ---------------------------------------------------------------------------
# Analyse LLM
# ---------------------------------------------------------------------------

def _formater_contexte_paires(
    ids_lot: set[str],
    paires: list[tuple[str, str, float]] | None,
) -> str:
    if not paires:
        return "Aucune paire similaire fournie."

    lignes: list[str] = []
    for id1, id2, score in paires:
        if id1 in ids_lot or id2 in ids_lot:
            lignes.append(f"- {id1} et {id2} sont proches (similarité : {score:.3f})")

    return "\n".join(lignes) if lignes else "Aucune paire similaire dans ce lot."


def traiter_par_lots(
    articles: list[Article],
    llm: ChatGoogleGenerativeAI | None,
    paires: list[tuple[str, str, float]] | None = None,
    taille_lot: int = TAILLE_LOT_ANALYSE,
    pause_secondes: float = PAUSE_ENTRE_LOTS,
    dry_run: bool = False,
    indices_a_traiter: list[int] | None = None,
    on_lot_termine: Callable[[list[ArticleAnalyse], list[str]], None] | None = None,
) -> list[ArticleAnalyse]:
    """Analyse les articles indiqués, lot par lot.

    `indices_a_traiter` permet de ne traiter qu'une partie des articles (reprise).
    `on_lot_termine(analyses, ids_lot)` est appelé après chaque lot réussi pour
    persister l'avancement.
    """
    structured_llm = (
        None
        if dry_run or llm is None
        else llm.with_structured_output(LotArticlesAnalyse, method="json_schema")
    )
    resultats: list[ArticleAnalyse] = []
    indices = (
        list(range(len(articles)))
        if indices_a_traiter is None
        else list(indices_a_traiter)
    )
    nombre_lots = (len(indices) + taille_lot - 1) // taille_lot if indices else 0

    for numero_lot, debut in enumerate(range(0, len(indices), taille_lot), start=1):
        indices_lot = indices[debut:debut + taille_lot]
        lot = [articles[idx] for idx in indices_lot]
        ids_lot = [art.article_id for art in lot]

        print(
            f"\n→ Analyse LLM du lot {numero_lot}/{nombre_lots} "
            f"({len(lot)} article(s))..."
        )

        texte_lot = "\n".join(
            f"- ID={art.article_id} | [{art.categorie}] ({art.source}) {art.titre} "
            f"| Lien: {art.lien} | Résumé: {art.resume[:280]}"
            for art in lot
        )

        contexte_paires = _formater_contexte_paires(set(ids_lot), paires)

        prompt = (
            "Tu es un éditeur de veille.\n"
            "Analyse chacun des articles suivants, synthétise-le de façon concise et factuelle, "
            "et attribue des notes entières de 0 à 10 pour chaque critère :\n"
            "- incitation_au_clic : 0 (sobre) à 10 (très putaclic / racoleur)\n"
            "- importance_info : 0 (anecdotique) à 10 (très important)\n"
            "- impact_temporel_actuel : 0 (faible / lointain) à 10 (conséquence immédiate aujourd'hui)\n"
            "- profondeur_technique_ou_scientifique : 0 (généraliste) à 10 (pointu / technique / recherche)\n"
            "- fiabilite_et_factuel : 0 (spéculatif / éditorial) à 10 (factuel et précis)\n\n"
            "Tiens compte des paires similaires détectées ci-dessous pour renseigner "
            "`ids_articles_proches` et `est_doublon_probable` (garde `est_doublon_probable=False` "
            "sur l'article le plus complet ou le plus factuel du groupe) :\n"
            f"{contexte_paires}\n\n"
            "Articles du lot :\n"
            f"{texte_lot}"
        )

        if dry_run or structured_llm is None:
            print(prompt)
        else:
            reponse: LotArticlesAnalyse = appeler_avec_reessai(
                structured_llm.invoke, prompt
            )
            resultats.extend(reponse.articles)
            print(f"  {len(reponse.articles)} article(s) analysé(s).")
            if on_lot_termine is not None:
                on_lot_termine(reponse.articles, ids_lot)

        if numero_lot < nombre_lots and pause_secondes > 0:
            time.sleep(pause_secondes)

    return resultats


# ---------------------------------------------------------------------------
# Export
# ---------------------------------------------------------------------------

def get_article_date(article: dict | Article) -> float:
    raw = article.get("date_locale") if isinstance(article, dict) else getattr(article, "date_locale", None)
    dt = _parser_date_locale(raw) if not isinstance(raw, datetime) else raw
    return dt.timestamp() if dt else 0.0


def _serialiser_valeur(valeur):
    if isinstance(valeur, datetime):
        return valeur.isoformat()
    return valeur


def _parser_date_locale(valeur: datetime | str | None) -> datetime | None:
    """Convertit une date ISO issue du JSON en datetime, sinon renvoie None."""
    if isinstance(valeur, datetime):
        return valeur
    if not isinstance(valeur, str) or not valeur.strip():
        return None
    try:
        return datetime.fromisoformat(valeur.strip().replace(" ", "T", 1))
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# Journal de reprise
# ---------------------------------------------------------------------------

def chemin_journal(date_jour: str) -> Path:
    return JOURNAL_DIR / f"{date_jour}.json"


def chemin_embeddings(date_jour: str) -> Path:
    return EMBEDDINGS_DIR / f"{date_jour}.npz"


def journal_vide(date_jour: str, fuseau_str: str) -> dict:
    maintenant = datetime.now(timezone.utc).isoformat()
    return {
        "version": JOURNAL_VERSION,
        "date": date_jour,
        "fuseau": fuseau_str,
        "statut": "en_cours",
        "cree_le": maintenant,
        "maj_le": maintenant,
        "modeles": {
            "embedding": MODELE_EMBEDDING,
            "embedding_texte": f"theses={THESES_EMBEDDING_TEXT_MODE};news={NEWS_EMBEDDING_TEXT_MODE}",
            "analyse": MODELE_ANALYSE,
            "analyse_news": MODELE_ANALYSE_NEWS,
            "analyse_theses": MODELE_ANALYSE_THESES,
            "version_prompt": PROMPT_VERSION,
        },
        "articles": [],
        "paires": [],
        "scopes_traites": [],
        "quota": {"bloque_jusqua": None, "derniere_erreur": None},
        "actions": [],
    }


def journaliser(journal: dict, type_action: str, detail: str) -> None:
    journal.setdefault("actions", []).append(
        {
            "ts": datetime.now(timezone.utc).isoformat(),
            "type": type_action,
            "detail": detail,
        }
    )


def sauvegarder_journal(journal: dict, chemin: Path) -> None:
    """Écrit le journal de façon atomique pour résister à une interruption."""
    journal["maj_le"] = datetime.now(timezone.utc).isoformat()
    chemin.parent.mkdir(parents=True, exist_ok=True)
    temporaire = chemin.with_name(chemin.name + ".tmp")
    temporaire.write_text(
        json.dumps(journal, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.replace(temporaire, chemin)


def charger_journal(chemin: Path) -> dict | None:
    if not chemin.exists():
        return None
    try:
        journal = json.loads(chemin.read_text(encoding="utf-8"))
    except Exception as erreur:
        print(f"  ⚠ Journal illisible ({chemin}) : {erreur}. Il sera recréé.")
        return None

    if journal.get("version") != JOURNAL_VERSION:
        print(
            f"  ⚠ Version de journal inconnue ({journal.get('version')}). "
            "Il sera recréé."
        )
        return None

    journal.setdefault("articles", [])
    journal.setdefault("paires", [])
    journal.setdefault("actions", [])
    journal.setdefault("quota", {"bloque_jusqua": None, "derniere_erreur": None})

    modeles = journal.get("modeles") or {}
    journal["modeles"] = modeles
    if (
        modeles.get("version_prompt") != PROMPT_VERSION
        or modeles.get("analyse") != MODELE_ANALYSE
    ):
        if any(article.get("analyse") is not None for article in journal["articles"]):
            print("  Prompt ou modèle d'analyse modifié : analyses invalidées.")
        for article in journal["articles"]:
            if article.get("analyse") is not None:
                article["analyse"] = None
            if article.get("statut") == "analyse_ok":
                article["statut"] = "embedding_ok"
            article["tentatives"] = 0
        modeles["version_prompt"] = PROMPT_VERSION
        modeles["analyse"] = MODELE_ANALYSE
    modeles.setdefault("embedding", MODELE_EMBEDDING)

    return journal


def _prochain_numero_article(journal: dict) -> int:
    numeros = [
        int(article["article_id"][1:])
        for article in journal["articles"]
        if str(article.get("article_id", "")).startswith("A")
        and str(article.get("article_id", ""))[1:].isdigit()
    ]
    return max(numeros, default=0) + 1


def fusionner_articles_journal(journal: dict, nouveaux: list[Article]) -> int:
    """Ajoute les articles inédits en conservant les IDs et analyses existants."""
    liens = {
        article["lien"]: article
        for article in journal["articles"]
        if article.get("lien")
    }
    prochain = _prochain_numero_article(journal)
    ajoutes = 0

    for art in nouveaux:
        if art.lien and art.lien in liens:
            existant = liens[art.lien]
            # Complète la langue si elle arrive plus tard (sans écraser une valeur existante utile)
            if not existant.get("langue") and art.langue:
                existant["langue"] = art.langue
            continue

        entree = {
            "article_id": f"A{prochain}",
            "categorie": art.categorie,
            "source": art.source,
            "titre": art.titre,
            "lien": art.lien,
            "date_locale": _serialiser_valeur(art.date_locale),
            "resume": art.resume,
            "langue": art.langue,
            "statut": "recu",
            "analyse": None,
            "tentatives": 0,
        }
        journal["articles"].append(entree)
        if art.lien:
            liens[art.lien] = entree
        prochain += 1
        ajoutes += 1

    return ajoutes


def articles_depuis_journal(journal: dict) -> list[Article]:
    return [
        Article(
            categorie=article["categorie"],
            source=article["source"],
            titre=article["titre"],
            lien=article.get("lien", ""),
            date_locale=_parser_date_locale(article.get("date_locale")),
            resume=article.get("resume", ""),
            article_id=article["article_id"],
            langue=article.get("langue"),
        )
        for article in journal["articles"]
    ]


def ecrire_snapshot_articles(journal: dict) -> None:
    """Écrit `articles_jour.json` à partir du journal (sans les champs de reprise)."""
    champs_exclus = {"analyse", "statut", "tentatives"}
    donnees = [
        {cle: valeur for cle, valeur in article.items() if cle not in champs_exclus}
        for article in journal["articles"]
    ]
    DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
    DATA_PATH.write_text(
        json.dumps(donnees, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def purger_anciens_fichiers(jours: int = RETENTION_JOURS) -> None:
    """Supprime les journaux et embeddings plus vieux que `jours` jours."""
    limite = datetime.now(timezone.utc) - timedelta(days=jours)
    supprimes = 0

    for dossier, motif in ((JOURNAL_DIR, "*.json"), (EMBEDDINGS_DIR, "*.npz")):
        if not dossier.exists():
            continue
        for fichier in dossier.glob(motif):
            try:
                date_fichier = datetime.fromisoformat(fichier.stem)
            except ValueError:
                continue
            date_fichier = date_fichier.replace(tzinfo=timezone.utc)
            if date_fichier < limite:
                fichier.unlink(missing_ok=True)
                supprimes += 1

    if supprimes:
        print(f"  {supprimes} fichier(s) de plus de {jours} jour(s) purgé(s).")


def acquerir_verrou():
    """Verrou exclusif non bloquant pour éviter deux runs simultanés."""
    LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    handle = LOCK_PATH.open("w")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        handle.close()
        return None
    return handle


def exporter_articles_analyses(
    journal: dict,
    chemin_sortie: Path = ANALYSE_PATH,
    fuseau_str: str = "Europe/Paris",
) -> Path:
    """Reconstruit `article_jour_analyse.json` à partir du journal du jour."""
    articles_enrichis: list[dict] = []

    for article in journal["articles"]:
        articles_enrichis.append(
            {
                "article_id": article["article_id"],
                "categorie": article["categorie"],
                "source": article["source"],
                "titre": article["titre"],
                "lien": article.get("lien", ""),
                "date_locale": article.get("date_locale"),
                "resume": article.get("resume", ""),
                "langue": article.get("langue"),
                "langue_detectee": article.get("langue_detectee"),
                "analyse": article.get("analyse"),
                "statut_traitement": article.get("statut"),
                "tokens_est_titre_resume": article.get("tokens_est_titre_resume"),
                "tokens_est_embedding": article.get("tokens_est_embedding"),
                "tokens_est_analyse": article.get("tokens_est_analyse"),
                "pretri_score_theme": article.get("pretri_score_theme"),
                "pretri_theme": article.get("pretri_theme"),
                "pretri_bucket": article.get("pretri_bucket"),
                "pretri_decision": article.get("pretri_decision"),
                "pretri_reason": article.get("pretri_reason"),
                "pretri_is_duplicate": article.get("pretri_is_duplicate"),
                "pretri_representant_id": article.get("pretri_representant_id"),
                "pretri_arxiv_announce_type": article.get("pretri_arxiv_announce_type"),
            }
        )

    payload = {
        "mis_a_jour_le": datetime.now(timezone.utc).isoformat(),
        "fuseau": fuseau_str,
        "nombre_articles": len(articles_enrichis),
        "nombre_analyses": sum(1 for a in articles_enrichis if a["analyse"] is not None),
        "nombre_ignores_pretri": sum(1 for a in articles_enrichis if str(a.get("statut_traitement", "")).startswith("skip_")),
        "pretri": journal.get("pretri"),
        "pretri_avant_embedding": journal.get("pretri_avant_embedding"),
        "articles": articles_enrichis,
    }

    print(
        f"→ Export de {len(articles_enrichis)} article(s) "
        f"({payload['nombre_analyses']} analyse(s)) vers {chemin_sortie}..."
    )

    chemin_sortie.parent.mkdir(parents=True, exist_ok=True)
    temporaire = chemin_sortie.with_name(chemin_sortie.name + ".tmp")
    temporaire.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.replace(temporaire, chemin_sortie)
    return chemin_sortie


# ---------------------------------------------------------------------------
# Point d'entrée
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    FUSEAU = "Europe/Paris"
    print("=== DÉMARRAGE ===")
    print(
        f"  Scope : {PIPELINE_SCOPE} | clés : news={_libelle_cle(GEMINI_KEY_NEWS)} "
        f"thèses={_libelle_cle(GEMINI_KEY_THESES)}"
    )

    verrou = acquerir_verrou()
    if verrou is None:
        print("Un autre run est déjà en cours (verrou actif). Arrêt.")
        sys.exit(0)

    purger_anciens_fichiers(RETENTION_JOURS)

    date_jour = datetime.now(ZoneInfo(FUSEAU)).strftime("%Y-%m-%d")
    chemin = chemin_journal(date_jour)
    journal = charger_journal(chemin)
    if journal is None:
        journal = journal_vide(date_jour, FUSEAU)
        print(f"  Nouveau journal : {chemin}")
    else:
        print(f"  Journal repris : {chemin} ({len(journal['articles'])} article(s))")

    bloque_jusqua = (journal.get("quota") or {}).get("bloque_jusqua")
    if bloque_jusqua:
        try:
            fin_blocage = datetime.fromisoformat(bloque_jusqua)
        except ValueError:
            fin_blocage = None
        if fin_blocage is not None and fin_blocage > datetime.now(ZoneInfo(FUSEAU)):
            print(f"  Quota en attente jusqu'à {bloque_jusqua} : rien à faire.")
            sys.exit(0)

    # --- Récupération RSS ---
    if RSS:
        print("\n=== ÉTAPE : RÉCUPÉRATION RSS ===")
        nouveaux = recuperer_articles_du_jour(fuseau_str=FUSEAU)
        ajoutes = fusionner_articles_journal(journal, nouveaux)
        print(
            f"=== {len(nouveaux)} article(s) récupéré(s), {ajoutes} nouveau(x), "
            f"{len(journal['articles'])} au total ==="
        )
        journaliser(journal, "recuperation_rss", f"{ajoutes} nouvel/aux article(s)")
        ecrire_snapshot_articles(journal)
        exporter_articles_analyses(journal, fuseau_str=FUSEAU)
        sauvegarder_journal(journal, chemin)

    if not journal["articles"]:
        print("\nAucun article à analyser.")
        if RSS:
            sauvegarder_journal(journal, chemin)
        sys.exit(0)

    if journal.get("statut") == "termine" and not RSS and ANALYSE_PATH.exists():
        scopes_traites = set(journal.get("scopes_traites") or [])
        if PIPELINE_SCOPE in scopes_traites or "all" in scopes_traites:
            print("  Journée déjà terminée pour ce scope : rien à faire.")
            sys.exit(0)

    articles = articles_depuis_journal(journal)

    if not IA:
        print("\nAnalyse IA désactivée (RUN_IA=false).")
        sauvegarder_journal(journal, chemin)
        sys.exit(0)

    if not has_required_api_keys_for_scope(PIPELINE_SCOPE):
        print(
            "\n⚠ Aucune clé API Gemini disponible pour l'analyse IA "
            f"(scope={PIPELINE_SCOPE}). Définir GEMINI_KEY_NEWS, "
            "GEMINI_KEY_THESES ou GEMINI_KEY."
        )
        sys.exit(1)

    print("\n=== ÉTAPE : ANALYSE IA ===")

    try:
        # --- Estimation tokens (pour pilotage budget) ---
        nb_tokens_maj = enrichir_articles_tokens(journal)
        if nb_tokens_maj:
            print(f"  Estimation tokens mise à jour pour {nb_tokens_maj} article(s).")
            exporter_articles_analyses(journal, fuseau_str=FUSEAU)
            sauvegarder_journal(journal, chemin)

        # --- Filtre AVANT embedding (réduit fortement le volume thèses/recherche) ---
        stats_preembed = appliquer_filtre_avant_embedding(journal)
        if stats_preembed.get("candidats_total"):
            print(
                "  Filtre pré-embedding thèses/recherche: "
                f"total={stats_preembed['candidats_total']} "
                f"retenus={stats_preembed['retenus']} "
                f"ignorés_type_arxiv={stats_preembed['ignores_type_arxiv']} "
                f"ignorés_plafond={stats_preembed['ignores_plafond']} "
                f"(plafond={stats_preembed['plafond_avant_embedding']})"
            )
            exporter_articles_analyses(journal, fuseau_str=FUSEAU)
            sauvegarder_journal(journal, chemin)

        # --- Embeddings incrémentaux ---
        embeddings = {}
        embeddings_chemin = chemin_embeddings(date_jour)
        paires_tuple: list[tuple[str, str, float]] = []
        if len(articles) >= 1:
            print("\n=== ÉTAPE : EMBEDDINGS / DOUBLONS / PRÉ-TRI THÈMES ===")
            version_texte_embedding = (
                f"theses={THESES_EMBEDDING_TEXT_MODE};news={NEWS_EMBEDDING_TEXT_MODE}"
            )
            modeles_journal = journal.setdefault("modeles", {})
            modele_embedding_change = modeles_journal.get("embedding") != MODELE_EMBEDDING
            texte_embedding_change = (
                modeles_journal.get("embedding_texte") != version_texte_embedding
            )
            if modele_embedding_change or texte_embedding_change:
                if modele_embedding_change:
                    print(
                        "  Modèle d'embedding modifié : embeddings et analyses invalidés."
                    )
                else:
                    print(
                        "  Mode de texte d'embedding modifié : cache embeddings invalidé "
                        f"({version_texte_embedding})."
                    )
                embeddings = {}
                if modele_embedding_change:
                    for article in journal["articles"]:
                        if article.get("analyse") is not None:
                            article["analyse"] = None
                        if article.get("statut") == "analyse_ok":
                            article["statut"] = "embedding_ok"
                modeles_journal["embedding"] = MODELE_EMBEDDING
                modeles_journal["embedding_texte"] = version_texte_embedding
            else:
                embeddings = charger_embeddings(embeddings_chemin)

            # N'embarque que les articles du scope courant et non exclus avant embedding
            statuts_par_id = {
                a["article_id"]: a.get("statut", "")
                for a in journal["articles"]
                if a.get("article_id")
            }
            articles_a_embedder = [
                a for a in articles
                if article_dans_scope(a.categorie)
                and not statuts_par_id.get(a.article_id, "").startswith("skip_pre_embedding_")
            ]
            generes = completer_embeddings(articles_a_embedder, embeddings, embeddings_chemin)
            for article in journal["articles"]:
                if (
                    article.get("statut") in {"recu", "skip_pretri"}
                    and article["article_id"] in embeddings
                ):
                    # On garde skip_pretri (décision métier) mais on sait que l'embedding existe.
                    if article.get("statut") == "recu":
                        article["statut"] = "embedding_ok"
            if generes:
                journaliser(
                    journal,
                    "embedding",
                    f"{generes} embedding(s) généré(s)",
                )

            # Doublons intra-catégorie uniquement (plus pertinent, évite comparaisons inutiles)
            paires_tuple = calculer_paires_intra_categorie(
                articles, embeddings, SEUIL_DOUBLON
            )
            journal["paires"] = [
                [id1, id2, score] for id1, id2, score in paires_tuple
            ]

            # Pré-tri thèmes (pas de mots-clés) pour limiter les appels LLM
            try:
                theme_embeddings = charger_embeddings_themes()
            except Exception as e:
                print(f"  ⚠ Impossible de calculer les embeddings de thèmes: {e}")
                theme_embeddings = {}

            resume_pretri = appliquer_pretri_selection(
                journal, embeddings, paires_tuple, theme_embeddings
            )
            print(
                "  Pré-tri: "
                f"sélectionnés={resume_pretri['selectionnes']} "
                f"(thèses par catégorie={resume_pretri.get('selectionnes_par_categorie_these')}) "
                f"budgets_restants={resume_pretri['budgets_restants']} "
                f"skips={resume_pretri['skips']}"
            )
            journaliser(
                journal,
                "pretri",
                f"selection={resume_pretri['selectionnes']} skips={resume_pretri['skips']}",
            )
            exporter_articles_analyses(journal, fuseau_str=FUSEAU)
            sauvegarder_journal(journal, chemin)
        else:
            print("  Aucun article : pré-tri ignoré.")

        paires_tuple = [
            (paire[0], paire[1], float(paire[2]))
            for paire in journal.get("paires", [])
        ]

        # --- Analyse LLM incrémentale (seulement les articles sélectionnés par pré-tri) ---
        indices_a_traiter = [
            index
            for index, article in enumerate(journal["articles"])
            if article.get("analyse") is None
            and article.get("statut") not in {"echec", "skip_pretri", "skip_duplicate"}
            and article.get("pretri_decision") == "select"
        ]
        deja_faits = sum(1 for article in journal["articles"] if article.get("analyse") is not None)
        ignores = sum(1 for article in journal["articles"] if str(article.get("statut", "")).startswith("skip_"))
        print(
            f"  {len(indices_a_traiter)} article(s) à analyser (sélectionnés), "
            f"{deja_faits} déjà analysé(s), {ignores} ignoré(s) par pré-tri/règles."
        )

        if indices_a_traiter:
            def _persister_lot(analyses_lot, ids_lot):
                analyses_par_id = {item.article_id: item for item in analyses_lot}
                ids_lot_set = set(ids_lot)
                for article in journal["articles"]:
                    article_id = article["article_id"]
                    if article_id not in ids_lot_set:
                        continue
                    analyse = analyses_par_id.get(article_id)
                    if analyse is not None:
                        article["analyse"] = {
                            "titre_reformule": analyse.titre,
                            "resume_court": analyse.resume_court,
                            "ids_articles_proches": analyse.ids_articles_proches,
                            "est_doublon_probable": analyse.est_doublon_probable,
                            "scores": analyse.scores.model_dump(),
                        }
                        article["statut"] = "analyse_ok"
                    else:
                        article["tentatives"] = article.get("tentatives", 0) + 1
                        if article["tentatives"] >= 3:
                            article["statut"] = "echec"
                journaliser(
                    journal,
                    "analyse_lot",
                    f"{len(analyses_lot)}/{len(ids_lot)} article(s) analysé(s)",
                )
                exporter_articles_analyses(journal, fuseau_str=FUSEAU)
                sauvegarder_journal(journal, chemin)

            # Deux LLM / deux clés : on regroupe les articles par (clé, modèle).
            groupes_indices: dict[tuple[str, str], list[int]] = {}
            for index in indices_a_traiter:
                categorie = journal["articles"][index].get("categorie", "")
                cle = get_api_key_for_category(categorie)
                modele = get_modele_analyse_for_category(categorie)
                groupes_indices.setdefault((cle, modele), []).append(index)

            print("\n=== ÉTAPE : ANALYSE LLM ===")
            for (cle, modele), indices_groupe in groupes_indices.items():
                if not cle:
                    categories = ", ".join(
                        sorted({
                            journal["articles"][i].get("categorie", "")
                            for i in indices_groupe
                        })
                    )
                    print(
                        f"  ⚠ Aucune clé API pour ce groupe ({categories}) : "
                        f"{len(indices_groupe)} article(s) non analysé(s)."
                    )
                    continue
                print(
                    f"  Groupe clé {_libelle_cle(cle)} | modèle {modele} : "
                    f"{len(indices_groupe)} article(s) à analyser."
                )
                llm = ChatGoogleGenerativeAI(
                    model=modele,
                    api_key=cle,
                    temperature=0.2,
                )
                try:
                    traiter_par_lots(
                        articles=articles,
                        llm=llm,
                        paires=paires_tuple,
                        taille_lot=TAILLE_LOT_ANALYSE,
                        pause_secondes=PAUSE_ENTRE_LOTS,
                        indices_a_traiter=indices_groupe,
                        on_lot_termine=_persister_lot,
                    )
                except (QuotaMinuteError, QuotaEpuiseError) as erreur_quota:
                    # Une clé épuisée ne doit pas bloquer l'autre groupe (news vs thèses).
                    libelle = _libelle_cle(cle)
                    print(
                        f"  ⚠ Quota ({libelle}) : {erreur_quota}. "
                        "Passage au groupe suivant ; reprise au prochain run."
                    )
                    journaliser(
                        journal,
                        "quota_groupe",
                        f"{libelle} : {str(erreur_quota)[:300]}",
                    )
                    journal.setdefault("quota_par_cle", {})[libelle] = {
                        "type": (
                            "journalier"
                            if isinstance(erreur_quota, QuotaEpuiseError)
                            else "minute"
                        ),
                        "detail": str(erreur_quota)[:300],
                        "ts": datetime.now(timezone.utc).isoformat(),
                    }
                    exporter_articles_analyses(journal, fuseau_str=FUSEAU)
                    sauvegarder_journal(journal, chemin)
                    continue
        else:
            print("  Aucun article restant à analyser.")

    except QuotaMinuteError as erreur:
        bloque_jusqua = None
        if erreur.delai is not None:
            bloque_jusqua = (
                datetime.now(ZoneInfo(FUSEAU)) + timedelta(seconds=erreur.delai)
            ).isoformat(timespec="seconds")
        journal["statut"] = "quota"
        journal["quota"] = {
            "bloque_jusqua": bloque_jusqua,
            "derniere_erreur": str(erreur)[:500],
        }
        journaliser(
            journal,
            "quota",
            "Quota par minute atteint, reprise au prochain run.",
        )
        exporter_articles_analyses(journal, fuseau_str=FUSEAU)
        sauvegarder_journal(journal, chemin)
        print(
            "\n⚠ Quota par minute atteint et délai trop long pour ce run : "
            "le run s'arrête ; la reprise se fera au prochain cron."
        )
        sys.exit(0)
    except QuotaEpuiseError as erreur:
        journal["statut"] = "quota"
        journal["quota"] = {
            "bloque_jusqua": None,
            "derniere_erreur": str(erreur)[:500],
        }
        journaliser(
            journal,
            "quota",
            "Quota journalier épuisé, reprise au prochain run.",
        )
        exporter_articles_analyses(journal, fuseau_str=FUSEAU)
        sauvegarder_journal(journal, chemin)
        print(
            "\n⚠ Quota journalier épuisé. Le run s'arrête ; "
            "la reprise se fera au prochain cron."
        )
        sys.exit(0)
    except Exception as erreur:
        journal["statut"] = "erreur"
        journaliser(journal, "erreur", str(erreur)[:500])
        try:
            exporter_articles_analyses(journal, fuseau_str=FUSEAU)
        except Exception:
            pass
        sauvegarder_journal(journal, chemin)
        raise

    # --- Export ---
    print("\n=== ÉTAPE : EXPORT ===")
    analysees = sum(
        1 for article in journal["articles"] if article.get("analyse") is not None
    )
    en_echec = sum(
        1
        for article in journal["articles"]
        if article.get("analyse") is None and article.get("statut") == "echec"
    )
    ignores = sum(
        1
        for article in journal["articles"]
        if article.get("analyse") is None and str(article.get("statut", "")).startswith("skip_")
    )
    restants = sum(
        1
        for article in journal["articles"]
        if article.get("analyse") is None
        and article.get("statut") not in {"echec"}
        and not str(article.get("statut", "")).startswith("skip_")
        and article.get("pretri_decision") != "hors_scope"
    )
    journal["statut"] = "termine" if restants == 0 else "en_cours"
    if restants == 0:
        scopes_traites = set(journal.get("scopes_traites") or [])
        scopes_traites.add(PIPELINE_SCOPE)
        journal["scopes_traites"] = sorted(scopes_traites)
    journaliser(
        journal,
        "export",
        f"{analysees} analyse(s), {restants} restante(s), {ignores} ignorée(s), {en_echec} en échec",
    )
    sauvegarder_journal(journal, chemin)

    fichier_final = exporter_articles_analyses(journal, fuseau_str=FUSEAU)
    print(f"Fichier généré avec succès : {fichier_final}")

    if restants:
        print(
            f"  {restants} article(s) restant(s) sélectionnés : "
            "ils seront traités au prochain run."
        )
    if ignores:
        print(
            f"  {ignores} article(s) ignoré(s) par pré-tri (thèmes/budget/doublons/règles)."
        )
    if en_echec:
        print(
            f"  {en_echec} article(s) en échec définitif : "
            "aucune analyse ne sera générée pour eux."
        )
    if not restants and not en_echec:
        print("  Traitement terminé (analyses faites ou articles ignorés par pré-tri).")
