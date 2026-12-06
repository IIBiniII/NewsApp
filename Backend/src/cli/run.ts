import { getDb, closeDb } from '../db/client.js';
import { migrate } from '../db/migrate.js';
import { seed } from '../db/seed.js';
import { runPipeline } from '../pipeline/run.js';
import { logger } from '../utils/logger.js';

function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : undefined;
}

async function main(): Promise<void> {
  const source = parseArg('source');
  const limitArg = parseArg('limit');
  const llm = parseArg('llm') === 'true';
  const budget = parseArg('budget') as 'short' | 'long' | 'both' | undefined;
  const budgets = budget === 'short' ? ['short'] : budget === 'long' ? ['long'] : ['short', 'long'];

  const db = getDb();
  migrate(db);
  seed(db);

  const result = await runPipeline(db, {
    sourceName: source,
    limitSources: limitArg ? Number(limitArg) : undefined,
    useLlm: llm,
    budgets: budgets as ('short' | 'long')[],
  });

  console.log('');
  console.log('Pipeline terminée');
  console.log(`- sources: ${result.ingest.sources} (erreurs: ${result.ingest.errors})`);
  console.log(`- nouveaux articles: ${result.ingest.inserted} (doublons: ${result.ingest.duplicates})`);
  console.log(`- stories créées: ${result.dedupe.storiesCreated}, scorées: ${result.scored.scored}`);
  for (const d of result.digests) {
    console.log(`- digest ${d.budget}: ${d.items} items (${d.summarized} résumés générés)`);
  }
  console.log(`- durée: ${Math.round(result.durationMs / 1000)}s`);

  closeDb();
}

main().catch((error: unknown) => {
  logger.error({ err: error }, 'Échec pipeline');
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
