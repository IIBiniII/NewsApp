import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import type { Db } from '../src/db/client.js';
import { ingestSources } from '../src/pipeline/ingest.js';
import { dedupeArticles } from '../src/pipeline/dedupe.js';
import { scoreStories } from '../src/pipeline/score.js';
import type { FetchedSource } from '../src/sources/adapters/types.js';

function seedSource(db: Db): number {
  const result = db
    .prepare(
      `INSERT INTO sources (name, url, kind, adapter, category, lang, trust, fetch_interval_minutes, max_items, enabled)
       VALUES ('Test RSS', 'https://example.com/feed.xml', 'rss', 'rss', 'tech', 'fr', 4, 60, 10, 1)`,
    )
    .run();
  return Number(result.lastInsertRowid);
}

function makeFetcher(articles: FetchedSource['articles']) {
  return async () => ({
    body: '',
    status: 200,
    etag: null,
    lastModified: null,
  });
}

describe('pipeline ingestion', () => {
  let db: Db;

  beforeEach(() => {
    db = openDatabase(':memory:');
    migrate(db);
  });

  afterEach(() => {
    db.close();
  });

  it('ingère, déduplique par URL et score les stories', async () => {
    seedSource(db);

    const fakeArticles = [
      {
        sourceId: 1,
        sourceName: 'Test RSS',
        sourceUrl: 'https://example.com/feed.xml',
        url: 'https://example.com/a?utm_source=rss',
        title: 'Article A',
        publishedAt: '2026-12-04T10:00:00Z',
        excerpt: '<p>Un article avec des détails 2026 et 42% de chiffres.</p>',
        content: '<p>Contenu assez long pour avoir de la densité. '.repeat(20) + '</p>',
        author: 'Alice',
        lang: 'fr',
        category: 'tech',
      },
      {
        sourceId: 1,
        sourceName: 'Test RSS',
        sourceUrl: 'https://example.com/feed.xml',
        url: 'https://example.com/a',
        title: 'Article A (doublon URL)',
        publishedAt: '2026-12-04T10:00:00Z',
        excerpt: 'doublon',
        content: 'doublon',
        author: 'Alice',
        lang: 'fr',
        category: 'tech',
      },
      {
        sourceId: 1,
        sourceName: 'Test RSS',
        sourceUrl: 'https://example.com/feed.xml',
        url: 'https://example.com/b',
        title: 'Incroyable !!! Vous ne allez pas croire ce secret',
        publishedAt: '2026-12-04T11:00:00Z',
        excerpt: 'Cliquez vite',
        content: null,
        author: 'Bob',
        lang: 'fr',
        category: 'tech',
      },
    ];

    // Monkeypatch fetchSource by injecting a fetcher that returns parsed articles via adapter path is not used.
    // Instead call ingestSources with a custom fetcher by stubbing global parse through direct DB inserts path:
    // easier: use ingestSources but replace fetcher to throw? No. We'll test components via a small harness.

    // Directly exercise normalize/dedupe/score using the DB.
    const { normalizeRawArticles } = await import('../src/pipeline/normalize.js');
    const { articles } = normalizeRawArticles(fakeArticles);
    const insert = db.prepare(`
      INSERT OR IGNORE INTO articles (
        source_id, url, canonical_url, url_hash, title, excerpt, content, author,
        published_at, fetched_at, lang, category, raw_hash
      ) VALUES (@sourceId,@url,@canonicalUrl,@urlHash,@title,@excerpt,@content,@author,@publishedAt,@fetchedAt,@lang,@category,@rawHash)
    `);
    const tx = db.transaction(() => {
      for (const a of articles) insert.run(a);
    });
    tx();

    const articleCount = (db.prepare('SELECT COUNT(*) AS n FROM articles').get() as { n: number }).n;
    expect(articleCount).toBe(2); // URL doublon dédupliqué par hash

    const dedupe = dedupeArticles(db);
    expect(dedupe.storiesCreated).toBe(2);

    const dedupe2 = dedupeArticles(db);
    expect(dedupe2.storiesCreated).toBe(0);
    expect(dedupe2.linksCreated).toBe(0);

    const scoreReport = scoreStories(db);
    expect(scoreReport.scored).toBe(2);

    const rows = db
      .prepare('SELECT score, clickbait, reason FROM scores ORDER BY score DESC')
      .all() as Array<{ score: number; clickbait: number; reason: string }>;
    expect(rows).toHaveLength(2);
    // L'article clickbait doit être pénalisé.
    const clickbaitRow = db
      .prepare(
        `SELECT sc.clickbait FROM scores sc
         JOIN stories s ON s.id = sc.story_id
         WHERE s.title LIKE '%Incroyable%'`,
      )
      .get() as { clickbait: number };
    expect(clickbaitRow.clickbait).toBeGreaterThanOrEqual(2);
  });

  it('isole une source en échec', async () => {
    db.prepare(
      `INSERT INTO sources (id,name,url,kind,adapter,category,lang,trust,fetch_interval_minutes,max_items,enabled)
       VALUES (1,'OK RSS','https://ok.test/feed','rss','rss','tech','fr',4,60,10,1)`,
    ).run();
    db.prepare(
      `INSERT INTO sources (id,name,url,kind,adapter,category,lang,trust,fetch_interval_minutes,max_items,enabled)
       VALUES (2,'BAD RSS','https://bad.test/feed','rss','rss','tech','fr',4,60,10,1)`,
    ).run();

    const fetcher = async (source: { name: string; url: string }) => {
      if (source.url.includes('bad.test')) {
        throw new Error('boom');
      }
      return {
        body: `<?xml version="1.0"?><rss version="2.0"><channel><title>ok</title>
          <item><title>Bonjour</title><link>https://ok.test/a</link><pubDate>Thu, 04 Dec 2026 10:00:00 GMT</pubDate><description>Desc</description></item>
        </channel></rss>`,
        status: 200,
        etag: null,
        lastModified: null,
      };
    };

    const report = await ingestSources(db, { fetcher: fetcher as never });
    expect(report.totals.sources).toBe(2);
    expect(report.totals.errors).toBe(1);
    expect(report.totals.inserted).toBe(1);

    const bad = db.prepare('SELECT last_error, consecutive_failures FROM sources WHERE id=2').get() as {
      last_error: string;
      consecutive_failures: number;
    };
    expect(bad.last_error).toContain('boom');
    expect(bad.consecutive_failures).toBe(1);
  });
});
