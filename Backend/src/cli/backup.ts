import fs from 'node:fs';
import path from 'node:path';
import { getDb, closeDb } from '../db/client.js';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';
import type { Db } from '../db/client.js';

function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : undefined;
}

function timestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function backupDatabase(db: Db, options: { keep?: number } = {}): { path: string; kept: number } {
  const keep = options.keep ?? 14;
  fs.mkdirSync(config.backupDir, { recursive: true });

  const outName = `news-${timestamp()}.db`;
  const outPath = path.join(config.backupDir, outName);

  // Safe online backup (works with WAL).
  db.prepare('VACUUM INTO ?').run(outPath);

  const integrity = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
  const ok = integrity?.integrity_check === 'ok';
  if (!ok) {
    throw new Error(`Backup integrity_check échoué: ${JSON.stringify(integrity)}`);
  }

  // Rotation.
  const files = fs
    .readdirSync(config.backupDir)
    .filter((f) => /^news-\d{8}-\d{6}\.db$/.test(f))
    .sort()
    .reverse();
  const toDelete = files.slice(keep);
  for (const file of toDelete) {
    fs.unlinkSync(path.join(config.backupDir, file));
  }

  return { path: outPath, kept: Math.max(0, files.length - toDelete.length) };
}

async function main(): Promise<void> {
  const keepArg = parseArg('keep');
  const keep = keepArg ? Number(keepArg) : 14;
  const db = getDb();
  const result = backupDatabase(db, { keep: Number.isFinite(keep) ? keep : 14 });
  logger.info({ backup: result.path }, 'Backup SQLite créé');
  console.log(`Backup créé: ${result.path}`);
  closeDb();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    logger.error({ err: error }, 'Échec backup');
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
