export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
      CREATE TABLE sources (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL DEFAULT 'rss'
          CHECK (kind IN ('rss', 'atom', 'json', 'api')),
        adapter TEXT NOT NULL DEFAULT 'rss',
        category TEXT NOT NULL,
        lang TEXT NOT NULL DEFAULT 'en',
        trust INTEGER NOT NULL DEFAULT 3 CHECK (trust BETWEEN 1 AND 5),
        fetch_interval_minutes INTEGER NOT NULL DEFAULT 120
          CHECK (fetch_interval_minutes >= 5),
        max_items INTEGER NOT NULL DEFAULT 10 CHECK (max_items BETWEEN 1 AND 100),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        terms_url TEXT,
        last_fetch_at TEXT,
        last_error TEXT,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE TABLE articles (
        id INTEGER PRIMARY KEY,
        source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        canonical_url TEXT NOT NULL,
        url_hash TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        excerpt TEXT,
        content TEXT,
        author TEXT,
        published_at TEXT,
        fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        lang TEXT,
        category TEXT,
        raw_hash TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE INDEX idx_articles_published ON articles(published_at DESC);
      CREATE INDEX idx_articles_source ON articles(source_id);
      CREATE INDEX idx_articles_category ON articles(category);

      CREATE TABLE stories (
        id INTEGER PRIMARY KEY,
        story_key TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        article_count INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE INDEX idx_stories_last_seen ON stories(last_seen_at DESC);

      CREATE TABLE story_articles (
        story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
        article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        similarity REAL NOT NULL DEFAULT 1,
        is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
        PRIMARY KEY (story_id, article_id)
      );

      CREATE UNIQUE INDEX idx_story_articles_article ON story_articles(article_id);

      CREATE TABLE scores (
        id INTEGER PRIMARY KEY,
        story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
        impact INTEGER NOT NULL CHECK (impact BETWEEN 0 AND 5),
        density INTEGER NOT NULL CHECK (density BETWEEN 0 AND 5),
        clickbait INTEGER NOT NULL CHECK (clickbait BETWEEN 0 AND 5),
        relevance INTEGER NOT NULL DEFAULT 3 CHECK (relevance BETWEEN 0 AND 5),
        novelty INTEGER NOT NULL DEFAULT 3 CHECK (novelty BETWEEN 0 AND 5),
        score REAL NOT NULL,
        reason TEXT,
        model TEXT NOT NULL,
        prompt_version TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (story_id, model, prompt_version)
      );

      CREATE INDEX idx_scores_story ON scores(story_id);
      CREATE INDEX idx_scores_score ON scores(score DESC);

      CREATE TABLE summaries (
        id INTEGER PRIMARY KEY,
        story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
        level INTEGER NOT NULL CHECK (level BETWEEN 1 AND 5),
        budget TEXT NOT NULL CHECK (budget IN ('short', 'long')),
        locale TEXT NOT NULL DEFAULT 'fr',
        tldr TEXT NOT NULL,
        key_points TEXT NOT NULL DEFAULT '[]',
        context TEXT,
        why_it_matters TEXT,
        technical TEXT,
        confidence REAL CHECK (confidence BETWEEN 0 AND 1),
        source_quote TEXT,
        model TEXT NOT NULL,
        prompt_version TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (story_id, level, budget, locale, model, prompt_version)
      );

      CREATE INDEX idx_summaries_story ON summaries(story_id);

      CREATE TABLE profiles (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL DEFAULT 'Moi',
        timezone TEXT NOT NULL DEFAULT 'Europe/Paris',
        language TEXT NOT NULL DEFAULT 'fr',
        onboarded INTEGER NOT NULL DEFAULT 0 CHECK (onboarded IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE TABLE profile_categories (
        profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        level INTEGER NOT NULL DEFAULT 3 CHECK (level BETWEEN 1 AND 5),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        PRIMARY KEY (profile_id, category)
      );

      CREATE TABLE digests (
        id INTEGER PRIMARY KEY,
        date TEXT NOT NULL,
        profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        budget TEXT NOT NULL CHECK (budget IN ('short', 'long')),
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'ready', 'failed')),
        generated_at TEXT,
        stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (date, profile_id, budget)
      );

      CREATE INDEX idx_digests_date ON digests(date DESC);

      CREATE TABLE digest_items (
        digest_id INTEGER NOT NULL REFERENCES digests(id) ON DELETE CASCADE,
        story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
        section TEXT NOT NULL,
        rank INTEGER NOT NULL DEFAULT 0,
        is_must_read INTEGER NOT NULL DEFAULT 0 CHECK (is_must_read IN (0, 1)),
        is_action INTEGER NOT NULL DEFAULT 0 CHECK (is_action IN (0, 1)),
        PRIMARY KEY (digest_id, story_id)
      );

      CREATE INDEX idx_digest_items_digest ON digest_items(digest_id, rank);

      CREATE TABLE interactions (
        id INTEGER PRIMARY KEY,
        profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
        read_at TEXT,
        saved INTEGER NOT NULL DEFAULT 0 CHECK (saved IN (0, 1)),
        rating INTEGER CHECK (rating BETWEEN -1 AND 1),
        dwell_ms INTEGER,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (profile_id, story_id)
      );

      CREATE INDEX idx_interactions_profile ON interactions(profile_id, updated_at DESC);

      CREATE TABLE fetch_runs (
        id INTEGER PRIMARY KEY,
        source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        finished_at TEXT,
        status TEXT NOT NULL DEFAULT 'running'
          CHECK (status IN ('running', 'success', 'partial', 'error')),
        items INTEGER NOT NULL DEFAULT 0,
        error TEXT
      );

      CREATE INDEX idx_fetch_runs_source ON fetch_runs(source_id, started_at DESC);

      CREATE TABLE quiz_questions (
        id INTEGER PRIMARY KEY,
        week TEXT NOT NULL,
        question TEXT NOT NULL,
        choices_json TEXT NOT NULL,
        answer_index INTEGER NOT NULL,
        explanation TEXT NOT NULL,
        source_ids_json TEXT NOT NULL DEFAULT '[]',
        model TEXT NOT NULL,
        prompt_version TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (week, question)
      );

      CREATE INDEX idx_quiz_questions_week ON quiz_questions(week);

      CREATE TABLE quiz_attempts (
        id INTEGER PRIMARY KEY,
        profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        week TEXT NOT NULL,
        answers_json TEXT NOT NULL,
        score REAL NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );

      CREATE TABLE job_runs (
        id INTEGER PRIMARY KEY,
        job_name TEXT NOT NULL,
        started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        finished_at TEXT,
        status TEXT NOT NULL DEFAULT 'running'
          CHECK (status IN ('running', 'success', 'partial', 'error')),
        details TEXT,
        error TEXT
      );

      CREATE INDEX idx_job_runs_name ON job_runs(job_name, started_at DESC);
    `,
  },
  {
    version: 2,
    name: 'profile_llm_preferences',
    sql: `
      -- Préférences LLM par profil (prévu pour choisir le serveur/modèle côté UI).
      -- La config .env reste la valeur par défaut globale.
      ALTER TABLE profiles ADD COLUMN llm_provider TEXT;
      ALTER TABLE profiles ADD COLUMN llm_base_url TEXT;
      ALTER TABLE profiles ADD COLUMN llm_model_score TEXT;
      ALTER TABLE profiles ADD COLUMN llm_model_summary TEXT;
      ALTER TABLE profiles ADD COLUMN llm_model_embed TEXT;
    `,
  },
];
