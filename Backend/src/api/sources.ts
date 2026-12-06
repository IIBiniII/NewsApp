import { Router } from 'express';
import type { Db } from '../db/client.js';

interface SourceRow {
  id: number;
  name: string;
  url: string;
  kind: string;
  adapter: string;
  category: string;
  lang: string;
  trust: number;
  fetch_interval_minutes: number;
  max_items: number;
  enabled: number;
  terms_url: string | null;
  last_fetch_at: string | null;
  last_error: string | null;
  consecutive_failures: number;
}

export function createSourcesRouter(db: Db): Router {
  const router = Router();

  router.get('/sources', (_req, res) => {
    const rows = db.prepare('SELECT * FROM sources ORDER BY category, name').all() as SourceRow[];

    res.json({
      sources: rows.map((row) => ({
        id: row.id,
        name: row.name,
        url: row.url,
        kind: row.kind,
        adapter: row.adapter,
        category: row.category,
        lang: row.lang,
        trust: row.trust,
        fetchIntervalMinutes: row.fetch_interval_minutes,
        maxItems: row.max_items,
        enabled: row.enabled === 1,
        termsUrl: row.terms_url,
        lastFetchAt: row.last_fetch_at,
        lastError: row.last_error,
        consecutiveFailures: row.consecutive_failures,
      })),
    });
  });

  return router;
}
