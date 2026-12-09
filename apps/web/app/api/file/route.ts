import { readFile } from 'node:fs/promises';
import { join, normalize, resolve, sep } from 'node:path';
import { isAuthed } from '@/lib/auth';

const TYPES: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', tex: 'text/plain; charset=utf-8', txt: 'text/plain; charset=utf-8', zip: 'application/zip' };

/** Serves resumes + screenshots from STORAGE_DIR to the signed-in user only. */
export async function GET(req: Request) {
  if (!(await isAuthed())) return new Response('Unauthorized', { status: 401 });
  const rel = new URL(req.url).searchParams.get('path') ?? '';
  const root = resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR || './storage');
  const abs = resolve(/*turbopackIgnore: true*/ join(root, normalize(rel)));
  if (!abs.startsWith(root + sep)) return new Response('Bad path', { status: 400 });
  try {
    const buf = await readFile(abs);
    return new Response(new Uint8Array(buf), { headers: { 'content-type': TYPES[abs.split('.').pop() ?? ''] ?? 'application/octet-stream', 'cache-control': 'private, max-age=3600' } });
  } catch { return new Response('Not found', { status: 404 }); }
}
