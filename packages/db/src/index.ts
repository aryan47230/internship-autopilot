/** The app's SQLite database: one local file, opened with foreign keys on. */
import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Db = Database.Database;
export const SCHEMA_VERSION = 4;
/** A repost moves posted_at forward, so the database itself keeps the earliest date it was ever given. */
const FIRST_POSTED = `create trigger first_posted_insert after insert on jobs when new.posted_at is not null
  begin update jobs set first_posted_at = min(new.posted_at, coalesce(new.first_posted_at, new.posted_at)) where id = new.id; end;
  create trigger first_posted_update after update of posted_at on jobs when new.posted_at is not null
  begin update jobs set first_posted_at = min(new.posted_at, coalesce(new.first_posted_at, new.posted_at), coalesce(old.posted_at, new.posted_at)) where id = new.id; end;`;
/** What to run on a database made by an older version. MIGRATIONS[n] takes version n to n + 1. */
const MIGRATIONS: Record<number, string> = {
  1: `create table triage (
    job_id integer primary key references jobs(id) on delete cascade,
    state text not null check (state in ('saved','skipped')),
    at text not null default current_timestamp
  );`,
  2: `alter table jobs add column first_posted_at text;
  alter table jobs add column page_read_at text;
  update jobs set first_posted_at = posted_at;
  ${FIRST_POSTED}`,
  // Descriptions used to be cut at 20,000 letters, which can lose a visa limit at the end. Read those again in full.
  3: `alter table jobs add column alert_waiting integer not null default 0;
  update jobs set description = null, page_read_at = null where length(description) between 19900 and 20000;`,
};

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
  // The version is read again inside the lock, in case the checker and the dashboard start together.
  db.transaction(() => {
    for (let v = db.pragma('user_version', { simple: true }) as number; v < SCHEMA_VERSION; v++) { db.exec(MIGRATIONS[v]); db.pragma(`user_version = ${v + 1}`); }
  }).immediate();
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
