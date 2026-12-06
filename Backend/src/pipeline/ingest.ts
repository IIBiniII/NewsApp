import type { Db } from '../db/client.js';
import type { SourceRow } from '../sources/adapters/types.js';
import { fetchSource, type TextFetcher } from '../sources/fetch.js';
import { normalizeRawArticles } from './normalize.js';
import type { IngestReport, IngestSourceResult, NormalizedArticle } from './types.js';
import { logger } from '../utils/logger.js';

export interface IngestOptions {
  sourceId?: number;
  sourceName?: string;
  limitSources?: number;
  fetcher?: TextFetcher;
  now?: Date;
}

interface InsertResult {
  inserted: number;
  duplicates: number;
}

function getSources(db: Db, options: IngestOptions): SourceRow[] {
  let sql = 'SELECT * FROM sources WHERE enabled = 1';
  const params: unknown[] = [];

  if (options.sourceId != null) {
    sql += ' AND id = ?';
    params.push(options.sourceId);
  }
  if (options.sourceName) {
    sql += ' AND name = ?';
    params.push(options.sourceName);
  }

  sql += ' ORDER BY id';
  if (options.limitSources != null) {
    sql += ' LIMIT ?';
    params.push(options.limitSources);
  }

  return db.prepare(sql).all(...params) as SourceRow[];
}

function insertArticles(db: Db, articles: NormalizedArticle[]): InsertResult {
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO articles (
      source_id, url, canonical_url, url_hash, title, excerpt, content, author,
      published_at, fetched_at, lang, category, raw_hash
    ) VALUES (
      @sourceId, @url, @canonicalUrl, @urlHash, @title, @excerpt, @content, @author,
      @publishedAt, @fetchedAt, @lang, @category, @rawHash
    )
  `);

  let inserted = 0;
  let duplicates = 0;

  const tx = db.transaction((items: NormalizedArticle[]) => {
    for (const item of items) {
      const result = stmt.run(item);
      if (result.changes === 1) inserted += 1;
      else duplicates += 1;
    }
  });

  tx(articles);
  return { inserted, duplicates };
}

function markFetchRunStart(db: Db, sourceId: number): number {
  const result = db
    .prepare("INSERT INTO fetch_runs (source_id, status) VALUES (?, 'running')")
    .run(sourceId);
  return Number(result.lastInsertRowid);
}

function markFetchRunEnd(
  db: Db,
  runId: number,
  status: 'success' | 'partial' | 'error',
  items: number,
  error: string | null,
): void {
  db.prepare(
    `UPDATE fetch_runs
     SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
         status = ?, items = ?, error = ?
     WHERE id = ?`,
  ).run(status, items, error, runId);
}

function markSourceSuccess(db: Db, sourceId: number, fetchedAt: string): void {
  db.prepare(
    `UPDATE sources
     SET last_fetch_at = ?, last_error = NULL, consecutive_failures = 0
     WHERE id = ?`,
  ).run(fetchedAt, sourceId);
}

function markSourceError(db: Db, sourceId: number, message: string): void {
  db.prepare(
    `UPDATE sources
     SET last_error = ?, consecutive_failures = consecutive_failures + 1,
         enabled = CASE WHEN consecutive_failures + 1 >= 5 THEN 0 ELSE enabled END
     WHERE id = ?`,
  ).run(message.slice(0, 500), sourceId);
}

export async function ingestSources(db: Db, options: IngestOptions = {}): Promise<IngestReport> {
  const startedAt = (options.now ?? new Date()).toISOString();
  const sources = getSources(db, options);
  const results: IngestSourceResult[] = [];

  for (const source of sources) {
    const started = Date.now();
    const runId = markFetchRunStart(db, source.id);
    try {
      const fetched = await fetchSource(source, {}, options.fetcher);
      const { articles, ignored } = normalizeRawArticles(
        fetched.articles,
        options.now ?? new Date(),
      );
      const { inserted, duplicates } = insertArticles(db, articles);
      const status = fetched.warnings.length > 0 || ignored > 0 ? 'partial' : 'success';

      markFetchRunEnd(db, runId, status, articles.length, fetched.warnings[0] ?? null);
      markSourceSuccess(db, source.id, (options.now ?? new Date()).toISOString());

      results.push({
        sourceId: source.id,
        sourceName: source.name,
        status,
        fetched: fetched.articles.length,
        inserted,
        duplicates,
        ignored: ignored + fetched.warnings.length,
        durationMs: Date.now() - started,
      });

      logger.info(
        {
          source: source.name,
          fetched: fetched.articles.length,
          inserted,
          duplicates,
          ignored,
        },
        'Source ingérée',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      markFetchRunEnd(db, runId, 'error', 0, message);
      markSourceError(db, source.id, message);
      results.push({
        sourceId: source.id,
        sourceName: source.name,
        status: 'error',
        fetched: 0,
        inserted: 0,
        duplicates: 0,
        ignored: 0,
        error: message,
        durationMs: Date.now() - started,
      });
      logger.warn({ source: source.name, err: error }, 'Échec ingestion source');
    }
  }

  const finishedAt = new Date().toISOString();
  const totals = results.reduce(
    (acc, r) => {
      acc.sources += 1;
      acc.fetched += r.fetched;
      acc.inserted += r.inserted;
      acc.duplicates += r.duplicates;
      acc.ignored += r.ignored;
      if (r.status === 'error') acc.errors += 1;
      return acc;
    },
    { sources: 0, fetched: 0, inserted: 0, duplicates: 0, ignored: 0, errors: 0 },
  );

  return { startedAt, finishedAt, sources: results, totals };
}
