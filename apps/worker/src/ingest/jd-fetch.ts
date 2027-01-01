/**
 * Job descriptions for jobs that came from the GitHub lists without one.
 *
 * The vanshb03 / SimplifyJobs lists only carry company, title, location and a link, and their
 * sponsorship markers miss most postings (SimplifyJobs marks almost everything "Other"). The JD
 * usually says it plainly ("We are unable to sponsor...", "Must be a U.S. Person..."), so we read
 * it from the employer's own public job feed:
 *   Greenhouse  boards-api.greenhouse.io/v1/boards/{board}/jobs/{id}
 *   Lever       api.lever.co/v0/postings/{company}/{id}
 *   Ashby       api.ashbyhq.com/posting-api/job-board/{org} (one call per org, cached per run)
 *   Workday     {tenant}.wdN.myworkdayjobs.com/wday/cxs/{tenant}/{site}/job/...
 *   anything else: the page's schema.org JobPosting (JSON-LD), else its visible text.
 */
import { boardFromUrl, db } from '@autopilot/core';
import { htmlToText } from './ats-boards.ts';

const UA = { 'user-agent': 'Mozilla/5.0 (compatible; internship-autopilot/0.1; personal job tracker)', accept: 'application/json, text/html;q=0.9' };
const MAX = 20_000;

/** "2026-12-05", "Dec 5, 2026", "5 Dec 2026" or "12/5/26" (US order) as YYYY-MM-DD. */
export function isoDay(s: string): string | null {
  const t = s.trim(), iso = t.match(/^(20\d\d)-(\d\d)-(\d\d)/);
  const us = t.match(/^(\d{1,2})[/.](\d{1,2})[/.](20)?(\d\d)\b/);
  const word = t.match(/^(?:[A-Za-z]{3,9},?\s+)?([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d\d)/) ?? t.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s,-]+(20\d\d)/);
  let y = 0, m = 0, d = 0;
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (us) { [y, m, d] = [2000 + Number(us[4]), Number(us[1]), Number(us[2])]; if (m > 12) [m, d] = [d, m]; }
  else if (word) {
    const [mon, day] = /^\d/.test(word[1]) ? [word[2], word[1]] : [word[1], word[2]];
    [y, m, d] = [Number(word[3]), ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(mon.slice(0, 3).toLowerCase()) + 1, Number(day)];
  }
  const at = new Date(Date.UTC(y, m - 1, d));
  return y && m && d && at.getUTCMonth() === m - 1 && at.getUTCDate() === d ? at.toISOString().slice(0, 10) : null;
}

/**
 * The employer's own posting date from a job page: JSON-LD datePosted, SuccessFactors' date field, or a
 * "Posting Start Date" label. The earliest wins, because reposts tend to refresh only some of them.
 */
export function datesFromHtml(html: string): string | null {
  const found = [...html.matchAll(/"datePosted"\s*:\s*"([^"]+)"/gi)].map((m) => m[1]);
  const text = (s: string) => htmlToText(s).replace(/\s+/g, ' ').trim();
  for (const m of html.matchAll(/data-careersite-propertyid=["']date["'][^>]*>([\s\S]{0,300}?)<\/span>/gi)) found.push(text(m[1]));
  for (const m of html.matchAll(/Posting Start Date\s*:?([\s\S]{0,300})/gi)) found.push(text(m[1]).replace(/^[^0-9A-Za-z]+/, ''));
  return found.map(isoDay).filter((d): d is string => !!d).sort()[0] ?? null;
}

/** Where to read a posting's description, or null when the URL isn't a posting we know how to read. */
export function jdSource(url: string): { kind: 'json' | 'html'; url: string; pick: (body: any) => string | null } | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  const board = boardFromUrl(url);

  if (board?.ats === 'greenhouse' || u.searchParams.get('gh_jid')) {
    const id = u.searchParams.get('gh_jid') ?? u.searchParams.get('token') ?? parts[parts.indexOf('jobs') + 1];
    const b = board?.board ?? u.searchParams.get('for');
    if (b && id && /^\d+$/.test(id)) {
      return { kind: 'json', url: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(b)}/jobs/${id}`, pick: (j) => (j?.content ? htmlToText(j.content) : null) };
    }
  }
  if (board?.ats === 'lever' && parts[1]) {
    const api = host.includes('.eu.') ? 'api.eu.lever.co' : 'api.lever.co';
    return {
      kind: 'json', url: `https://${api}/v0/postings/${encodeURIComponent(board.board)}/${parts[1]}?mode=json`,
      pick: (j) => [j?.descriptionPlain, ...(j?.lists ?? []).map((l: any) => `${l.text}\n${htmlToText(l.content ?? '')}`), j?.additionalPlain].filter(Boolean).join('\n\n') || null,
    };
  }
  if (board?.ats === 'ashby' && parts[1]) {
    const id = parts[1];
    return {
      kind: 'json', url: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board.board)}`,
      pick: (j) => {
        const job = (j?.jobs ?? []).find((x: any) => x.id === id);
        return job ? (job.descriptionPlain ?? (job.descriptionHtml ? htmlToText(job.descriptionHtml) : null)) : null;
      },
    };
  }
  if (host.endsWith('.myworkdayjobs.com')) {
    // /{locale?}/{site}/job/{location}/{title_id}  →  /wday/cxs/{tenant}/{site}/job/{location}/{title_id}
    const j = parts.indexOf('job');
    const site = j > 0 ? parts[j - 1] : null;
    if (site && parts.length > j + 1) {
      const tenant = host.split('.')[0];
      return {
        kind: 'json', url: `https://${host}/wday/cxs/${tenant}/${site}/${parts.slice(j).join('/')}`,
        pick: (b) => (b?.jobPostingInfo?.jobDescription ? htmlToText(b.jobPostingInfo.jobDescription) : null),
      };
    }
  }
  if (host === 'jobright.ai') return { kind: 'html', url, pick: jobrightJd };
  return { kind: 'html', url, pick: (html: string) => jdFromHtml(html) };
}

