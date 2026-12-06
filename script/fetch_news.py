import json
import os
import re
import time
import unicodedata
from dataclasses import asdict, dataclass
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
        "https://connect.biorxiv.org/biorxiv_xml.php?subject=all",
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


def appeler_avec_reessai(
    fonction: Callable[..., T],
    *args,
    tentatives_max: int = 5,
    delai_initial: float = 5.0,
    facteur: float = 2.0,
    **kwargs,
) -> T:
    """Appelle `fonction` et réessaie avec un backoff exponentiel en cas d'échec."""
    delai = delai_initial
    for tentative in range(1, tentatives_max + 1):
        try:
            return fonction(*args, **kwargs)
        except Exception as erreur:
            if tentative == tentatives_max:
                raise
            print(
                f"Échec de l'appel LLM (tentative {tentative}/{tentatives_max}) : "
                f"{erreur}. Nouvelle tentative dans {delai:.0f}s..."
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


def trouver_proches_par_embedding(
    textes: list[str],
    seuil: float = 0.85,
    model: str = "gemini-embedding-001",
) -> list[tuple[int, int, float]]:
    if len(textes) < 2:
        return []

    print(f"→ Calcul des embeddings pour {len(textes)} article(s)...")

    embeddings_model = GoogleGenerativeAIEmbeddings(
        model=model,
        api_key=api_key,
        output_dimensionality=768,  # 768, 1536 ou 3072 : plus léger à stocker/comparer
    )
    vecteurs = appeler_avec_reessai(embeddings_model.embed_documents, textes)
    print(f"  {len(vecteurs)} embedding(s) généré(s).")

    resultats: list[tuple[int, int, float]] = []
    for i in range(len(vecteurs)):
        for j in range(i + 1, len(vecteurs)):
            score = similarite_cosinus(vecteurs[i], vecteurs[j])
            if score >= seuil:
                resultats.append((i, j, round(score, 3)))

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

                articles_du_jour.append(
                    Article(
                        categorie=categorie,
                        source=source_nom,
                        titre=nettoyer_texte(entry.get("title", "Sans titre")),
                        lien=lien,
                        date_locale=date_locale,
                        resume=nettoyer_texte(entry.get("summary") or entry.get("description") or ""),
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
    indices_lot: set[int],
    paires: list[tuple[int, int, float]] | None,
) -> str:
    if not paires:
        return "Aucune paire similaire fournie."

    lignes: list[str] = []
    for idx1, idx2, score in paires:
        if idx1 in indices_lot or idx2 in indices_lot:
            id1 = f"A{idx1 + 1}"
            id2 = f"A{idx2 + 1}"
            lignes.append(f"- {id1} et {id2} sont proches (similarité : {score:.3f})")

    return "\n".join(lignes) if lignes else "Aucune paire similaire dans ce lot."


def traiter_par_lots(
    articles: list[Article],
    llm: ChatGoogleGenerativeAI | None,
    paires: list[tuple[int, int, float]] | None = None,
    taille_lot: int = 12,
    pause_secondes: float = 1.5,
    dry_run: bool = False,
) -> list[ArticleAnalyse]:
    structured_llm = (
        None
        if dry_run or llm is None
        else llm.with_structured_output(LotArticlesAnalyse, method="json_schema")
    )
    resultats: list[ArticleAnalyse] = []
    nombre_lots = (len(articles) + taille_lot - 1) // taille_lot if articles else 0

    for debut in range(0, len(articles), taille_lot):
        fin = min(debut + taille_lot, len(articles))
        lot = articles[debut:fin]
        indices_lot = set(range(debut, fin))
        numero_lot = debut // taille_lot + 1

        print(
            f"\n→ Analyse LLM du lot {numero_lot}/{nombre_lots} "
            f"({len(lot)} article(s))..."
        )

        texte_lot = "\n".join(
            f"- ID=A{idx + 1} | [{art.categorie}] ({art.source}) {art.titre} "
            f"| Lien: {art.lien} | Résumé: {art.resume[:280]}"
            for idx, art in enumerate(lot, start=debut)
        )

        contexte_paires = _formater_contexte_paires(indices_lot, paires)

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

        if fin < len(articles) and pause_secondes > 0:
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


def exporter_articles_analyses(
    articles: list[Article],
    analyses: list[ArticleAnalyse],
    chemin_sortie: Path = ANALYSE_PATH,
    fuseau_str: str = "Europe/Paris",
) -> Path:
    """
    Associe chaque article d'origine à son analyse LLM (`ArticleAnalyse`)
    via son identifiant A1, A2... et sauvegarde le tout dans `article_jour_analyse.json`.
    """
    analyses_par_id: dict[str, ArticleAnalyse] = {
        item.article_id: item for item in analyses
    }

    articles_enrichis: list[dict] = []

    for idx, art in enumerate(articles):
        article_id = f"A{idx + 1}"
        analyse = analyses_par_id.get(article_id)

        donnees_base = {
            "article_id": article_id,
            "categorie": art.categorie,
            "source": art.source,
            "titre": art.titre,
            "lien": art.lien,
            "date_locale": _serialiser_valeur(art.date_locale),
            "resume": art.resume,
        }

        if analyse is not None:
            donnees_base["analyse"] = {
                "titre_reformule": analyse.titre,
                "resume_court": analyse.resume_court,
                "ids_articles_proches": analyse.ids_articles_proches,
                "est_doublon_probable": analyse.est_doublon_probable,
                "scores": analyse.scores.model_dump(),
            }
        else:
            donnees_base["analyse"] = None

        articles_enrichis.append(donnees_base)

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
    chemin_sortie.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return chemin_sortie


# ---------------------------------------------------------------------------
# Point d'entrée
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    print("=== DÉMARRAGE ===")
    articles: list[Article] = []

    if RSS:
        print("\n=== ÉTAPE : RÉCUPÉRATION RSS ===")
        articles = recuperer_articles_du_jour(fuseau_str="Europe/Paris")
        print(f"=== {len(articles)} ARTICLE(S) RÉCUPÉRÉ(S) ===")

        DATA_PATH.parent.mkdir(parents=True, exist_ok=True)
        DATA_PATH.write_text(
            json.dumps(
                [{k: _serialiser_valeur(v) for k, v in asdict(a).items()} for a in articles],
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

    if IA:
        print("\n=== ÉTAPE : ANALYSE IA ===")
        if not articles and DATA_PATH.exists():
            raw = json.loads(DATA_PATH.read_text(encoding="utf-8"))
            articles = [
                Article(
                    categorie=item["categorie"],
                    source=item["source"],
                    titre=item["titre"],
                    lien=item["lien"],
                    date_locale=_parser_date_locale(item.get("date_locale")),
                    resume=item.get("resume", ""),
                )
                for item in raw
            ]
            print(f"  {len(articles)} article(s) chargé(s) depuis {DATA_PATH}.")

        if len(articles) >= 1:
            paires: list[tuple[int, int, float]] = []
            if len(articles) >= 2:
                print("\n=== ÉTAPE : RECHERCHE DES DOUBLONS (EMBEDDINGS) ===")
                textes = [construire_texte_embedding(a) for a in articles]
                paires = trouver_proches_par_embedding(textes, seuil=0.85)
            else:
                print("  Un seul article : recherche de doublons ignorée.")

            print("\n=== ÉTAPE : ANALYSE LLM ===")
            llm = ChatGoogleGenerativeAI(
                model="gemini-3.5-flash-lite",
                api_key=api_key,
                temperature=0.2,
            )

            analyses = traiter_par_lots(
                articles=articles,
                llm=llm,
                paires=paires,
                taille_lot=20,
                pause_secondes=1.5,
            )

            print("\n=== ÉTAPE : EXPORT ===")
            fichier_final = exporter_articles_analyses(articles, analyses)
            print(f"Fichier généré avec succès : {fichier_final}")
        else:
            print("Aucun article à analyser.")
