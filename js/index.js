let lastCategorie = null;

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
                cardsDiv.classList.toggle("hide");
                return;
            }

            cardsDiv.classList.remove("hide");
            cardsDiv.innerHTML = "";

            news.articles
                .filter(val => val.categorie === cat)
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
