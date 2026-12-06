import type { Db } from './client.js';
import { migrations } from './migrations.js';
import { logger } from '../utils/logger.js';

export function migrate(db: Db): number {
  const currentVersion = Number(db.pragma('user_version', { simple: true }));

  for (const migration of migrations) {
    if (migration.version <= currentVersion) continue;

    logger.info(
      { version: migration.version, name: migration.name },
      'Applying database migration',
    );

    const apply = db.transaction(() => {
      db.exec(migration.sql);
      db.pragma(`user_version = ${migration.version}`);
    });

    apply();
  }

  const version = Number(db.pragma('user_version', { simple: true }));
  logger.info({ version }, 'Database schema up to date');
  return version;
}
