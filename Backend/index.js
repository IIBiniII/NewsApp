const express = require('express');
const cors = require('cors');
const app = express();
const db = require('./BD-Manager');

const getNews = require('./parser');


const { Agent, TypeConnexion } = require('./Agent');
const { z } = require("zod");

app.use(cors());
app.use(express.json());

let insertNewsStmt; 

async function startServer() {
    try {
        await db.run('CREATE TABLE IF NOT EXISTS news (id INTEGER PRIMARY KEY, titre TEXT UNIQUE, desc TEXT, date DATE)');
        
        insertNewsStmt = db.prepare('INSERT OR IGNORE INTO news (titre, desc, date) VALUES (?, ?, ?);');

        app.listen(8002, () => {
            console.log("Backend lancé sur le port 8002 !");
        });
    } catch (err) {
        console.error("Erreur critique au démarrage :", err.message);
    }
}



app.get('/news', async (req, res) => { 
    const news = await main();
    // const feed = await getNews();

    // await saveInfos(feed);
    if (news) {
        res.json(news);
    } else {
        res.status(500).json({ error: "Impossible de récupérer les news" });
    }
});

app.get('/news/tri', async (req, res) => { 
  const news = await testChat();
  const newsBd = await main();

  const bdMap = new Map(newsBd.map(item => [item.id, item]));

  const newsFusionnees = news.map(item => ({
    ...item,
    ...bdMap.get(item.id)
  }));
  if (news) {
      res.json(newsFusionnees);
  } else {
      res.status(500).json({ error: "Impossible de récupérer les news" });
  }
});


async function main() {
    try {
        const news = await db.all('SELECT * FROM news');
        return news;
    } catch (err) {
        console.error('Erreur SQL :', err.message);
        return null; 
    }
}

// Définition d'un élément du tableau
const EvaluationItemSchema = z.object({
    id: z.number().int().describe("L'identifiant numérique de l'article"),
    sujet_cle: z.string().describe("Identifiant court en minuscules sans accents représentant l'événement précis (ex: 'panne-shadow', 'crise-memoire-ram', 'loi-marquage-ia'). Deux articles sur le même événement DOIVENT avoir exactement le même sujet_cle."),
    fait: z.string().describe("Le fait précis en 10 à 15 mots en citant obligatoirement l'acteur principal (qui fait quoi)."),
    impact: z.number().int().min(0).max(5).describe("Score d'impact de 0 (nul/insolite) à 5 (crise majeure, nouvelle loi, événement systémique)"),
    densite: z.number().int().min(0).max(5).describe("Score de densité de 0 (rumeur, réaction, vide) à 5 (faits précis, chiffres, décision actée)"),
    clickbait: z.number().int().min(0).max(5).describe("Score de clickbait de 0 (titre factuel et fidèle) à 5 (titre racoleur trompeur)")
});

// Schéma global attendu par LangChain (racine = objet)
const ResultatsSchema = z.object({
    resultats: z.array(EvaluationItemSchema).describe("Tableau des évaluations des articles")
});

