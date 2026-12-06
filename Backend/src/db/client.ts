import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';

export type Db = Database.Database;

export function openDatabase(dbPath: string = config.dbPath): Db {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');

  logger.debug({ dbPath }, 'SQLite opened');
  return db;
}

let singleton: Db | null = null;

export function getDb(): Db {
  singleton ??= openDatabase();
  return singleton;
}

export function closeDb(): void {
  if (!singleton) return;
  singleton.close();
  singleton = null;
  logger.info('SQLite closed');
}
