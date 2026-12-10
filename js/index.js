let lastCategorie = null;
let allArticles = [];
let currentPage = 1;
let pageSize = 24;

const FILTER_DEFAULTS = {
    sortBy: "recent",
    hideNoAnalysis: false,
    hideBioinfo: true,
    hideArxivUpdates: true
};

function scoreArticle(article) {
    const s = article?.analyse?.scores;
    if (!s) return null;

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

function getArticleDate(article) {
    const raw = article?.date_locale || article?.date || article?.published || null;
    if (!raw) return 0;
    const t = new Date(raw).getTime();
    return Number.isFinite(t) ? t : 0;
}

function getArxivAnnounceType(article) {
    const text = `${article?.resume || ""} ${article?.titre || ""}`;
    const match = text.match(/Announce Type:\s*([a-z-]+)/i);
    return match ? match[1].toLowerCase() : null;
}

function isBiorxivThesis(article) {
    if (!["Thèse sortie", "Thèses reconnues", "Recherche informatique"].includes(article?.categorie)) return false;
    const hay = `${article?.source || ""} ${article?.lien || ""}`.toLowerCase();
    return hay.includes("biorxiv");
}

function isArxivUpdate(article) {
    const cat = article?.categorie;
    if (!["Thèse sortie", "Thèses reconnues", "Recherche informatique"].includes(cat)) return false;
    const source = (article?.source || "").toLowerCase();
    if (!source.includes("arxiv")) return false;
    const type = getArxivAnnounceType(article);
    return type === "replace" || type === "replace-cross";
}

function readFilters() {
    const saved = {};
    try {
        for (const key of Object.keys(FILTER_DEFAULTS)) {
            const raw = localStorage.getItem("news_filter_" + key);
            if (raw === null) continue;
            saved[key] = typeof FILTER_DEFAULTS[key] === "boolean" ? raw === "1" : raw;
        }
    } catch (_) {
        // ignore
    }

    return {
        sortBy: document.getElementById("sortBy")?.value || saved.sortBy || FILTER_DEFAULTS.sortBy,
        search: (document.getElementById("searchInput")?.value || "").trim().toLowerCase(),
        hideNoAnalysis: document.getElementById("hideNoAnalysis")?.checked ?? saved.hideNoAnalysis ?? FILTER_DEFAULTS.hideNoAnalysis,
        hideBioinfo: document.getElementById("hideBioinfo")?.checked ?? saved.hideBioinfo ?? FILTER_DEFAULTS.hideBioinfo,
        hideArxivUpdates: document.getElementById("hideArxivUpdates")?.checked ?? saved.hideArxivUpdates ?? FILTER_DEFAULTS.hideArxivUpdates
    };
}

function saveFilters(filters) {
    try {
        localStorage.setItem("news_filter_sortBy", filters.sortBy);
        localStorage.setItem("news_filter_hideNoAnalysis", filters.hideNoAnalysis ? "1" : "0");
        localStorage.setItem("news_filter_hideBioinfo", filters.hideBioinfo ? "1" : "0");
        localStorage.setItem("news_filter_hideArxivUpdates", filters.hideArxivUpdates ? "1" : "0");
    } catch (_) {
        // ignore
    }
}

function getPageSize() {
    const raw = document.getElementById("pageSize")?.value || String(pageSize || 24);
    const n = Number(raw);
    return [12, 24, 48].includes(n) ? n : 24;
}

function sortArticles(articles, sortBy) {
    const sorted = [...articles];
    const byRecent = (a, b) => getArticleDate(b) - getArticleDate(a);

    const byScore = (field) => (a, b) => {
        const sa = field === "global" ? a.scoreGlobal : (a?.analyse?.scores?.[field] ?? null);
        const sb = field === "global" ? b.scoreGlobal : (b?.analyse?.scores?.[field] ?? null);
        const aHas = Number.isFinite(sa);
        const bHas = Number.isFinite(sb);
        if (aHas && bHas && sb !== sa) return sb - sa;
        if (aHas !== bHas) return aHas ? -1 : 1;
        return byRecent(a, b);
    };

    if (sortBy === "impact") sorted.sort(byScore("impact_temporel_actuel"));
    else if (sortBy === "importance") sorted.sort(byScore("importance_info"));
    else if (sortBy === "fiabilite") sorted.sort(byScore("fiabilite_et_factuel"));
    else if (sortBy === "profondeur") sorted.sort(byScore("profondeur_technique_ou_scientifique"));
    else if (sortBy === "score") sorted.sort(byScore("global"));
    else sorted.sort(byRecent);

    return sorted;
}

function getVisibleArticles(category, filters) {
    return sortArticles(
        allArticles
            .filter(article => article.categorie === category)
            .filter(article => !filters.hideBioinfo || !isBiorxivThesis(article))
            .filter(article => !filters.hideArxivUpdates || !isArxivUpdate(article))
            .filter(article => !filters.hideNoAnalysis || article.scoreGlobal !== null)
            .filter(article => {
                if (!filters.search) return true;
                const hay = `${article.titre || ""} ${article.resume || ""} ${article.source || ""}`.toLowerCase();
                return hay.includes(filters.search);
            })
            .map(article => ({ ...article, announceType: getArxivAnnounceType(article) })),
        filters.sortBy
    );
}

function renderArticles() {
    const cardsDiv = document.getElementById("cards");
    const status = document.getElementById("resultsStatus");
    const pagination = document.getElementById("pagination");
    const pageInfo = document.getElementById("pageInfo");
    const prevBtn = document.getElementById("prevPage");
    const nextBtn = document.getElementById("nextPage");
    if (!cardsDiv) return;
    cardsDiv.innerHTML = "";

    if (!lastCategorie) {
        if (status) status.textContent = "Sélectionne une catégorie pour afficher les articles du jour.";
        if (pagination) pagination.style.display = "none";
        return;
    }

    const filters = readFilters();
    saveFilters(filters);
    const visible = getVisibleArticles(lastCategorie, filters);

    pageSize = getPageSize();
    const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;

    const start = (currentPage - 1) * pageSize;
    const pageItems = visible.slice(start, start + pageSize);

    if (status) {
        const total = allArticles.filter(a => a.categorie === lastCategorie).length;
        const from = visible.length === 0 ? 0 : start + 1;
        const to = start + pageItems.length;
        status.textContent = `${from}-${to} sur ${visible.length} article(s) affiché(s) (${total} dans "${lastCategorie}") — page ${currentPage}/${totalPages}.`;
    }

    pageItems.forEach(element => createCard(element, cardsDiv));

    if (pagination) pagination.style.display = visible.length > 0 ? "flex" : "none";
    if (pageInfo) pageInfo.textContent = `Page ${currentPage} / ${totalPages}`;
    if (prevBtn) prevBtn.disabled = currentPage <= 1;
    if (nextBtn) nextBtn.disabled = currentPage >= totalPages;
}

function setupFilters() {
    const controls = ["sortBy", "searchInput", "hideNoAnalysis", "hideBioinfo", "hideArxivUpdates"];
    for (const id of controls) {
        const el = document.getElementById(id);
        if (!el) continue;
        const eventName = el.tagName === "INPUT" && el.type === "text" ? "input" : "change";
        el.addEventListener(eventName, () => {
            currentPage = 1;
            renderArticles();
        });
    }

    const pageSizeEl = document.getElementById("pageSize");
    if (pageSizeEl) {
        const savedPageSize = Number(localStorage.getItem("news_filter_pageSize") || "24");
        if ([12, 24, 48].includes(savedPageSize)) {
            pageSizeEl.value = String(savedPageSize);
            pageSize = savedPageSize;
        }
        pageSizeEl.addEventListener("change", () => {
            pageSize = getPageSize();
            try { localStorage.setItem("news_filter_pageSize", String(pageSize)); } catch (_) {}
            currentPage = 1;
            renderArticles();
        });
    }

    const prevBtn = document.getElementById("prevPage");
    const nextBtn = document.getElementById("nextPage");
    if (prevBtn) prevBtn.addEventListener("click", () => {
        if (currentPage > 1) {
            currentPage -= 1;
            renderArticles();
        }
    });
    if (nextBtn) nextBtn.addEventListener("click", () => {
        currentPage += 1;
        renderArticles();
    });

    // Restore saved values
    try {
        const sort = localStorage.getItem("news_filter_sortBy");
        if (sort && document.getElementById("sortBy")) document.getElementById("sortBy").value = sort;
        for (const key of ["hideNoAnalysis", "hideBioinfo", "hideArxivUpdates"]) {
            const raw = localStorage.getItem("news_filter_" + key);
            const el = document.getElementById(key);
            if (raw !== null && el) el.checked = raw === "1";
        }
    } catch (_) {
        // ignore
    }
}

document.addEventListener("DOMContentLoaded", async () => {
    const news = await lireJson();
    allArticles = (news?.articles || [])
        .filter(article => !isBiorxivThesis(article)) // priorité: pas de bio-info
        .map(article => ({ ...article, scoreGlobal: scoreArticle(article) }));

    const categorieUniques = [...new Set(allArticles.map(u => u.categorie))];
    const catDivs = document.getElementById("categories");
    const dateSpan = document.getElementById("date");

    if (news?.mis_a_jour_le) {
        const dateMaj = new Date(news.mis_a_jour_le);
        dateSpan.textContent = dateMaj.toLocaleString('fr-FR', {
            dateStyle: 'long',
            timeStyle: 'short'
        });
    } else {
        dateSpan.textContent = "Date inconnue";
    }

    setupFilters();

    for (const cat of categorieUniques) {
        const categorie = document.createElement('news-button');
        categorie.data = { text: cat };

        categorie.addEventListener("click", () => {
            if (cat === lastCategorie) {
                lastCategorie = null;
                currentPage = 1;
                renderArticles();
                return;
            }

            lastCategorie = cat;
            currentPage = 1;
            renderArticles();
        });

        catDivs.appendChild(categorie);
    }

    renderArticles();
});

function createCard(articleResume, container = document.getElementById("cards")) {
    const carte = document.createElement('news-card');
    carte.data = articleResume;
    container.appendChild(carte);
}
