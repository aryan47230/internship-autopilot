import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { db, closeDb } from './db.ts';

const read = (f: string) => readFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), 'utf8');
const { rows } = await db().query(`select to_regclass('public.jobs') as t`);
if (rows[0].t) {
  console.log('Schema already applied (jobs table exists).');
} else {
  await db().query(read('schema.sql'));
  console.log('Schema applied.');
}
await db().query(read('upgrades.sql'));
console.log('Upgrades applied.');
await closeDb();
