import { getDb, closeDb } from '../db/client.js';
import { migrate } from '../db/migrate.js';
import { seed } from '../db/seed.js';
import { ingestSources } from '../pipeline/ingest.js';
import { dedupeArticles } from '../pipeline/dedupe.js';
import { scoreStories } from '../pipeline/score.js';
import { logger } from '../utils/logger.js';

function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : undefined;
}

async function main(): Promise<void> {
  const sourceName = parseArg('source');
  const limitArg = parseArg('limit');
  const limitSources = limitArg ? Number(limitArg) : undefined;

  const db = getDb();
  migrate(db);
  seed(db);

  const report = await ingestSources(db, {
    sourceName,
    limitSources: Number.isFinite(limitSources) ? limitSources : undefined,
  });
  const dedupe = dedupeArticles(db);
  const scored = scoreStories(db);

  logger.info({ totals: report.totals, dedupe, scored }, 'Ingestion terminée');

  // Human-readable summary for CLI usage.
  console.log('');
  console.log('Ingestion terminée');
  console.log(`- sources: ${report.totals.sources} (erreurs: ${report.totals.errors})`);
  console.log(`- articles récupérés: ${report.totals.fetched}`);
  console.log(`- nouveaux articles: ${report.totals.inserted}`);
  console.log(`- doublons (URL): ${report.totals.duplicates}`);
  console.log(`- ignorés/avertissements: ${report.totals.ignored}`);
  console.log(`- stories créées: ${dedupe.storiesCreated}, mises à jour: ${dedupe.storiesUpdated}`);
  console.log(`- stories scorées: ${scored.scored}`);

  const failed = report.sources.filter((s) => s.status === 'error');
  if (failed.length > 0) {
    console.log('- sources en échec:');
    for (const source of failed) {
      console.log(`  - ${source.sourceName}: ${source.error ?? 'erreur inconnue'}`);
    }
  }

  closeDb();
}

main().catch((error: unknown) => {
  logger.error({ err: error }, 'Échec ingestion');
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
