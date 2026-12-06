# NewsApp — veille quotidienne 100 % locale

Application personnelle de veille : un digest tech + actualité, généré chaque matin,
lisible en 3 minutes ou en 15 minutes. Tout tourne en local par défaut : serveur,
base SQLite, LLM local, sauvegardes. Les seules connexions sortantes sont la lecture
des flux RSS/API publics. Un provider LLM en ligne (OpenAI-compatible) pourra être
configuré plus tard, de façon explicite.

> **État actuel : phases 0 à 3 (MVP) en place.** Backend fonctionnel (config, DB,
> ingestion RSS/API, scoring heuristique, résumés + digest, API), et front Angular
> rebranché sur l'API locale (écran Aujourd’hui, toggle 3/15 min, profil, cache offline).
>
> Le LLM n'est pas appelé sur le chemin d'une requête API : les digests sont
> pré-générés via la CLI. `SERVE_FRONTEND=false` par défaut ; en prod locale on peut
> servir le front compilé, en dev le proxy Angular pointe vers l'API.

## Prérequis

- Node.js **24+** et npm
- Linux, macOS ou Windows (WSL recommandé)
- Un serveur LLM local (facultatif en phase 0, nécessaire pour les résumés) :
  - **LM Studio** (recommandé, défaut) — serveur OpenAI-compatible
  - **Ollama** (supporté)
  - ou tout serveur **OpenAI-compatible** (local distant / en ligne, plus tard)

## Démarrage rapide

```bash
# 1. Installer les dépendances (racine + backend + front)
npm run setup

# 2. Créer la configuration locale
cp .env.example .env

# 3. Générer les données (ingestion + digests short/long)
npm run pipeline

# 4. Lancer l'API + le front (ou ./start.sh --pipeline pour tout enchaîner)
./start.sh
```

Vérifier :

```bash
curl http://127.0.0.1:8035/health
curl http://127.0.0.1:8035/api/v1/profile
curl http://127.0.0.1:8035/api/v1/sources
```

La base est créée dans `Backend/data/news.db`. Aucune donnée de démonstration
n'est injectée : seuls le profil local et le registre de sources sont seedés.

## Scripts de lancement

| Script | Rôle |
|---|---|
| `./start.sh` | Lance l'API + le front en dev (`http://localhost:4200`) |
| `./start.sh --restart` | Arrête l'ancienne instance puis relance |
| `./start.sh --pipeline` | Génère ingest + digests, puis lance l'app |
| `./start.sh --stop` | Arrête l'application (raccourci vers `./stop.sh`) |
| `./start-prod.sh` | Compile puis sert l'app complète sur `http://127.0.0.1:8035` |
| `./start-prod.sh --build` | Compile seulement (backend + front) |
| `./start-prod.sh --restart` | Arrête l'ancienne instance, compile puis lance |
| `./stop.sh` | Arrête uniquement les processus qui écoutent sur 8035 et 4200 |
| `./stop.sh --dry-run` | Affiche les PID concernés sans rien arrêter |
| `./pipeline.sh` | Ingestion + digests short et long (`--llm`, `--budget=...`, `--source=...`) |
| `./test.sh` | Typecheck + tests + build + smoke test de l'API |
| `./test.sh --dev` | Ajoute le test du proxy Angular 4200 -> 8035 |

> Si `./start.sh` signale que 8035 ou 4200 est déjà occupé, utilise
> `./stop.sh` (ou `./start.sh --restart`). Le script refuse de démarrer une
> seconde instance : c'est volontaire pour éviter les moitiés d'app qui
> tournent en arrière-plan.

> Le serveur ne déclenche **pas** l'ingest/digest par défaut : lance
> `./pipeline.sh` (ou active `SCHEDULER_ENABLED=true`). Les digests doivent
> exister avant d'ouvrir l'écran « Aujourd'hui ».

## Configurer LM Studio (défaut)

1. Ouvrir LM Studio et charger un modèle d'instruction (ex. Qwen 2.5 Instruct).
2. Démarrer le serveur local (Developer > Local Server), par défaut `http://127.0.0.1:1234`.
3. Vérifier les IDs des modèles chargés :

```bash
curl http://127.0.0.1:1234/v1/models
```

4. Reporter l'ID exact dans `.env` :

```env
LLM_PROVIDER=lmstudio
LLM_BASE_URL=http://127.0.0.1:1234/v1
LLM_MODEL_SCORE=<id-modele-rapide>
LLM_MODEL_SUMMARY=<id-modele-resume>
```

Le endpoint `/health` indique si le LLM est joignable (`llm.status`) et liste les modèles détectés.

## Choisir un autre serveur LLM

Le backend utilise une interface LLM unique (`Backend/src/llm/`) avec plusieurs providers :

| Provider | Usage | Valeur `LLM_PROVIDER` |
|---|---|---|
| LM Studio | local (défaut) | `lmstudio` |
| Ollama | local | `ollama` |
| OpenAI-compatible | local distant ou en ligne | `openai-compatible` |

Exemple Ollama :

```env
LLM_PROVIDER=ollama
LLM_BASE_URL=http://127.0.0.1:11434
LLM_MODEL_SCORE=qwen2.5:3b-instruct
LLM_MODEL_SUMMARY=qwen2.5:7b-instruct
```

Exemple en ligne (plus tard) :

```env
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=https://api.openai.com/v1
LLM_API_KEY=...
LLM_MODEL_SUMMARY=gpt-4.1-mini
```

> ⚠️ Avec un provider en ligne, le contenu des articles envoyé au LLM quitte ta machine.
> Le défaut reste local. `/health` expose `llm.isLocal` pour rendre cela visible.

