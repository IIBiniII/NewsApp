import type { Db } from './client.js';
import { config } from '../config.js';
import { SOURCE_DEFINITIONS, type SourceCategory } from '../sources/registry.js';
import { logger } from '../utils/logger.js';

interface DefaultCategory {
  category: SourceCategory;
  level: number;
  enabled: boolean;
}

/**
 * Flux remplacés au fil du temps : l'ancienne URL est renommée vers la
 * nouvelle pour conserver l'historique (articles, fetch_runs) au lieu de
 * créer une source morte en doublon.
 */
const RENAMED_SOURCE_URLS: Record<string, string> = {
  'https://www.lesechos.fr/rss/rss_une.xml':
    'https://services.lesechos.fr/rss/les-echos-economie.xml',
};

const DEFAULT_CATEGORIES: DefaultCategory[] = [
  { category: 'tech', level: 4, enabled: true },
  { category: 'ai', level: 3, enabled: true },
  { category: 'cyber', level: 3, enabled: true },
  { category: 'france', level: 2, enabled: true },
  { category: 'world', level: 2, enabled: true },
  { category: 'economy', level: 2, enabled: true },
  { category: 'science', level: 2, enabled: true },
];

export function seedDefaultProfile(db: Db): void {
  const existing = db.prepare('SELECT id FROM profiles ORDER BY id LIMIT 1').get() as
    { id: number } | undefined;

  if (existing) return;

  const insertProfile = db.prepare(
    'INSERT INTO profiles (name, timezone, language, onboarded) VALUES (?, ?, ?, 0)',
  );
  const insertCategory = db.prepare(
    'INSERT INTO profile_categories (profile_id, category, level, enabled) VALUES (?, ?, ?, ?)',
  );

  const seed = db.transaction(() => {
    const result = insertProfile.run('Moi', config.timezone, 'fr');
    const profileId = Number(result.lastInsertRowid);
    for (const category of DEFAULT_CATEGORIES) {
      insertCategory.run(profileId, category.category, category.level, category.enabled ? 1 : 0);
    }
  });

  seed();
  logger.info('Default local profile created');
}

export function seedSources(db: Db): void {
  const upsert = db.prepare(`
    INSERT INTO sources (
      name, url, kind, adapter, category, lang, trust,
      fetch_interval_minutes, max_items, enabled, terms_url
    ) VALUES (
      @name, @url, @kind, @adapter, @category, @lang, @trust,
      @fetchIntervalMinutes, @maxItems, 1, @termsUrl
    )
    ON CONFLICT(url) DO UPDATE SET
      name = excluded.name,
      kind = excluded.kind,
      adapter = excluded.adapter,
      category = excluded.category,
      lang = excluded.lang,
      trust = excluded.trust,
      fetch_interval_minutes = excluded.fetch_interval_minutes,
      max_items = excluded.max_items,
      terms_url = excluded.terms_url
  `);

  const seed = db.transaction(() => {
    const rename = db.prepare(`
      UPDATE sources
      SET url = @newUrl
      WHERE url = @oldUrl
        AND NOT EXISTS (SELECT 1 FROM sources WHERE url = @newUrl)
    `);
    for (const [oldUrl, newUrl] of Object.entries(RENAMED_SOURCE_URLS)) {
      rename.run({ oldUrl, newUrl });
    }

    for (const source of SOURCE_DEFINITIONS) {
      upsert.run({
        name: source.name,
        url: source.url,
        kind: source.kind,
        adapter: source.adapter,
        category: source.category,
        lang: source.lang,
        trust: source.trust,
        fetchIntervalMinutes: source.fetchIntervalMinutes,
        maxItems: source.maxItems,
        termsUrl: source.termsUrl ?? null,
      });
    }
  });

  seed();

  const count = db.prepare('SELECT COUNT(*) AS n FROM sources').get() as {
    n: number;
  };
  logger.info({ sources: count.n }, 'Source registry seeded');
}

export function seed(db: Db): void {
  seedDefaultProfile(db);
  seedSources(db);
}
