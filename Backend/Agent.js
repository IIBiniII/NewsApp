const { ChatOpenAI } = require("@langchain/openai");
const { ChatOllama } = require("@langchain/ollama");
const { HumanMessage, SystemMessage, AIMessage } = require("@langchain/core/messages");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");

class TypeConnexion {
    static TYPE_OLLAMA = "OLLAMA";
    static TYPE_OPENAI = "OPENAI";
}

class Agent {
    constructor(logsFolder = null, typeConnexion = TypeConnexion.TYPE_OPENAI) {
        typeConnexion = TypeConnexion.TYPE_OPENAI;
        this.llm = this.getLLM(typeConnexion);
        this.logFile = null;

        if (logsFolder !== null) {
            fs.mkdirSync(logsFolder, { recursive: true });
            this.logFile = path.join(logsFolder, `${this.constructor.name}.log`);
            fs.appendFileSync(this.logFile, "-----------------\n", "utf-8");
        }
    }

    writelog(logs) {
        if (this.logFile === null) {
            return;
        }

        const now = new Date();
        const dateActuelle = now.toISOString().replace("T", " ").substring(0, 19);
        const logMessage = typeof logs === "object" ? JSON.stringify(logs) : String(logs);

        fs.appendFileSync(this.logFile, `[${dateActuelle}] ${logMessage}\n`, "utf-8");
    }

    getLLM(type = TypeConnexion.TYPE_OLLAMA) {
        const temperature = 0;
        const models = {
            0: "gemma4:e4b",
            1: "meta-llama-3.1-8b-instruct"
        };

        let llm = null;

        if (type === TypeConnexion.TYPE_OPENAI) {
            const model = models[1];
            const baseURL = "http://localhost:1234/v1";

            llm = new ChatOpenAI({
                model: model,
                temperature: temperature,
                apiKey: "not-needed",
                configuration: {
                    baseURL: baseURL,
                },
            });
        } else if (type === TypeConnexion.TYPE_OLLAMA) {
            const model = models[0];

            llm = new ChatOllama({
                model: model,
                temperature: temperature,
                numCtx: 50000,
            });
        } else {
            console.log("Nom du serveur non reconnu");
        }

        return llm;
    }

    /**
     * @param {string} prompt - Le message utilisateur
     * @param {Array} history - Historique de conversation
     * @param {string|null} systemPrompt - Consigne système
     * @param {object|null} schema - Schéma Zod (équivalent BaseModel Pydantic)
     */
    async chat(prompt, history = [], systemPrompt = null, schema = null) {
        if (!this.llm) {
            throw new Error("Le modèle LLM n'est pas initialisé.");
        }

        const messages = [];
        
        if (systemPrompt) {
            messages.push(new SystemMessage(systemPrompt));
        }

        for (const msg of history) {
            if (msg.role === "user") messages.push(new HumanMessage(msg.content));
            if (msg.role === "assistant") messages.push(new AIMessage(msg.content));
        }

        messages.push(new HumanMessage(prompt));

        await this.writelog(`USER: ${prompt}`);

        try {
            // Si un schéma Zod est fourni, on force la sortie structurée
            const runnable = schema ? this.llm.withStructuredOutput(schema) : this.llm;
            const response = await runnable.invoke(messages);

            // Si structuré, 'response' est déjà un objet JS ; sinon on prend 'response.content'
            const resultat = schema ? response : response.content;

            await this.writelog(resultat);
            return resultat;

        } catch (error) {
            await this.writelog(`ERROR: ${error.message}`);
            throw error;
        }
    }
}


module.exports = { Agent, TypeConnexion };