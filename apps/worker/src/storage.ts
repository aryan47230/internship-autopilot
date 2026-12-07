import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

export const storageRoot = () => resolve(process.env.STORAGE_DIR || './storage');

/** Returns a storage-relative path (what we save in the DB). */
export async function putFile(rel: string, data: Buffer | string): Promise<string> {
  const abs = join(storageRoot(), rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, data);
  return rel;
}
export const absPath = (rel: string) => join(storageRoot(), rel);
