/**
 * Company boards from Common Crawl, a free public crawl of the web (a new one about once a month).
 * Its search server often times out, so this reads the same index straight from the published files: the
 * index is sorted, so a few small range requests find each job site's section. It finds companies, not new
 * jobs: a crawl is weeks old by the time it is published.
 */
import { gunzipSync } from 'node:zlib';
import { addBoards, utc, type Db } from '@autopilot/db';
import { boardsIn } from './lists.ts';
import { Lane, UA } from './http.ts';

const DATA = 'https://data.commoncrawl.org';
/** Hosts as the index writes them: reversed, so all pages of one site sit together. */
export const SITES = ['io,greenhouse,boards)/', 'io,greenhouse,job-boards)/', 'co,lever,jobs)/', 'com,ashbyhq,jobs)/'];

export type Range = (url: string, from: number, to: number) => Promise<Buffer>;
const lane = new Lane('commoncrawl', 3);
export const range: Range = async (url, from, to) => {
  for (let attempt = 1; ; attempt++) {
    await lane.turn();
    const res = await fetch(url, { headers: { 'user-agent': UA, range: `bytes=${from}-${to}` }, signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (res?.status === 206) return Buffer.from(await res.arrayBuffer());
    if (attempt === 4) throw new Error(`Common Crawl answered ${res ? `HTTP ${res.status}` : 'nothing'}`);
    lane.slowDown(res?.headers.get('retry-after') ?? '10');
  }
};

export interface Block { file: string; offset: number; length: number }

/** The index blocks that can hold keys starting with `prefix`, found by halving the sorted index. */
export async function blocksFor(prefix: string, idxUrl: string, size: number, read: Range = range): Promise<Block[]> {
  const CHUNK = 64 * 1024;
  let lo = 0, hi = size; // the first line with a key >= prefix starts after lo
  while (hi - lo > CHUNK) {
    const mid = Math.floor((lo + hi) / 2);
    const text = (await read(idxUrl, mid, Math.min(mid + 4096, size - 1))).toString('utf8');
    const line = text.slice(text.indexOf('\n') + 1);
    if (line && line < prefix) lo = mid; else hi = mid;
  }
  const blocks: Block[] = [];
  let before: Block | null = null;
  let carry = '';
  let started = lo === 0;
  for (let at = lo; at < size; at += CHUNK) {
    const text = carry + (await read(idxUrl, at, Math.min(at + CHUNK, size) - 1)).toString('utf8');
    const lines = text.split('\n');
    carry = lines.pop()!;
    if (!started) { lines.shift(); started = true; }
    for (const l of lines) {
      const [key, file, offset, length] = l.split('\t');
      const b = { file, offset: Number(offset), length: Number(length) };
      if (key < prefix) { before = b; continue; }
      if (!key.startsWith(prefix)) return before ? [before, ...blocks] : blocks;
      blocks.push(b);
    }
  }
  return before ? [before, ...blocks] : blocks;
}

/** Add every board found in the newest `crawls` crawls. Finished parts are remembered, so a stopped run picks up where it left off. */
export async function crawlBoards(db: Db, log: (m: string) => void, crawls = 1, stop = () => false): Promise<number> {
  const res = await fetch('https://index.commoncrawl.org/collinfo.json', { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Common Crawl answered HTTP ${res.status}`);
  const ids = ((await res.json()) as { id: string }[]).slice(0, crawls).map((c) => c.id).filter((id) => /^CC-MAIN-\d{4}-\d{2}$/.test(id));
  const done = db.prepare('select 1 from feeds where name = ? and last_read_at is not null');
  const finish = db.prepare('insert into feeds (name, first_read_at, last_read_at) values (?, ?, ?) on conflict (name) do update set last_read_at = excluded.last_read_at');
  let added = 0;
  for (const id of ids) {
    const dir = `${DATA}/cc-index/collections/${id}/indexes`;
    let size = 0;
    for (const site of SITES) {
      const name = `common crawl ${id} ${site}`;
      if (stop() || done.get(name)) continue;
      if (!size) {
        const head = await fetch(`${dir}/cluster.idx`, { method: 'HEAD', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30_000) });
        size = Number(head.headers.get('content-length'));
        if (!head.ok || !size) throw new Error(`Common Crawl index ${id} is not readable (HTTP ${head.status})`);
      }
      const blocks = await blocksFor(site, `${dir}/cluster.idx`, size);
      let here = 0;
      for (const b of blocks) {
        if (stop()) return added;
        if (!/^cdx-\d+\.gz$/.test(b.file)) throw new Error('Unexpected Common Crawl index format');
        const text = gunzipSync(await range(`${dir}/${b.file}`, b.offset, b.offset + b.length - 1)).toString('utf8');
        here += addBoards(db, boardsIn(text), 'common_crawl');
      }
      finish.run(name, utc(), utc());
      added += here;
      log(`Common Crawl ${id}, ${site.split(')')[0].split(',').reverse().join('.')}: ${here} new boards from ${blocks.length} index blocks`);
    }
  }
  return added;
}
