class Button extends HTMLElement {

    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
    } 
    set data(infos) {
        /* infos : {"link":http..., "text":"Le Bouton"} */
         this.shadowRoot.innerHTML = `
        <style>
            :host {
                display: flex;
                justify-content: center;
                align-items: center;
                border: 1px solid #e60000ff;
                border-radius: 8px;
                background: white;
                min-width: 300px;
                width: 300px;
                height: 150px;
                margin-top: 25px;
                margin-left: 25px;
                transition: background-color 0.2s, color 0.2s;
            }

            :host(:hover) {
                background-color: #e60000ff;
                color: white;
            }

            a {
                display: flex;
                justify-content: center;
                align-items: center;
                width: 100%;
                height: 100%;
                padding: 16px;
                box-sizing: border-box;
                text-decoration: none;
                color: inherit;
            }
        </style>
        <a ${infos.link ? `href="${infos.link}"` : ""}">
            ${infos.text}
        </a>
        `;
    }
}

customElements.define('news-button', Button);
