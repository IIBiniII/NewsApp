async function lireJson() {
  try {
    const reponse = await fetch('/NewsApp/data/article_jour_analyse.json');
    if (!reponse.ok) {
      throw new Error(`Erreur HTTP : ${reponse.status}`);
    }
    const donnees = await reponse.json();
    return donnees;
  } catch (erreur) {
    console.error('Impossible de lire le JSON :', erreur);
    return [];

  }
}
