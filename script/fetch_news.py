import fcntl
import json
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


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

BASE_DIR = Path(__file__).resolve().parent.parent

api_key = os.environ.get("GEMINI_KEY")
if not api_key:
    raise ValueError("La variable GEMINI_KEY est absente ou vide dans l'environnement")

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
MODELE_ANALYSE = "gemini-3.5-flash-lite"
SEUIL_DOUBLON = 0.85
TAILLE_LOT_ANALYSE = 20
TAILLE_LOT_EMBEDDING = 100
PAUSE_ENTRE_LOTS = 4.0

RSS = os.getenv("RUN_RSS", "true").strip().lower() in {"1", "true", "yes", "on"}
IA = os.getenv("RUN_IA", "true").strip().lower() in {"1", "true", "yes", "on"}

FLUX_PAR_CATEGORIE: dict[str, list[str]] = {
    "Avancé informatique": [
        "https://next.ink/feed",
        "https://korben.info/feed",
        "https://www.briefia.fr/rss.xml",
        "https://www.briefia.fr/rss/secteur/tech.xml",
        "https://www.frenchweb.fr/feed",
    ],
    "Thèse sortie": [
        "https://rss.arxiv.org/rss/cs",
        "https://rss.arxiv.org/rss/cs.ai",
        "https://rss.arxiv.org/rss/cs.LG",
    ],
    "Les grandes info du jour": [
        "https://www.lemonde.fr/rss/une.xml",
        "https://www.francetvinfo.fr/titres.rss",
        "https://www.lefigaro.fr/rss/figaro_actualites.xml",
        "https://www.france24.com/fr/rss",
        "https://www.economie.gouv.fr/rss",
    ],
}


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


def construire_texte_embedding(article: Article) -> str:
    # Combine titre et résumé pour éviter les chaînes vides et améliorer la précision
    if article.resume:
        return f"{article.titre}. {article.resume[:400]}"
    return article.titre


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
    """Calcule uniquement les embeddings manquants, lot par lot, avec sauvegarde."""
    manquants = [a for a in articles if a.article_id and a.article_id not in embeddings]
    if not manquants:
        print(f"  Embeddings déjà en cache : {len(embeddings)} vecteur(s) disponible(s).")
        return 0

    print(
        f"→ Calcul de {len(manquants)} embedding(s) manquant(s) "
        f"(taille de lot : {taille_lot})..."
    )
    embeddings_model = GoogleGenerativeAIEmbeddings(
        model=MODELE_EMBEDDING,
        api_key=api_key,
        output_dimensionality=768,
    )

    total = 0
    for debut in range(0, len(manquants), taille_lot):
        lot = manquants[debut:debut + taille_lot]
        textes = [construire_texte_embedding(a) for a in lot]
        vecteurs = appeler_avec_reessai(embeddings_model.embed_documents, textes)
        for article, vecteur in zip(lot, vecteurs):
            embeddings[article.article_id] = np.asarray(vecteur, dtype=np.float32)
        total += len(vecteurs)
        sauvegarder_embeddings(chemin, embeddings)
        print(f"  {total}/{len(manquants)} embedding(s) généré(s) et sauvegardé(s).")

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
    """Filtre les contenus hors périmètre (ex: thèses bio-informatique/bioRxiv)."""
    texte_source = f"{source} {lien}".lower()
    if categorie == "Thèse sortie" and "biorxiv" in texte_source:
        return True
    return False


def recuperer_articles_du_jour(
    fuseau_str: str = "Europe/Paris",
    fenetre_heures: float = 24.0,
) -> list[Article]:
    fuseau_local = ZoneInfo(fuseau_str)
    limite = datetime.now(fuseau_local) - timedelta(hours=fenetre_heures)
    articles_du_jour: list[Article] = []
    liens_vus: set[str] = set()

    print(
        f"→ Récupération des articles publiés dans les dernières "
        f"{fenetre_heures:.0f} h ({fuseau_str})..."
    )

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

    print(f"\n  {len(articles_du_jour)} article(s) retenu(s) après filtrage.")
    return articles_du_jour


