/**
 * Company career pages via public ATS job-board APIs (spec 3.1, Tier 1).
 * These are the employers' own published, unauthenticated JSON feeds.
 *   Greenhouse: https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true
 *   Lever:      https://api.lever.co/v0/postings/{company}?mode=json
 *   Ashby:      https://api.ashbyhq.com/posting-api/job-board/{org}?includeCompensation=true
 */
import type { JobInput } from '@autopilot/core';

export type BoardAts = 'greenhouse' | 'lever' | 'ashby';

const UA = { 'user-agent': 'internship-autopilot/0.1 (personal job tracker)', accept: 'application/json' };

export function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}
export function htmlToText(html: string): string {
  return decodeEntities(decodeEntities(html)) // Greenhouse double-escapes content
    .replace(/<(br|\/p|\/li|\/h\d|\/div)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

/** Spec: filter titles matching /intern|co-?op/i and the target season. */
export function isTargetRole(title: string, opts: { titleRegex?: RegExp; season?: string } = {}): boolean {
  const re = opts.titleRegex ?? /\b(intern(ship)?|co-?op)\b/i;
  if (!re.test(title)) return false;
  if (/\b(international|internal)\b/i.test(title) && !/\bintern(ship)?\b/i.test(title.replace(/international|internal/gi, ''))) return false;
  if (opts.season) {
    // Reject titles that name a *different* year (e.g. "Summer 2026 Intern" when targeting 2027)
    const years = title.match(/\b20\d\d\b/g);
    if (years && !years.includes(opts.season)) return false;
  }
  return true;
}

function payFromText(text: string): string | null {
  const m = text.match(/\$\s?\d{2,3}(?:[.,]\d+)?\s?(?:-|–|to)\s?\$?\s?\d{2,3}(?:[.,]\d+)?\s?(?:\/|per\s)?\s?(?:hr|hour)\b|\$\s?\d{2,3}(?:\.\d+)?\s?(?:\/|per\s)\s?(?:hr|hour)\b/i);
  return m ? m[0].replace(/\s+/g, ' ') : null;
}

export function parseGreenhouse(json: any, board: string, company?: string): JobInput[] {
  return (json?.jobs ?? []).map((j: any) => {
    const jd = j.content ? htmlToText(j.content) : null;
    return {
      company: company ?? j.company_name ?? board,
      role: String(j.title ?? '').trim(),
      location: j.location?.name ?? null,
      apply_url: j.absolute_url ?? `https://job-boards.greenhouse.io/${board}/jobs/${j.id}`,
      jd_text: jd,
      pay: jd ? payFromText(jd) : null,
      source: 'greenhouse-api',
      date_posted: (j.first_published ?? j.updated_at ?? '').slice(0, 10) || null,
      is_closed: false,
      external_id: `greenhouse:${board}:${j.id}`,
    } satisfies JobInput;
  });
}

export function parseLever(json: any, board: string, company?: string): JobInput[] {
  return (Array.isArray(json) ? json : []).map((j: any) => {
    const lists = (j.lists ?? []).map((l: any) => `${l.text}\n${htmlToText(l.content ?? '')}`).join('\n\n');
    const jd = [j.descriptionPlain, lists, j.additionalPlain].filter(Boolean).join('\n\n') || null;
    const sr = j.salaryRange;
    const pay = sr?.min ? `$${sr.min}${sr.max ? `–$${sr.max}` : ''} ${sr.interval ?? ''}`.trim() : jd ? payFromText(jd) : null;
    return {
      company: company ?? board,
      role: String(j.text ?? '').trim(),
      location: (j.categories?.allLocations?.join('; ') || j.categories?.location) ?? null,
      apply_url: j.hostedUrl ?? `https://jobs.lever.co/${board}/${j.id}`,
      jd_text: jd,
      pay,
      source: 'lever-api',
      date_posted: j.createdAt ? new Date(j.createdAt).toISOString().slice(0, 10) : null,
      is_closed: false,
      external_id: `lever:${board}:${j.id}`,
    } satisfies JobInput;
  });
}

export function parseAshby(json: any, board: string, company?: string): JobInput[] {
  return (json?.jobs ?? []).filter((j: any) => j.isListed !== false).map((j: any) => {
    const locs = [j.location, ...(j.secondaryLocations ?? []).map((s: any) => s.location ?? s)].filter(Boolean);
    if (j.isRemote && !locs.some((l: string) => /remote/i.test(l))) locs.push('Remote');
    const jd = j.descriptionPlain ?? (j.descriptionHtml ? htmlToText(j.descriptionHtml) : null);
    return {
      company: company ?? board,
      role: String(j.title ?? '').trim(),
      location: locs.join('; ') || null,
      apply_url: j.jobUrl ?? `https://jobs.ashbyhq.com/${board}/${j.id}`,
      jd_text: jd,
      pay: j.compensation?.compensationTierSummary ?? (jd ? payFromText(jd) : null),
      source: 'ashby-api',
      date_posted: j.publishedAt ? String(j.publishedAt).slice(0, 10) : null,
      is_closed: false,
      external_id: `ashby:${board}:${j.id}`,
    } satisfies JobInput;
  });
}

export function boardApiUrl(ats: BoardAts, board: string): string {
  const b = encodeURIComponent(board);
  switch (ats) {
    case 'greenhouse': return `https://boards-api.greenhouse.io/v1/boards/${b}/jobs?content=true`;
    case 'lever': return `https://api.lever.co/v0/postings/${b}?mode=json`;
    case 'ashby': return `https://api.ashbyhq.com/posting-api/job-board/${b}?includeCompensation=true`;
  }
}

export async function fetchBoard(ats: BoardAts, board: string, company?: string, fetchImpl: typeof fetch = fetch): Promise<JobInput[]> {
  const res = await fetchImpl(boardApiUrl(ats, board), { headers: UA, signal: AbortSignal.timeout(20_000) });
  if (res.status === 404) throw new Error(`Board not found: ${ats}/${board}`);
  if (!res.ok) throw new Error(`${ats}/${board}: HTTP ${res.status}`);
  const json = await res.json();
  const parse = { greenhouse: parseGreenhouse, lever: parseLever, ashby: parseAshby }[ats];
  return parse(json, board, company);
}
