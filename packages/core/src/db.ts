import pg from 'pg';

let pool: pg.Pool | null = null;

export function db(): pg.Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set (see .env.example)');
    pool = new pg.Pool({
      connectionString: url,
      max: Number(process.env.PG_POOL_MAX ?? 5),
      connectionTimeoutMillis: 8000, // fail fast (and show why) when the database isn't up
      ssl: /supabase\.(co|com)/.test(url) ? { rejectUnauthorized: false } : undefined,
    });
  }
  return pool;
}

/**
 * Run `fn` in a transaction with `autopilot.actor` set, so the status trigger
 * records who changed the status (user | apply_engine | inbox | system).
 */
export async function tx<T>(actor: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db().connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('autopilot.actor', $1, true)`, [actor]);
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function closeDb() {
  await pool?.end();
  pool = null;
}
