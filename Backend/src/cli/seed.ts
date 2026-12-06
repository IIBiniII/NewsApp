import { closeDb, getDb } from '../db/client.js';
import { migrate } from '../db/migrate.js';
import { seed } from '../db/seed.js';
import { logger } from '../utils/logger.js';

try {
  const db = getDb();
  migrate(db);
  seed(db);
  logger.info('Seed terminé');
  closeDb();
} catch (error) {
  logger.error({ err: error }, 'Échec du seed');
  process.exitCode = 1;
}