def afficher_articles_du_jour(articles: list[Article], fuseau_str: str = "Europe/Paris") -> None:
    aujourd_hui = datetime.now(ZoneInfo(fuseau_str)).strftime("%d/%m/%Y")
    print(f"=== Articles du jour ({aujourd_hui}) : {len(articles)} trouvé(s) ===\n")

    for categorie in FLUX_PAR_CATEGORIE:
        items_cat = [a for a in articles if a.categorie == categorie]
        print(f"## {categorie} ({len(items_cat)})")
        if not items_cat:
            print("  Aucun article publié aujourd'hui pour le moment.\n")
            continue

        for art in items_cat:
            heure = art.date_locale.strftime("%H:%M") if art.date_locale else "--:--"
            print(f"  - [{heure}] ({art.source}) {art.titre}")
            if art.lien:
                print(f"    Lien : {art.lien}")
            if art.resume:
                extrait = art.resume[:220] + ("..." if len(art.resume) > 220 else "")
                print(f"    Résumé : {extrait}")
        print()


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
            "analyse": MODELE_ANALYSE,
            "version_prompt": PROMPT_VERSION,
        },
        "articles": [],
        "paires": [],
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
            continue

        entree = {
            "article_id": f"A{prochain}",
            "categorie": art.categorie,
            "source": art.source,
            "titre": art.titre,
            "lien": art.lien,
            "date_locale": _serialiser_valeur(art.date_locale),
            "resume": art.resume,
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
                "analyse": article.get("analyse"),
            }
        )

    payload = {
        "mis_a_jour_le": datetime.now(timezone.utc).isoformat(),
        "fuseau": fuseau_str,
        "nombre_articles": len(articles_enrichis),
        "nombre_analyses": sum(1 for a in articles_enrichis if a["analyse"] is not None),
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
        print("  Journée déjà terminée : rien à faire.")
        sys.exit(0)

    articles = articles_depuis_journal(journal)

    if not IA:
        print("\nAnalyse IA désactivée (RUN_IA=false).")
        sauvegarder_journal(journal, chemin)
        sys.exit(0)

    print("\n=== ÉTAPE : ANALYSE IA ===")

    try:
        # --- Embeddings incrémentaux ---
        if len(articles) >= 2:
            print("\n=== ÉTAPE : RECHERCHE DES DOUBLONS (EMBEDDINGS) ===")
            embeddings_chemin = chemin_embeddings(date_jour)
            modele_embedding_change = (
                (journal.get("modeles") or {}).get("embedding") != MODELE_EMBEDDING
            )
            if modele_embedding_change:
                print(
                    "  Modèle d'embedding modifié : embeddings et analyses invalidés."
                )
                embeddings = {}
                for article in journal["articles"]:
                    if article.get("analyse") is not None:
                        article["analyse"] = None
                    if article.get("statut") == "analyse_ok":
                        article["statut"] = "embedding_ok"
                journal.setdefault("modeles", {})["embedding"] = MODELE_EMBEDDING
            else:
                embeddings = charger_embeddings(embeddings_chemin)

            generes = completer_embeddings(articles, embeddings, embeddings_chemin)
            for article in journal["articles"]:
                if (
                    article.get("statut") == "recu"
                    and article["article_id"] in embeddings
                ):
                    article["statut"] = "embedding_ok"
            if generes:
                journaliser(
                    journal,
                    "embedding",
                    f"{generes} embedding(s) généré(s)",
                )
            paires = calculer_paires_depuis_embeddings(
                articles, embeddings, SEUIL_DOUBLON
            )
            journal["paires"] = [
                [id1, id2, score] for id1, id2, score in paires
            ]
            sauvegarder_journal(journal, chemin)
        else:
            print("  Un seul article : recherche de doublons ignorée.")

        paires_tuple = [
            (paire[0], paire[1], float(paire[2]))
            for paire in journal.get("paires", [])
        ]

        # --- Analyse LLM incrémentale ---
        indices_a_traiter = [
            index
            for index, article in enumerate(journal["articles"])
            if article.get("analyse") is None and article.get("statut") != "echec"
        ]
        deja_faits = len(journal["articles"]) - len(indices_a_traiter)
        print(
            f"  {len(indices_a_traiter)} article(s) à analyser, "
            f"{deja_faits} déjà traité(s) ou en échec."
        )

        if indices_a_traiter:
            llm = ChatGoogleGenerativeAI(
                model=MODELE_ANALYSE,
                api_key=api_key,
                temperature=0.2,
            )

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

            print("\n=== ÉTAPE : ANALYSE LLM ===")
            traiter_par_lots(
                articles=articles,
                llm=llm,
                paires=paires_tuple,
                taille_lot=TAILLE_LOT_ANALYSE,
                pause_secondes=PAUSE_ENTRE_LOTS,
                indices_a_traiter=indices_a_traiter,
                on_lot_termine=_persister_lot,
            )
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
    restants = len(journal["articles"]) - analysees - en_echec
    journal["statut"] = "termine" if restants == 0 else "en_cours"
    journaliser(
        journal,
        "export",
        f"{analysees} analyse(s), {restants} restante(s), {en_echec} en échec",
    )
    sauvegarder_journal(journal, chemin)

    fichier_final = exporter_articles_analyses(journal, fuseau_str=FUSEAU)
    print(f"Fichier généré avec succès : {fichier_final}")

    if restants:
        print(
            f"  {restants} article(s) restant(s) : "
            "ils seront traités au prochain run."
        )
    elif en_echec:
        print(
            f"  {en_echec} article(s) en échec définitif : "
            "aucune analyse ne sera générée pour eux."
        )
    else:
        print("  Tous les articles sont analysés.")