/**
 * jobright.ai (where intern-list.com's rows lead) adds its own notes about the company below each posting, such as
 * past H-1B numbers. Those say nothing about this job, so they are cut off.
 */
export function jobrightJd(html: string): string | null {
  const text = jdFromHtml(html)?.split(/\n?\s*(?:Company Overview|Company H1B Sponsorship)\b/)[0].trim();
  if (!text) return null;
  const notes = [/"isCitizenOnly":true/.test(html) && 'U.S. citizens only, according to Jobright.', /"isClearanceRequired":true/.test(html) && 'Security clearance required, according to Jobright.'].filter(Boolean);
  return [text, ...notes].join('\n\n');
}

/** The description from a posting page: schema.org JobPosting if present, else the page text. */
export function jdFromHtml(html: string): string | null {
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      // Many career sites put raw newlines inside the JSON strings, which JSON.parse rejects.
      const data = JSON.parse(m[1].trim().replace(/[\u0000-\u001f]+/g, ' '));
      const items = (Array.isArray(data) ? data : data?.['@graph'] ?? [data]) as any[];
      const post = items.find((x) => x && /JobPosting/i.test(String(x['@type'])));
      if (post?.description) return htmlToText(String(post.description));
    } catch { /* next block */ }
  }
  const body = html.replace(/<(script|style|noscript|svg|nav|header|footer)[\s\S]*?<\/\1>/gi, ' ');
  const text = htmlToText(body);
  return text.length > 300 ? text : null; // a JS-only page has almost no text
}

export async function fetchJd(url: string, fetchImpl: typeof fetch = fetch, cache = new Map<string, Promise<any>>()): Promise<string | null> {
  const src = jdSource(url);
  if (!src) return null;
  let p = cache.get(src.url);
  if (!p) {
    p = (async () => {
      const res = await fetchImpl(src.url, { headers: UA, signal: AbortSignal.timeout(15_000), redirect: 'follow' });
      if (!res.ok) return null;
      return src.kind === 'json' ? res.json() : res.text();
    })().catch(() => null);
    cache.set(src.url, p);
  }
  const body = await p;
  if (body == null) return null;
  try { return src.pick(body)?.slice(0, MAX) ?? null; } catch { return null; }
}

/**
 * Fill in jd_text for open jobs that don't have one yet (newest first). Each job is tried once;
 * jd_fetched_at records the attempt so a page we can't read isn't fetched on every scan.
 */
export async function fillMissingJds(opts: { limit?: number; concurrency?: number; fetchImpl?: typeof fetch } = {}): Promise<{ tried: number; filled: number }> {
  const { rows } = await db().query(
    `select id, apply_url from jobs
      where not is_closed and apply_url is not null and coalesce(jd_text, '') = '' and jd_fetched_at is null
      order by coalesce(date_posted, first_seen_anywhere::date) desc nulls last limit $1`, [opts.limit ?? 400]);
  const cache = new Map<string, Promise<any>>();
  let filled = 0, next = 0;
  const work = async () => {
    while (next < rows.length) {
      const r = rows[next++];
      const jd = await fetchJd(r.apply_url, opts.fetchImpl, cache).catch(() => null);
      await db().query(`update jobs set jd_fetched_at = now(), jd_text = coalesce(nullif(jd_text, ''), $2) where id = $1`, [r.id, jd]);
      if (jd) filled++;
      await new Promise((ok) => setTimeout(ok, 150)); // be polite
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 4, rows.length) }, work));
  return { tried: rows.length, filled };
}
