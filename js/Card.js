class Card extends HTMLElement {

    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
    } 
    set data(article) {
        this.shadowRoot.innerHTML = `
        <style>
            /* :host cible la balise <app-card> depuis l'intérieur */
            :host {
            display: block;
            border: 1px solid #e60000ff;
            border-radius: 8px;
            padding: 16px;
            background: white;
            min-width:300px;
            width:300px;
            min-height:500px;
            height:fit-content;

            margin-top:25px;
            margin-left:25px;
            }

            h2 {
            color: #333;
            }

        </style
        <article class="card">
            <h2>${article.titre}</h2>
            <p>${article.resume}</p>
        </article>
        `;
    }
}

customElements.define('news-card', Card);
