import { readFileSync } from 'node:fs';
import pg from 'pg';

/** Fresh database per test file. Needs TEST_DATABASE_ADMIN_URL (a Postgres you can create DBs on). */
export async function freshDb(name: string): Promise<string> {
  const admin = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres@localhost:5433/postgres?host=/tmp';
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`drop database if exists ${name} with (force)`);
  await c.query(`create database ${name}`);
  await c.end();
  const url = admin.replace(/\/postgres(\?|$)/, `/${name}$1`);
  const d = new pg.Client({ connectionString: url });
  await d.connect();
  await d.query(readFileSync(new URL('../packages/core/schema.sql', import.meta.url), 'utf8'));
  await d.end();
  process.env.DATABASE_URL = url;
  return url;
}
export const hasDb = !process.env.SKIP_DB_TESTS;
