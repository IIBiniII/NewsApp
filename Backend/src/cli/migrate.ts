import { closeDb, getDb } from '../db/client.js';
import { migrate } from '../db/migrate.js';
import { logger } from '../utils/logger.js';

try {
  const db = getDb();
  const version = migrate(db);
  logger.info({ version }, 'Migration terminée');
  closeDb();
} catch (error) {
  logger.error({ err: error }, 'Échec de la migration');
  process.exitCode = 1;
}
