import { detectPlatform } from '@autopilot/ats/platform';
import type { Db } from './index.ts';

export type BoardPlatform = 'greenhouse' | 'lever' | 'ashby';
export interface BoardRef { platform: BoardPlatform; slug: string; company?: string | null }
export interface Board extends BoardRef {
  site: string | null; found_via: string; active: number; tier: 'new' | 'hot' | 'quiet';
  first_polled_at: string | null; last_polled_at: string | null; last_match_at: string | null;
  etag: string | null; failures: number; last_error: string | null;
}

const SLUG = /^[\p{L}\p{N}][\p{L}\p{N} ._&'+-]{0,99}$/u;
/** Words that appear where a slug would, but are the platform's own pages. */
const NOT_A_BOARD = new Set(['embed', 'jobs', 'job', 'api', 'v1', 'robots.txt', 'favicon.ico', 'sitemap.xml', 'static', 'assets', 'users', '_next', 'cdn-cgi']);

/** Lever slugs are case-sensitive (palantir works, Palantir is a 404). The other two ignore case. */
export const normSlug = (platform: string, slug: string) => (platform === 'lever' ? slug.trim() : slug.trim().toLowerCase());
export const validSlug = (s: string) => SLUG.test(s) && !NOT_A_BOARD.has(s.toLowerCase());

/** Add boards we haven't seen. Returns how many were new. */
export function addBoards(db: Db, boards: Iterable<BoardRef>, foundVia: string): number {
  const insert = db.prepare('insert into boards (platform, slug, company, found_via) values (?, ?, ?, ?) on conflict do nothing');
  return db.transaction(() => {
    let added = 0;
    for (const b of boards) {
      const slug = normSlug(b.platform, b.slug);
      if (validSlug(slug)) added += insert.run(b.platform, slug, b.company ?? null, foundVia).changes;
    }
    return added;
  })();
}

export interface Posting { platform: string; board: string | null; external_id: string | null }

/** Which posting a link points to. The same job linked with different tracking or an /apply ending gives the same answer. */
export function postingOf(url: string): Posting {
  const none = { platform: 'other', board: null, external_id: null };
  try {
    const u = new URL(url);
    u.pathname = u.pathname.replace(/\/(apply|application|autofillWithResume|applyManually)(\/.*)?$/i, '');
    const t = detectPlatform(u.toString());
    if (t.platform === 'other') return none;
    return { platform: t.platform, board: t.board && normSlug(t.platform, decodeURIComponent(t.board)), external_id: t.jobId };
  } catch { return none; }
}

/** The board a link belongs to, for the three platforms with public feeds. */
export function boardOf(url: string): BoardRef | null {
  const p = postingOf(url);
  return p.board && ['greenhouse', 'lever', 'ashby'].includes(p.platform) && validSlug(p.board) ? { platform: p.platform as BoardPlatform, slug: p.board } : null;
}
