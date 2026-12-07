import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { db, closeDb } from './db.ts';

const schema = readFileSync(fileURLToPath(new URL('../schema.sql', import.meta.url)), 'utf8');
const { rows } = await db().query(`select to_regclass('public.jobs') as t`);
if (rows[0].t) {
  console.log('Schema already applied (jobs table exists). Nothing to do.');
} else {
  await db().query(schema);
  console.log('Schema applied.');
}
await closeDb();