Les anciennes variables `OLLAMA_*` sont encore acceptées en compatibilité.

## Commandes

| Commande | Effet |
|---|---|
| `npm run setup` | Installe toutes les dépendances |
| `npm run dev` | API + front Angular en parallèle (proxy `/api` -> backend) |
| `npm run dev:api` | API seule avec rechargement |
| `npm run build` | Compile backend et front |
| `npm start` | Lance le backend compilé |
| `npm run migrate` | Applique les migrations SQLite |
| `npm run seed` | Applique les migrations puis le seed |
| `npm run ingest` | Récupère les sources, normalise, déduplique, score |
| `npm run digest` | Génère le digest (défaut : short). Ex. : `npm run digest -- --budget=long --llm=true` |
| `npm run pipeline` | Ingestion + dédup + scoring + digests (1 commande) |
| `npm run backup` | Backup SQLite (VACUUM INTO) + rotation |
| `npm run test` | Tests backend (Vitest) |
| `npm run typecheck` | Vérification TypeScript stricte |
| `npm run format` | Formate le code |

## API disponible

| Méthode | Route | Description |
|---|---|---|
| `GET` | `/health` | Santé de la base, du LLM et des derniers jobs |
| `GET` | `/api/v1/health` | Même sonde sous le préfixe API |
| `GET` | `/api/v1/profile` | Profil local + niveaux + préférence LLM |
| `PUT` | `/api/v1/profile` | Met à jour nom, langue, onboarding, catégories, préférence LLM |
| `GET` | `/api/v1/sources` | Registre des sources et santé des fetches |
| `GET` | `/api/v1/digest/today?budget=short|long` | Digest du jour (pré-généré) |
| `GET` | `/api/v1/digest/:date?budget=short|long` | Digest d'une date (`YYYY-MM-DD`) |

Erreurs normalisées :

```json
{ "error": { "code": "NOT_FOUND", "message": "Route inconnue : GET /api/v1/nope" } }
```

## Architecture backend

```text
Backend/src/
├── index.ts          # démarrage, migrations, seed, arrêt propre
├── app.ts            # assemblage Express + service du front compilé
├── config.ts         # .env validé par Zod, chemins et config LLM
├── api/              # health, profile, sources, middlewares, erreurs
├── db/               # client SQLite, migrations, seed
├── llm/              # abstraction LLM (lmstudio/ollama/openai-compatible)
├── sources/          # registre des sources publiques
└── utils/            # logger Pino
```

Choix structurants :

- **SQLite + `better-sqlite3`** en mode WAL, migrations versionnées (`PRAGMA user_version`).
- **Express 5** + `helmet`, rate limit, CORS restreint, token LAN optionnel.
- **Pino** pour des logs structurés, JSON en production.
- **Zod** pour valider la configuration et les corps de requête.
- **LLM provider-agnostique** : LM Studio par défaut, Ollama et OpenAI-compatible supportés ; préférence LLM stockable par profil.
- **Aucune donnée codée en dur** : le seul contenu initial est le registre de sources.
- **Pas d'appel LLM sur le chemin d'une requête** : l'API ne lira que SQLite.

## Configuration

Tout est décrit dans `.env.example`. Les variables importantes :

- `HOST` / `PORT` : `127.0.0.1:8035` par défaut (LAN uniquement si `0.0.0.0`).
- `DB_PATH` : chemin SQLite relatif à `Backend/`.
- `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_API_KEY` : serveur LLM (défaut LM Studio local).
- `LLM_MODEL_SCORE` / `LLM_MODEL_SUMMARY` : IDs des modèles.
- `DIGEST_HOUR` / `DIGEST_MINUTE` : heure locale de génération du digest.
- `APP_TOKEN` : optionnel, protège l'API si elle est exposée sur le LAN.

## Sécurité locale

- Bind sur `127.0.0.1` par défaut.
- Sources seedées : pas d'URL arbitraire fournie par l'utilisateur.
- Contenu HTML assaini avant stockage (phase 1).
- Secrets dans `.env`, jamais commités.
- Pas de télémétrie, pas d'analytics, pas de service cloud.
- Provider LLM distant désactivé par défaut ; rendu visible via `llm.isLocal`.

## Phase 4 (opérations locales)

- `SCHEDULER_ENABLED=true` démarre le scheduler embarqué (pipeline quotidienne à `DIGEST_HOUR:DIGEST_MINUTE`, backup à 03:15, timezone `TZ`).
- Par défaut le scheduler est désactivé : lance `npm run pipeline` manuellement (ou via cron système/systemd).
- Backup manuel : `npm run backup` (fichiers `Backend/backups/news-YYYYMMDD-HHMMSS.db`, rotation 14).

## Feuille de route

| Phase | Contenu | État |
|---|---|---|
| 0 | Socle backend, base, config, santé, tests | ✅ |
| 1 | Ingestion RSS/API, normalisation, dédoublonnage, scoring heuristique | ✅ |
| 2 | Résumés (LLM optionnel + fallback), digest pré-généré, API digest | ✅ |
| 3 | Refonte PWA Angular (Aujourd’hui, profil, offline/cache), proxy dev | ✅ (MVP) |
| 4 | Scheduler/backup/pipeline (MVP), HTTPS local, systemd, notifications, quiz/archives | 🔶 |

## Sauvegarde

La base peut être copiée à chaud grâce à WAL :

```bash
cp Backend/data/news.db "Backend/backups/news-$(date +%F).db"
```

Une commande de backup avec rotation et `integrity_check` sera ajoutée en phase 4.
