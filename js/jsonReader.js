async function lireJson() {
  const prefix = (typeof URL_PREFIX !== "undefined" && URL_PREFIX) ? URL_PREFIX : "../";
  const analyseUrl = prefix + "data/article_jour_analyse.json";
  const jourUrl = prefix + "data/articles_jour.json";

  const [analyseData, jourData] = await Promise.all([
    lireSource(analyseUrl),
    lireSource(jourUrl)
  ]);

  const analyse = normaliserDonnees(analyseData, analyseUrl);
  const jour = normaliserDonnees(jourData, jourUrl);

  // Priorité aux articles du jour (frais), même sans analyse.
  if (jour.articles.length > 0) {
    const analysesParId = new Map();
    const analysesParLien = new Map();
    for (const a of (analyse.articles || [])) {
      if (a?.article_id) analysesParId.set(a.article_id, a.analyse ?? null);
      if (a?.lien) analysesParLien.set(a.lien, a.analyse ?? null);
    }

    const articles = jour.articles.map(article => {
      const analyseTrouvee =
        (article.article_id && analysesParId.has(article.article_id)) ? analysesParId.get(article.article_id) :
        (article.lien && analysesParLien.has(article.lien)) ? analysesParLien.get(article.lien) :
        (article.analyse ?? null);

      return { ...article, analyse: analyseTrouvee };
    });

    return {
      ...analyse,
      mis_a_jour_le: analyse.mis_a_jour_le || jour.mis_a_jour_le || null,
      source: 'merge_jour+analyse',
      articles
    };
  }

  if (analyse.articles.length > 0) return analyse;
  if (jour.articles.length > 0) return jour;

  console.error('Impossible de lire les données articles.');
  return { mis_a_jour_le: null, articles: [] };
}

async function lireSource(url) {
  try {
    const reponse = await fetch(url, { cache: 'no-store' });
    if (!reponse.ok) throw new Error(`Erreur HTTP : ${reponse.status}`);
    return await reponse.json();
  } catch (erreur) {
    console.warn(`Lecture impossible (${url}) :`, erreur);
    return null;
  }
}

function normaliserDonnees(donnees, sourceUrl) {
  if (!donnees) return { mis_a_jour_le: null, articles: [], source: sourceUrl };
  if (Array.isArray(donnees)) {
    return { mis_a_jour_le: null, articles: donnees, source: sourceUrl };
  }

  if (donnees && Array.isArray(donnees.articles)) {
    return {
      ...donnees,
      mis_a_jour_le: donnees.mis_a_jour_le || donnees.maj_le || donnees.cree_le || null,
      articles: donnees.articles,
      source: sourceUrl
    };
  }

  return { mis_a_jour_le: null, articles: [], source: sourceUrl };
}
