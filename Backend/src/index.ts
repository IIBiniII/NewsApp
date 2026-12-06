import fs from 'node:fs';
import { config } from './config.js';
import { closeDb, getDb } from './db/client.js';
import { migrate } from './db/migrate.js';
import { seed } from './db/seed.js';
import { createApp } from './app.js';
import { checkLlm } from './api/health.js';
import { startScheduler } from './scheduler.js';
import { logger } from './utils/logger.js';

async function main(): Promise<void> {
  fs.mkdirSync(config.logDir, { recursive: true });
  fs.mkdirSync(config.backupDir, { recursive: true });

  const db = getDb();
  migrate(db);
  seed(db);

  const app = createApp({ db });
  const server = app.listen(config.port, config.host, () => {
    logger.info(
      {
        url: `http://${config.host}:${config.port}`,
        env: config.env,
        db: config.dbPath,
        timezone: config.timezone,
        llmProvider: config.llm.provider,
        llmBaseUrl: config.llm.baseUrl,
      },
      'NewsApp backend prêt',
    );
  });

  server.on('error', (error) => {
    logger.error({ err: error }, 'Impossible de démarrer le serveur HTTP');
    process.exit(1);
  });

  const llm = await checkLlm();
  if (llm.status === 'up') {
    logger.info(
      { provider: llm.provider, baseUrl: llm.baseUrl, models: llm.models },
      'LLM disponible',
    );
  } else {
    logger.warn(
      { provider: llm.provider, baseUrl: llm.baseUrl, error: llm.error },
      'LLM indisponible : le digest basculera en mode heuristique jusqu’à son retour',
    );
  }

  const scheduler = config.schedulerEnabled ? startScheduler(db) : null;
  if (!config.schedulerEnabled) {
    logger.info('Scheduler désactivé (SCHEDULER_ENABLED=false). Utilisez npm run pipeline ou activez-le.');
  }

  const shutdown = (signal: string): void => {
    logger.info({ signal }, 'Arrêt en cours');
    scheduler?.stop();
    server.close(() => {
      closeDb();
      process.exit(0);
    });

    // Sécurité si une connexion reste bloquée.
    setTimeout(() => {
      closeDb();
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error: unknown) => {
  logger.error({ err: error }, 'Échec du démarrage');
  process.exit(1);
});
