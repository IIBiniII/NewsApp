import { getDb, closeDb } from '../db/client.js';
import { migrate } from '../db/migrate.js';
import { seed } from '../db/seed.js';
import { scoreStories } from '../pipeline/score.js';
import { summarizeTopStories } from '../pipeline/summarize.js';
import { buildDigest } from '../pipeline/digest.js';
import { logger } from '../utils/logger.js';

function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : undefined;
}

async function main(): Promise<void> {
  const budget = (parseArg('budget') ?? 'short') as 'short' | 'long';
  const date = parseArg('date');
  const useLlm = parseArg('llm') === 'true';
  const level = Number(parseArg('level') ?? '3');

  const db = getDb();
  migrate(db);
  seed(db);

  const scored = scoreStories(db);
  const summarized = await summarizeTopStories(db, {
    budget,
    level: Number.isFinite(level) ? level : 3,
    limit: budget === 'short' ? 12 : 24,
    useLlm,
  });
  const digest = buildDigest(db, { budget, date });

  logger.info({ scored, summarized, digest }, 'Digest généré');
  console.log('');
  console.log(`Digest ${digest.budget} ${digest.date} (${digest.status})`);
  console.log(`- items: ${digest.items}`);
  console.log(
    `- résumés: ${summarized.generated} (llm: ${summarized.llm}, heuristique: ${summarized.heuristic}, ignorés: ${summarized.skipped})`,
  );
  console.log(`- stories scorées: ${scored.scored}`);
  if (!useLlm)
    console.log('- mode: heuristique (utiliser --llm=true pour tenter le LLM configuré)');
  closeDb();
}

main().catch((error: unknown) => {
  logger.error({ err: error }, 'Échec génération digest');
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
