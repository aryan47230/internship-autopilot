/** The three public job feeds, read as cheaply as possible: titles first, descriptions only for internships. */
import type { BoardPlatform } from '@autopilot/db';
import { utc } from '@autopilot/db';
import { canonicalUrl } from '@autopilot/core';
import { parseAshby, parseGreenhouse, parseLever } from '../ingest/ats-boards.ts';

export interface Posting {
  external_id: string; role: string; meta: string; location: string | null; url: string;
  posted_at: string | null; company: string | null;
  /** Null when the feed's list leaves it out (Greenhouse) and it has to be fetched. */
  description: string | null;
}

const enc = encodeURIComponent;
export const listUrl = (p: BoardPlatform, slug: string, full = false): string => ({
  greenhouse: `https://boards-api.greenhouse.io/v1/boards/${enc(slug)}/jobs${full ? '?content=true' : ''}`,
  lever: `https://api.lever.co/v0/postings/${enc(slug)}?mode=json`,
  ashby: `https://api.ashbyhq.com/posting-api/job-board/${enc(slug)}`,
})[p];
export const jobUrl = (slug: string, id: string) => `https://boards-api.greenhouse.io/v1/boards/${enc(slug)}/jobs/${enc(id)}`;

const when = (v: unknown) => { const d = new Date(v as string); return v && !Number.isNaN(+d) ? utc(d) : null; };

/** Every posting id on the board, and full details only for the ones `wanted` picks by title and job type. */
export function readList(p: BoardPlatform, slug: string, json: any, wanted: (role: string, meta: string) => boolean): { ids: Set<string>; picked: Posting[] } {
  const raw: any[] = p === 'lever' ? json : json?.jobs;
  if (!Array.isArray(raw)) throw new Error('The feed did not return a list of jobs');
  const ids = new Set<string>();
  const picked: Posting[] = [];
  for (const j of raw) {
    if (!j?.id || (p === 'ashby' && j.isListed === false)) continue;
    const id = String(j.id);
    ids.add(id);
    const role = String((p === 'lever' ? j.text : j.title) ?? '').trim();
    const meta = String((p === 'lever' ? j.categories?.commitment : p === 'ashby' ? j.employmentType : '') ?? '');
    if (!role || !wanted(role, meta)) continue;
    picked.push(onePosting(p, slug, j, id, role, meta));
  }
  return { ids, picked };
}

export function onePosting(p: BoardPlatform, slug: string, j: any, id = String(j.id), role = String(j.title ?? '').trim(), meta = ''): Posting {
  const [d] = p === 'greenhouse' ? parseGreenhouse({ jobs: [j] }, slug) : p === 'lever' ? parseLever([j], slug) : parseAshby({ jobs: [j] }, slug);
  return {
    external_id: id, role, meta, location: d.location ?? null, url: canonicalUrl(d.apply_url!),
    posted_at: when(p === 'greenhouse' ? j.first_published : p === 'lever' ? j.createdAt : j.publishedAt),
    company: p === 'greenhouse' && j.company_name ? String(j.company_name).trim() : null,
    description: d.jd_text ?? null,
  };
}
