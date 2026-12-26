/** The app's SQLite database: one local file, opened with foreign keys on. */
import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Db = Database.Database;
export const SCHEMA_VERSION = 1;

const root = fileURLToPath(new URL('../../../', import.meta.url));
export const dbPath = () => resolve(root, process.env.AUTOPILOT_DB || 'storage/autopilot.db');

/** Open (and create, if new) the database. Pass ':memory:' for tests. */
export function openDb(path = dbPath()): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { timeout: 5000 });
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const version = db.pragma('user_version', { simple: true }) as number;
  if (version > SCHEMA_VERSION) { db.close(); throw new Error(`${path} was made by a newer version of the app`); }
  if (version === 0) {
    const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
    db.transaction(() => { db.exec(schema); db.pragma(`user_version = ${SCHEMA_VERSION}`); })();
  }
  return db;
}

/** SQLite's own time format, so stored times compare correctly with current_timestamp. */
export const utc = (d: Date | string | number = new Date()) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
export const fromUtc = (s: string) => new Date(`${s.replace(' ', 'T')}Z`);

export function getSetting<T>(db: Db, key: string, fallback: T): T {
  const row = db.prepare('select value from settings where key = ?').get(key) as { value: string } | undefined;
  return row ? JSON.parse(row.value) : fallback;
}
export function setSetting(db: Db, key: string, value: unknown) {
  db.prepare('insert into settings (key, value) values (?, ?) on conflict (key) do update set value = excluded.value').run(key, JSON.stringify(value));
}

export * from './jobs.ts';
export * from './boards.ts';
