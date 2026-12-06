import { Router } from 'express';
import type { Db } from '../db/client.js';
import { config } from '../config.js';
import { createLlmClient } from '../llm/index.js';
import type { LlmHealth } from '../llm/index.js';

export type LlmCheck = () => Promise<LlmHealth>;

let llmCache: { checkedAt: number; value: LlmHealth } | null = null;

export const checkLlm: LlmCheck = async () => {
  const now = Date.now();
  if (llmCache && now - llmCache.checkedAt < 5_000) {
    return llmCache.value;
  }

  const client = createLlmClient(config.llm);
  const value = await client.health();
  llmCache = { checkedAt: now, value };
  return value;
};

interface LastIngestRow {
  finished_at: string | null;
  status: string;
  items: number;
}

interface LastDigestRow {
  date: string;
  budget: string;
  status: string;
  generated_at: string | null;
}

export function createHealthRouter(db: Db, llmCheck: LlmCheck = checkLlm): Router {
  const router = Router();

  const health = async (): Promise<{
    status: 'ok' | 'degraded' | 'error';
    version: string;
    now: string;
    uptimeSeconds: number;
    db: {
      ok: boolean;
      path: string;
      migrationVersion: number;
      sourceCount: number;
      profileCount: number;
      error: string | null;
    };
    llm: LlmHealth;
    jobs: {
      lastIngest: LastIngestRow | null;
      lastDigest: LastDigestRow | null;
    };
  }> => {
    let dbOk = false;
    let migrationVersion = 0;
    let sourceCount = 0;
    let profileCount = 0;
    let dbError: string | null = null;
    let lastIngest: LastIngestRow | null = null;
    let lastDigest: LastDigestRow | null = null;

    try {
      const ping = db.prepare('SELECT 1 AS ok').get() as { ok: number };
      dbOk = ping.ok === 1;
      migrationVersion = Number(db.pragma('user_version', { simple: true }));
      sourceCount = (db.prepare('SELECT COUNT(*) AS n FROM sources').get() as { n: number }).n;
      profileCount = (db.prepare('SELECT COUNT(*) AS n FROM profiles').get() as { n: number }).n;
      lastIngest =
        (db
          .prepare('SELECT finished_at, status, items FROM fetch_runs ORDER BY id DESC LIMIT 1')
          .get() as LastIngestRow | undefined) ?? null;
      lastDigest =
        (db
          .prepare(
            'SELECT date, budget, status, generated_at FROM digests ORDER BY id DESC LIMIT 1',
          )
          .get() as LastDigestRow | undefined) ?? null;
    } catch (error) {
      dbError = error instanceof Error ? error.message : String(error);
    }

    const llm = await llmCheck();
    const status = !dbOk ? 'error' : llm.status === 'up' ? 'ok' : 'degraded';

    return {
      status,
      version: '0.1.0',
      now: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      db: {
        ok: dbOk,
        path: config.dbPath,
        migrationVersion,
        sourceCount,
        profileCount,
        error: dbError,
      },
      llm,
      jobs: { lastIngest, lastDigest },
    };
  };

  router.get('/health', async (_req, res) => {
    const payload = await health();
    res.status(payload.db.ok ? 200 : 503).json(payload);
  });

  return router;
}
