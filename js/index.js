let lastCategorie = null;

function scoreArticle(article) {
    const s = article?.analyse?.scores;
    if (!s) return 0;

    const positif =
        (s.impact_temporel_actuel ?? 0) * 0.35 +
        (s.importance_info ?? 0) * 0.25 +
        (s.fiabilite_et_factuel ?? 0) * 0.20 +
        (s.profondeur_technique_ou_scientifique ?? 0) * 0.20;

    const malus =
        (s.incitation_au_clic ?? 0) * 0.10 +
        (article?.analyse?.est_doublon_probable ? 1 : 0);

    const brut = positif - malus;
    return Math.max(0, Math.min(100, Math.round((brut / 10) * 100)));
}

document.addEventListener("DOMContentLoaded", async () => {
    const news = await lireJson();
    const categorieUniques = [...new Set(news?.articles.map(u => u.categorie))];
    const catDivs = document.getElementById("categories");
    const cardsDiv = document.getElementById("cards");
    const dateSpan = document.getElementById("date");

    if (news?.mis_a_jour_le) {
    const dateMaj = new Date(news.mis_a_jour_le);
    dateSpan.textContent = dateMaj.toLocaleString('fr-FR', {
        dateStyle: 'long',
        timeStyle: 'short'
    });
}
    for (const cat of categorieUniques) {
        const categorie = document.createElement('news-button');
        categorie.data = { text: cat };

        categorie.addEventListener("click", () => {
            if (cat === lastCategorie) {
                cardsDiv.innerHTML = ""
                lastCategorie=null;
                return;
            }

            cardsDiv.innerHTML = "";

            news.articles
                .filter(val => val.categorie === cat)
                .map(element => ({ ...element, scoreGlobal: scoreArticle(element) }))
                .sort((a, b) => b.scoreGlobal - a.scoreGlobal)
                .forEach(element => createCard(element, cardsDiv));

            lastCategorie = cat;
        });

        catDivs.appendChild(categorie);
    }
});

function createCard(articleResume, container = document.getElementById("cards")) {
    const carte = document.createElement('news-card');
    carte.data = articleResume;
    container.appendChild(carte);
}
