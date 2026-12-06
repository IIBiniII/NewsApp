import type { Db } from '../db/client.js';
import { ingestSources } from './ingest.js';
import { dedupeArticles } from './dedupe.js';
import { scoreStories } from './score.js';
import { summarizeTopStories } from './summarize.js';
import { buildDigest } from './digest.js';
import { logger } from '../utils/logger.js';
import type { DigestBudget } from './summarize.js';

export interface RunPipelineOptions {
  sourceName?: string;
  limitSources?: number;
  budgets?: DigestBudget[];
  useLlm?: boolean;
  level?: number;
}

export async function runPipeline(db: Db, options: RunPipelineOptions = {}) {
  const startedAt = Date.now();
  const ingest = await ingestSources(db, {
    sourceName: options.sourceName,
    limitSources: options.limitSources,
  });
  const dedupe = dedupeArticles(db);
  const scored = scoreStories(db);

  const budgets = options.budgets ?? (['short', 'long'] as DigestBudget[]);
  const digests = [] as Array<{ budget: DigestBudget; items: number; summarized: number }>;

  for (const budget of budgets) {
    const summarized = await summarizeTopStories(db, {
      budget,
      level: options.level ?? 3,
      limit: budget === 'short' ? 12 : 24,
      useLlm: options.useLlm ?? false,
    });
    const digest = buildDigest(db, { budget });
    digests.push({ budget, items: digest.items, summarized: summarized.generated });
  }

  const result = {
    durationMs: Date.now() - startedAt,
    ingest: ingest.totals,
    dedupe,
    scored,
    digests,
  };
  logger.info(result, 'Pipeline terminée');
  return result;
}
