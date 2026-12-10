class Card extends HTMLElement {

    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
        this._article = null;
        this._showOriginal = false;
        this._translated = null;
        this._translationState = "idle";
        this._expanded = false;
        this._cardExpanded = false;
    }

    _isThesis(article) {
        return ["Thèse sortie", "Thèses reconnues", "Recherche informatique"].includes(article?.categorie);
    }

    _escapeHtml(value) {
        return String(value ?? "")
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;")
            .replaceAll("'", "&#39;");
    }

    _decodeText(value) {
        if (value === null || value === undefined) return "";
        let text = String(value);
        // Décodage des entités HTML mal affichées (ex: &#8230;, &#8217;, &amp;#8230;)
        for (let i = 0; i < 2; i++) {
            if (!/[&][#a-zA-Z0-9]+;/.test(text)) break;
            const ta = document.createElement("textarea");
            ta.innerHTML = text;
            const decoded = ta.value;
            if (decoded === text) break;
            text = decoded;
        }
        return text
            .replace(/\r\n?/g, "\n")
            .replace(/[\u00A0\u202F]/g, " ")
            .replace(/[ \t]+/g, " ")
            .replace(/\n{3,}/g, "\n\n")
            .replace(/\s*[…]\s*/g, "…")
            .replace(/\[\s*…\s*\]/g, "…")
            .replace(/\s*\.\.\.\s*/g, "…")
            .trim();
    }

    _formatDisplayText(value) {
        return this._escapeHtml(this._decodeText(value));
    }

    _buildAnalysisPrompt(article) {
        return `Tu es mon assistant de veille scientifique. Analyse la thèse ci-dessous pour moi.

Entrée :
- article_id: ${article?.article_id || "Non précisé"}
- titre: ${article?.titre || "Non précisé"}
- source: ${article?.source || "Non précisé"}
- lien: ${article?.lien || "Non précisé"}
- categorie: ${article?.categorie || "Non précisé"}
- texte_source (abstract/résumé): ${article?.resume || "Non précisé"}

Objectif :
Produire une fiche JSON strictement exploitable par une application. Je veux comprendre immédiatement :
1) ce que la thèse apporte de nouveau,
2) les cas d'application possibles,
3) les limites,
4) les résultats obtenus.

Contraintes :
- Public : moi (veille perso), niveau technique OK.
- Langue : français, MAIS conserver les termes techniques importants en anglais entre parenthèses à la première mention (ex. : remodelage de la matrice extracellulaire (extracellular matrix, ECM)).
- Fidélité : ne rien inventer. Si une information n'est pas dans le texte source, écrire "Non précisé dans le texte fourni".
- Distinguer faits observés / résultats rapportés / hypothèses des auteurs.
- Réponse : JSON valide uniquement, sans texte autour.

Retourne exactement ce schéma JSON :
{
  "meta": {
    "article_id": "",
    "titre_original": "",
    "source": "",
    "lien": "",
    "langue_sortie": "fr-bilingue-technique"
  },
  "a_retenir_en_1_phrase": "",
  "apport_nouveau": {
    "resume": "",
    "points": [""],
    "comparaison_existant": [
      {
        "existant": "",
        "limite_existant": "",
        "apport_these": ""
      }
    ]
  },
  "resultats_obtenus": [
    {
      "resultat": "",
      "type": "quantitatif|qualitatif|mixte|non_precise",
      "details": ""
    }
  ],
  "cas_application_possibles": [
    {
      "application": "",
      "contexte": "",
      "maturite": "recherche|preuve_de_concept|preclinique|clinique|industriel|non_precise"
    }
  ],
  "limites_et_points_de_vigilance": [""],
  "methode_et_donnees": {
    "approche": "",
    "donnees_ou_modele": "",
    "echelle": ""
  },
  "termes_techniques": [
    {
      "terme_fr": "",
      "terme_en": "",
      "explication_courte": ""
    }
  ],
  "confiance": {
    "niveau": "eleve|moyen|faible",
    "justification": ""
  }
}`;
    }

    async _ensureTranslation(article) {
        if (!this._isThesis(article) || this._translated || this._translationState === "loading") return;
        if (!window.ThesisTranslator?.translateText) {
            this._translationState = "error";
            this._render();
            return;
        }

        this._translationState = "loading";
        this._render();
        try {
            const [translatedTitle, translatedResume] = await Promise.all([
                window.ThesisTranslator.translateText(article.titre || "", "en", "fr"),
                window.ThesisTranslator.translateText(article.resume || "", "en", "fr")
            ]);
            // Ignore le résultat si la carte a été réutilisée pour un autre article
            if (this._article !== article) return;
            this._translated = { titre: translatedTitle, resume: translatedResume };
            this._translationState = "done";
        } catch (e) {
            if (this._article !== article) return;
            this._translationState = "error";
        }
        this._render();
    }

    async _copyPrompt() {
        const prompt = this._buildAnalysisPrompt(this._article);
        const status = this.shadowRoot.querySelector('[data-role="copy-status"]');
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(prompt);
            } else {
                const ta = document.createElement("textarea");
                ta.value = prompt;
                ta.style.position = "fixed";
                ta.style.opacity = "0";
                document.body.appendChild(ta);
                ta.select();
                document.execCommand("copy");
                ta.remove();
            }
            if (status) status.textContent = "Prompt copié.";
        } catch (_) {
            if (status) status.textContent = "Copie impossible.";
        }
        if (status) {
            clearTimeout(this._statusTimer);
            this._statusTimer = setTimeout(() => { status.textContent = ""; }, 2000);
        }
    }

    _render() {
        const article = this._article;
        if (!article) return;

        const score = Number.isFinite(article?.scoreGlobal) ? article.scoreGlobal : null;
        const level = score === null ? "normal" : (score >= 70 ? "top" : (score >= 40 ? "mid" : "low"));
        const label = score === null ? "" : (score >= 70 ? "À la une" : (score >= 40 ? "À suivre" : "Secondaire"));
        this.dataset.level = level;
        this.dataset.cardExpanded = this._cardExpanded ? "1" : "0";

        const isThesis = this._isThesis(article);
        const showOriginal = !isThesis ? true : this._showOriginal;
        const displayTitle = (isThesis && !showOriginal && this._translated?.titre) ? this._translated.titre : article.titre;
        const displayResume = (isThesis && !showOriginal && this._translated?.resume) ? this._translated.resume : article.resume;
        const cleanTitle = this._decodeText(displayTitle || "");
        const cleanResume = this._decodeText(displayResume || "");
        const isLongTitle = cleanTitle.length > 85;
        const isLongResume = cleanResume.length > 260 || (cleanResume.match(/\n/g) || []).length >= 4;
        const showExpandCardBtn = isLongTitle || isLongResume || isThesis;
        const resumeClass = (isLongResume && !this._expanded && !this._cardExpanded) ? "resume clamped" : "resume expanded";
        const showResumeToggle = isLongResume && !this._cardExpanded;

        const translationStatus = !isThesis ? "" :
            (this._translationState === "loading" ? "Traduction en cours..." :
            (this._translationState === "error" ? "Traduction indisponible (original affiché si besoin)." :
            (!this._showOriginal && this._translated ? "Traduction FR affichée (termes techniques à préciser via analyse IA)." : "Texte original affiché.")));

        const showCopyPrompt = isThesis && (window.APP_FEATURES?.copyThesisPrompt !== false);

        this.shadowRoot.innerHTML = `
        <style>
            /* :host = emplacement fixe dans la grille (évite les décalages au hover) */
            :host {
                display: block;
                width: 300px;
                max-width: 100%;
                min-width: 0;
                height: 390px;
                margin: 12px;
                box-sizing: border-box;
                position: relative;
                overflow: visible;
                z-index: 1;
            }

            .card {
                border: 1px solid #e60000ff;
                border-radius: 8px;
                padding: 16px;
                background: white;
                box-sizing: border-box;
                display: flex;
                flex-direction: column;
                height: 100%;
                min-height: 0;
                overflow: hidden;
                position: relative;
            }

            :host([data-level="top"]) .card {
                border-width: 2px;
                box-shadow: 0 4px 14px rgba(230, 0, 0, 0.15);
                background: #fffafa;
            }

            :host([data-level="low"]) .card {
                opacity: 0.96;
            }

            :host([data-card-expanded="1"]) {
                z-index: 30;
            }

            .meta {
                display: flex;
                gap: 8px;
                align-items: center;
                flex-wrap: wrap;
                margin-bottom: 8px;
                font-size: 12px;
                flex: 0 0 auto;
            }

            .meta-main {
                display: flex;
                gap: 8px;
                align-items: center;
                flex-wrap: wrap;
                flex: 1 1 auto;
            }

            .expand-card-btn {
                margin-left: auto;
                padding: 4px 8px;
                font-size: 11px;
                white-space: nowrap;
            }

            .badge {
                display: inline-block;
                padding: 2px 8px;
                border-radius: 999px;
                background: #f3f3f3;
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
                margin-bottom: 8px;
                font-size: 18px;
                line-height: 1.25;
                display: -webkit-box;
                -webkit-line-clamp: 3;
                -webkit-box-orient: vertical;
                overflow: hidden;
            }

            :host([data-card-expanded="1"]) h2 {
                display: block;
                -webkit-line-clamp: unset;
                overflow: visible;
            }

            p {
                margin-top: 0;
                white-space: pre-line;
            }

            .actions {
                display: flex;
                gap: 8px;
                flex-wrap: wrap;
                margin: 8px 0;
                flex: 0 0 auto;
            }

            button {
                border: 1px solid #d8b0b0;
                background: #fff;
                color: #8a0000;
                border-radius: 6px;
                padding: 6px 10px;
                font-size: 12px;
                cursor: pointer;
            }

            button:hover {
                background: #fff3f3;
            }

            .status {
                min-height: 1.2em;
                font-size: 12px;
                color: #666;
                margin: 4px 0 0;
                flex: 0 0 auto;
            }

            .resume-wrap {
                display: flex;
                flex-direction: column;
                gap: 8px;
                min-height: 0;
                flex: 1 1 auto;
                margin-top: 6px;
            }

            .resume {
                margin: 0;
                color: #333;
                line-height: 1.35;
                white-space: pre-line;
            }

            .resume.clamped {
                display: -webkit-box;
                -webkit-line-clamp: 6;
                -webkit-box-orient: vertical;
                overflow: hidden;
            }

            .resume.expanded {
                overflow: auto;
                min-height: 0;
                padding-right: 4px;
            }

            .voir-plus {
                align-self: flex-start;
                background: #e60000ff;
                color: #fff;
                border-color: #e60000ff;
                font-weight: 600;
            }

            .voir-plus:hover {
                background: #c90000;
            }

            .source-link {
                display: inline-block;
                margin-top: 10px;
                font-size: 12px;
                color: #8a0000;
                flex: 0 0 auto;
            }

            /* Mode "agrandi" (bouton uniquement) */
            :host([data-card-expanded="1"]) .card {
                position: absolute;
                top: 0;
                left: 0;
                width: min(420px, calc(100vw - 32px));
                min-height: 100%;
                height: auto;
                max-height: min(80vh, 760px);
                overflow: auto;
                box-shadow: 0 10px 28px rgba(0, 0, 0, 0.18);
                animation: cardOpen 180ms ease-out;
                transform-origin: top left;
            }

            :host([data-card-expanded="1"]) .resume.clamped {
                display: block;
                -webkit-line-clamp: unset;
                overflow: visible;
            }

            @keyframes cardOpen {
                from {
                    opacity: 0.92;
                    transform: translateY(6px) scale(0.985);
                }
                to {
                    opacity: 1;
                    transform: translateY(0) scale(1);
                }
            }

            @media (max-width: 640px) {
                :host {
                    width: 100%;
                    height: 360px;
                }
                :host([data-card-expanded="1"]) .card {
                    width: 100%;
                    max-height: 75vh;
                }
            }
        </style>
        <article class="card">
            <div class="meta">
                <div class="meta-main">
                    ${score !== null ? `<span class="badge label">${label}</span><span class="badge">Score ${score}/100</span>` : `<span class="badge">Non analysé</span>`}
                    ${isThesis ? `<span class="badge">Thèse/Recherche</span>` : ""}
                </div>
                ${showExpandCardBtn ? `<button type="button" class="expand-card-btn" data-action="toggle-card" aria-pressed="${this._cardExpanded ? "true" : "false"}" aria-label="${this._cardExpanded ? "Réduire la carte" : "Agrandir la carte"}">${this._cardExpanded ? "Réduire" : "Agrandir"}</button>` : ""}
            </div>
            <h2 title="${this._formatDisplayText(displayTitle || "")}">${this._formatDisplayText(displayTitle || "")}</h2>
            ${isThesis ? `
            <div class="actions">
                <button type="button" data-action="toggle-lang">${this._showOriginal ? "Voir la traduction" : "Voir l'original"}</button>
                ${showCopyPrompt ? `<button type="button" data-action="copy-prompt">Copier prompt analyse JSON</button>` : ""}
            </div>
            <p class="status">${this._escapeHtml(translationStatus)}</p>
            <p class="status" data-role="copy-status"></p>
            ` : ""}
            <div class="resume-wrap">
                <p class="${resumeClass}">${this._formatDisplayText(displayResume || "")}</p>
                ${showResumeToggle ? `<button type="button" class="voir-plus" data-action="toggle-resume">${this._expanded ? "Voir moins" : "Voir plus"}</button>` : ""}
            </div>
            ${article.lien ? `<a class="source-link" href="${this._escapeHtml(this._decodeText(article.lien))}" target="_blank" rel="noopener noreferrer">Source</a>` : ""}
        </article>
        `;

        const toggleBtn = this.shadowRoot.querySelector('[data-action="toggle-lang"]');
        if (toggleBtn) {
            toggleBtn.addEventListener("click", () => {
                this._showOriginal = !this._showOriginal;
                if (!this._showOriginal) this._ensureTranslation(this._article);
                this._render();
            });
        }

        const copyBtn = this.shadowRoot.querySelector('[data-action="copy-prompt"]');
        if (copyBtn) {
            copyBtn.addEventListener("click", () => this._copyPrompt());
        }

        const resumeBtn = this.shadowRoot.querySelector('[data-action="toggle-resume"]');
        if (resumeBtn) {
            resumeBtn.addEventListener("click", () => {
                this._expanded = !this._expanded;
                this._render();
            });
        }

        const cardBtn = this.shadowRoot.querySelector('[data-action="toggle-card"]');
        if (cardBtn) {
            cardBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                this._cardExpanded = !this._cardExpanded;
                this._render();
            });
        }

        const title = this.shadowRoot.querySelector("h2");
        if (title) {
            title.style.cursor = showExpandCardBtn ? "pointer" : "default";
            title.addEventListener("click", () => {
                if (!showExpandCardBtn) return;
                this._cardExpanded = !this._cardExpanded;
                this._render();
            });
        }
    }

    set data(article) {
        this._article = article;
        this._showOriginal = false;
        this._translated = null;
        this._translationState = "idle";
        this._expanded = false;
        this._cardExpanded = false;
        this._render();

        // Par défaut pour les thèses : afficher la traduction
        if (this._isThesis(article)) {
            this._ensureTranslation(article);
        }
    }
}

customElements.define('news-card', Card);
