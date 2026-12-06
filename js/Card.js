class Card extends HTMLElement {

    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
    } 
    set data(article) {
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

            h2 {
                color: #333;
            }

        </style>
        <article class="card">
            <h2>${article.titre}</h2>
            <p>${article.resume}</p>
        </article>
        `;
    }
}

customElements.define('news-card', Card);
