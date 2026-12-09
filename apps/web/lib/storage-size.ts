import 'server-only';
import { readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/** Bytes used under STORAGE_DIR/<rel>, or 0 when it doesn't exist. */
export async function dirSize(rel: string): Promise<number> {
  const walk = async (p: string): Promise<number> => {
    const s = await stat(p).catch(() => null);
    if (!s) return 0;
    if (!s.isDirectory()) return s.size;
    let n = 0;
    for (const e of await readdir(p)) n += await walk(join(p, e));
    return n;
  };
  return walk(resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR || './storage', rel));
}

export const mb = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`);
