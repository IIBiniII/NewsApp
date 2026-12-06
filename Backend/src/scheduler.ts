import cron, { type ScheduledTask } from 'node-cron';
import type { Db } from './db/client.js';
import { config } from './config.js';
import { runPipeline } from './pipeline/run.js';
import { backupDatabase } from './cli/backup.js';
import { logger } from './utils/logger.js';

export interface Scheduler {
  stop: () => void;
}

export function startScheduler(db: Db): Scheduler {
  const tasks: ScheduledTask[] = [];

  const digestCron = `${config.digest.minute} ${config.digest.hour} * * *`;
  logger.info({ cron: digestCron, timezone: config.timezone }, 'Scheduler digest planifié');

  tasks.push(
    cron.schedule(
      digestCron,
      async () => {
        logger.info('Scheduler: lancement pipeline quotidienne');
        try {
          const result = await runPipeline(db, { useLlm: false, budgets: ['short', 'long'] });
          logger.info({ result }, 'Scheduler: pipeline terminée');
        } catch (error) {
          logger.error({ err: error }, 'Scheduler: échec pipeline');
        }
      },
      { timezone: config.timezone },
    ),
  );

  // Backup quotidien (03:15 local)
  tasks.push(
    cron.schedule(
      '15 3 * * *',
      () => {
        try {
          const out = backupDatabase(db, { keep: 14 });
          logger.info({ path: out.path }, 'Scheduler: backup SQLite créé');
        } catch (error) {
          logger.error({ err: error }, 'Scheduler: échec backup');
        }
      },
      { timezone: config.timezone },
    ),
  );

  return {
    stop: () => {
      for (const task of tasks) task.stop();
    },
  };
}