async function testChat() {
    let news = await main();
    news = news.map((e)=>{return {"id":e.id,"titre":e.titre,"description":e.desc}})
    const agent = new Agent("./logs", TypeConnexion.TYPE_OLLAMA);
    let systemPrompt = `Tu es un rédacteur en chef. Analyse la liste d'articles ci-dessous (ID, Titre, Description) et évalue leur importance réelle.

Règles :
1. Compare les articles du lot entre eux pour étalonner tes notes (sois sévère : la majorité des articles courants valent 1 ou 2).
2. Pénalise fortement le clickbait : titres vagues, questions rhétoriques, fausses urgences, faits divers isolés, micro-polémiques ou rétention d'information.
3. Base-toi uniquement sur les faits concrets présents dans la description.

Échelle (0 à 5) :
- impact : 0 (nul/insolite) à 5 (crise majeure, nouvelle loi, événement systémique).
- densite : 0 (rumeur, réaction, vide) à 5 (faits précis, chiffres, décision actée). Sois strict sur la densité : réserve le 5 aux annonces contenant des chiffres vérifiables, dates précises ou textes de loi adoptés. Une simple annonce produit ou plainte sans détails vaut 3.
- clickbait : 0 (titre factuel et fidèle) à 5 (titre racoleur trompeur).

`
    // const reponse = await agent.chat(
    //     `Analyse ces articles :\n${JSON.stringify(news)}`,
    //     [],
    //     systemPrompt,
    //     ResultatsSchema
    // );
    // const tableauFinal = reponse.resultats;
    
    const tableauFinal = [
  {
    id: 2,
    sujet_cle: 'IA',
    fait: 'marquage de contenus générés par IA',
    impact: 1,
    densite: 5,
    clickbait: 0,
    score: 6,
    doublons_ids: [ 15 ]
  },
  {
    id: 11,
    sujet_cle: 'France',
    fait: 'stratégie électronique pour les 10 ans à venir',
    impact: 2,
    densite: 4,
    clickbait: 0,
    score: 6,
    doublons_ids: []
  },
  {
    id: 12,
    sujet_cle: 'Apple',
    fait: 'plainte contre OpenAI pour vol de secrets industriels',
    impact: 3,
    densite: 5,
    clickbait: 2,
    score: 6,
    doublons_ids: []
  },
  {
    id: 18,
    sujet_cle: 'crise de la mémoire',
    fait: 'recul des expéditions pour les PC et les smartphones',
    impact: 3,
    densite: 4,
    clickbait: 1,
    score: 6,
    doublons_ids: [ 16 ]
  },
  {
    id: 8,
    sujet_cle: 'Amazon',
    fait: "puce dédiée à l'inférence",
    impact: 0,
    densite: 5,
    clickbait: 1,
    score: 4,
    doublons_ids: []
  },
  {
    id: 10,
    sujet_cle: 'AWS',
    fait: 'nouvelles annonces de produits',
    impact: 0,
    densite: 5,
    clickbait: 1,
    score: 4,
    doublons_ids: []
  },
  {
    id: 5,
    sujet_cle: 'Voie lactée',
    fait: 'cartographie de la Voie lactée',
    impact: 0,
    densite: 4,
    clickbait: 1,
    score: 3,
    doublons_ids: []
  },
  {
    id: 14,
    sujet_cle: 'NVIDIA',
    fait: 'audition de Jensen Huang par les commissions des affaires étrangères et de la Chine',
    impact: 1,
    densite: 4,
    clickbait: 2,
    score: 3,
    doublons_ids: []
  },
  {
    id: 4,
    sujet_cle: 'KIDS Act',
    fait: 'protection des mineurs sur les réseaux sociaux',
    impact: 1,
    densite: 3,
    clickbait: 2,
    score: 2,
    doublons_ids: []
  },
  {
    id: 17,
    sujet_cle: 'robots humanoïdes',
    fait: 'mise en production du robot humanoïde Iron par XPENG',
    impact: 1,
    densite: 3,
    clickbait: 2,
    score: 2,
    doublons_ids: []
  },
  {
    id: 1,
    sujet_cle: 'cyberattaque',
    fait: 'banque suspendue',
    impact: 2,
    densite: 3,
    clickbait: 4,
    score: 1,
    doublons_ids: []
  },
  {
    id: 3,
    sujet_cle: 'Raspberry Pi',
    fait: "changement dans le système d'exploitation",
    impact: 0,
    densite: 2,
    clickbait: 1,
    score: 1,
    doublons_ids: []
  },
  {
    id: 9,
    sujet_cle: 'Google',
    fait: 'intégration forcée de Gemini dans les écoles américaines',
    impact: 2,
    densite: 3,
    clickbait: 4,
    score: 1,
    doublons_ids: []
  },
  {
    id: 7,
    sujet_cle: 'Shadow',
    fait: 'panne du service',
    impact: 1,
    densite: 3,
    clickbait: 4,
    score: 0,
    doublons_ids: [ 20 ]
  },
  {
    id: 6,
    sujet_cle: 'Home Assistant',
    fait: 'changement dans les intégrations',
    impact: 0,
    densite: 2,
    clickbait: 3,
    score: -1,
    doublons_ids: []
  },
  {
    id: 13,
    sujet_cle: 'Meta',
    fait: 'lancement du Charm, un galet pour parler à Muse sans smartphone',
    impact: 0,
    densite: 2,
    clickbait: 3,
    score: -1,
    doublons_ids: []
  },
  {
    id: 19,
    sujet_cle: 'Steam Next Fest',
    fait: "annulation du prochain Next Fest et organisation d'un festival de démos par itch.io",
    impact: 0,
    densite: 3,
    clickbait: 4,
    score: -1,
    doublons_ids: []
  }
]



    const tableauTrie = tableauFinal
    .map(item => ({
        ...item,
        score: item.impact + item.densite - item.clickbait // Score entre -5 et +10
    }))
    .sort((a, b) => b.score - a.score);

    const mapSujets = new Map();
    for (const article of tableauTrie) {
        const cle = article.sujet_cle.toLowerCase().trim();

        if (!mapSujets.has(cle)) {
          mapSujets.set(cle, {
            ...article,
            doublons_ids: [] 
          });
        } else {
            mapSujets.get(cle).doublons_ids.push(article.id);
        }
    }
    // console.log(Array.from(mapSujets.values()));
    return tableauTrie;

}

main();
testChat()

async function saveInfos(feed) {
    try {
        const aujourdhui = new Date().toDateString();

        feed.rss.channel.item.forEach(async (news) => {
            const date = new Date(news.updated);
            const title = news.title;
            const desc = news.description;

            if (aujourdhui === date.toDateString()) {
                await insertNewsStmt.run([title, desc, date]);

            }
        });


        return feed;
    } catch (err) {
        console.error("Erreur lors du fetch RSS :", err.message);
        return null;
    }
}

// Fermeture propre à l'arrêt du serveur (Ctrl + C)
process.on('SIGINT', async () => {
    if (insertNewsStmt) await insertNewsStmt.finalize();
    await db.close();
    process.exit(0);
});

startServer();
