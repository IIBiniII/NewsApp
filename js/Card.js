class Card extends HTMLElement {

    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
    } 
    set data(article) {
        const score = Number.isFinite(article?.scoreGlobal) ? article.scoreGlobal : null;
        const level = score === null ? "normal" : (score >= 70 ? "top" : (score >= 40 ? "mid" : "low"));
        const label = score === null ? "" : (score >= 70 ? "À la une" : (score >= 40 ? "À suivre" : "Secondaire"));
        this.dataset.level = level;

        this.shadowRoot.innerHTML = `
        <style>
            /* :host cible la balise <news-card> depuis l'intérieur */
            :host {
                display: block;
                border: 1px solid #e60000ff;
                border-radius: 8px;
                padding: 16px;
                background: white;
                width: 300px;
                max-width: 100%;
                min-width: 0;
                min-height: 200px;
                height: fit-content;
                margin: 12px;
                box-sizing: border-box;
            }

            :host([data-level="top"]) {
                border-width: 2px;
                box-shadow: 0 4px 14px rgba(230, 0, 0, 0.15);
                background: #fffafa;
            }

            :host([data-level="low"]) {
                opacity: 0.9;
            }

            .meta {
                display: flex;
                gap: 8px;
                align-items: center;
                flex-wrap: wrap;
                margin-bottom: 8px;
                font-size: 12px;
            }

            .badge {
                display: inline-block;
                padding: 2px 8px;
                border-radius: 999px;
                background: #f4b9b9ff;
                color: #333;
                border: 1px solid #ddd;
            }

            :host([data-level="top"]) .badge.label {
                background: #e60000ff;
                color: #fff;
                border-color: #e60000ff;
                font-weight: 600;
            }

            h2 {
                color: #333;
                margin-top: 0;
            }

        </style>
        <article class="card">
            ${score !== null ? `
            <div class="meta">
                <span class="badge label">${label}</span>
                <span class="badge">Score ${score}/100</span>
            </div>` : ""}
            <h2>${article.titre}</h2>
            <p>${article.resume}</p>
        </article>
        `;
    }
}

customElements.define('news-card', Card);
