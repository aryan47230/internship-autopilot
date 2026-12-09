import 'server-only';
import { db } from './db';

export type DbProblem = { kind: 'down' | 'schema' | 'other'; detail: string };

/** Postgres error codes for "table/column doesn't exist": the database is older than the code. */
const SCHEMA_CODES = new Set(['42P01', '42703']);

/** Turns a database error into something you can act on, instead of Next's blank "This page couldn't load". */
export function explainDbError(e: any): DbProblem {
  const detail = String(e?.message ?? e).slice(0, 300);
  if (SCHEMA_CODES.has(e?.code)) return { kind: 'schema', detail };
  if (['ECONNREFUSED', 'ENOENT', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', '57P03', '3D000', '28P01'].includes(e?.code)
    || /timeout|connect|terminat|DATABASE_URL/i.test(detail)) return { kind: 'down', detail };
  return { kind: 'other', detail };
}

/** Runs the shell's queries; null when they all work. */
export async function checkDb<T>(load: () => Promise<T>): Promise<{ data: T; problem: null } | { data: null; problem: DbProblem }> {
  try { return { data: await load(), problem: null }; } catch (e: any) {
    console.error('Database problem:', e);
    return { data: null, problem: explainDbError(e) };
  }
}

export { db };
