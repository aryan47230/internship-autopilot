/**
 * When a posting really went up, and what its application form asks, read from the employer's own system.
 *
 * The GitHub lists stamp a job with the day *they* added it, so an old posting that was re-listed looks new
 * (Design Ready Controls: on LinkedIn Dec 18, on the lists Dec 26). The employer's system knows better:
 *   Greenhouse      boards-api .../jobs/{id}?questions=true   first_published (+ the form's questions)
 *   Lever           api.lever.co/v0/postings/{co}/{id}         createdAt
 *   Ashby           api.ashbyhq.com/posting-api/job-board/{org} publishedAt
 *   Workday         /wday/cxs/{tenant}/{site}/job/...          startDate (resets on a repost; the lists catch those)
 *   SuccessFactors  career-site job page                       the "Date" field (keeps the original date)
 *   anything else   schema.org JobPosting datePosted
 * The result goes to jobs.posting_meta; curation.ts takes the earliest of every date it has.
 */
import { boardFromUrl, db, type PostingMeta } from '@autopilot/core';

const UA = { 'user-agent': 'Mozilla/5.0 (compatible; internship-autopilot/0.1; personal job tracker)', accept: 'application/json, text/html;q=0.9' };

type Source = { kind: 'json' | 'html'; url: string; pick: (body: any) => PostingMeta | null };

export function postingMetaSource(url: string): Source | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  const board = boardFromUrl(url);

  if (board?.ats === 'greenhouse' || u.searchParams.get('gh_jid')) {
    const id = u.searchParams.get('gh_jid') ?? u.searchParams.get('token') ?? parts[parts.indexOf('jobs') + 1];
    const b = board?.board ?? u.searchParams.get('for');
    if (b && id && /^\d+$/.test(id)) {
      return {
        kind: 'json', url: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(b)}/jobs/${id}?questions=true`,
        pick: (j) => j ? {
          posted_at: j.first_published ?? j.updated_at ?? null, posted_from: j.first_published ? 'greenhouse first_published' : 'greenhouse updated_at',
          questions: (j.questions ?? []).map((q: any) => String(q?.label ?? '')).filter(Boolean),
        } : null,
      };
    }
  }
  if (board?.ats === 'lever' && parts[1]) {
    const api = host.includes('.eu.') ? 'api.eu.lever.co' : 'api.lever.co';
    return {
      kind: 'json', url: `https://${api}/v0/postings/${encodeURIComponent(board.board)}/${parts[1]}?mode=json`,
      pick: (j) => (j?.createdAt ? { posted_at: new Date(j.createdAt).toISOString(), posted_from: 'lever createdAt' } : null),
    };
  }
  if (board?.ats === 'ashby' && parts[1]) {
    const id = parts[1];
    return {
      kind: 'json', url: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board.board)}`,
      pick: (j) => {
        const job = (j?.jobs ?? []).find((x: any) => x.id === id);
        return job?.publishedAt ? { posted_at: job.publishedAt, posted_from: 'ashby publishedAt' } : null;
      },
    };
  }
  if (host.endsWith('.myworkdayjobs.com') || host.endsWith('.myworkdaysite.com')) {
    const j = parts.indexOf('job');
    const site = j > 0 ? parts[j - 1] : null;
    if (site && parts.length > j + 1) {
      const tenant = host.endsWith('.myworkdaysite.com') ? parts[parts.indexOf('recruiting') + 1] : host.split('.')[0];
      return {
        kind: 'json', url: `https://${host}/wday/cxs/${tenant}/${site}/${parts.slice(j).join('/')}`,
        pick: (b) => (b?.jobPostingInfo?.startDate ? { posted_at: b.jobPostingInfo.startDate, posted_from: 'workday startDate' } : null),
      };
    }
  }
  return { kind: 'html', url, pick: (html: string) => postingMetaFromHtml(html) };
}

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** "Dec 21, 2026", "12/7/26", "2026-12-22" → ISO date. */
export function parseLooseDate(s: string): string | null {
  const t = s.trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) { const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]); return new Date(Date.UTC(y, Number(m[1]) - 1, Number(m[2]))).toISOString().slice(0, 10); }
  m = t.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m && MONTHS[m[1].toLowerCase()] != null) return new Date(Date.UTC(Number(m[3]), MONTHS[m[1].toLowerCase()], Number(m[2]))).toISOString().slice(0, 10);
  return null;
}

/** SuccessFactors career sites, BMW-style "Posting Start Date", or JSON-LD datePosted. */
export function postingMetaFromHtml(html: string): PostingMeta | null {
  const sf = html.match(/data-careersite-propertyid="date"[^>]*>\s*([^<]+)</i);
  if (sf) { const d = parseLooseDate(sf[1]); if (d) return { posted_at: d, posted_from: 'career site date' }; }
  const start = html.replace(/<[^>]+>/g, ' ').match(/Posting Start Date:?\s*([0-9/]+|[A-Za-z]{3,9}\.? \d{1,2},? \d{4})/i);
  if (start) { const d = parseLooseDate(start[1]); if (d) return { posted_at: d, posted_from: 'posting start date' }; }
  const ld = html.match(/"datePosted"\s*:\s*"([^"]+)"/);
  if (ld) { const d = parseLooseDate(ld[1]); if (d) return { posted_at: d, posted_from: 'schema.org datePosted' }; }
  return null;
}

export async function fetchPostingMeta(url: string, fetchImpl: typeof fetch = fetch, cache = new Map<string, Promise<any>>()): Promise<PostingMeta | null> {
  const src = postingMetaSource(url);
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
  try { return src.pick(body); } catch { return null; }
}

/**
 * Read posting dates (and form questions) for open jobs first seen in the last `days` days that haven't
 * been checked in the last day. Newest first.
 */
export async function refreshPostingMeta(opts: { days?: number; limit?: number; concurrency?: number; fetchImpl?: typeof fetch } = {}): Promise<{ tried: number; dated: number }> {
  const { rows } = await db().query(
    `select id, apply_url from jobs
      where not is_closed and apply_url is not null
        and first_seen_anywhere > now() - ($1 || ' days')::interval
        and (posting_checked_at is null or posting_checked_at < now() - interval '1 day')
      order by first_seen_anywhere desc limit $2`, [opts.days ?? 21, opts.limit ?? 500]);
  const cache = new Map<string, Promise<any>>();
  let dated = 0, next = 0;
  const work = async () => {
    while (next < rows.length) {
      const r = rows[next++];
      const meta = await fetchPostingMeta(r.apply_url, opts.fetchImpl, cache).catch(() => null);
      await db().query(`update jobs set posting_checked_at = now(), posting_meta = coalesce($2::jsonb, posting_meta) where id = $1`,
        [r.id, meta ? JSON.stringify(meta) : null]);
      if (meta?.posted_at) dated++;
      await new Promise((ok) => setTimeout(ok, 150));
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 4, rows.length) }, work));
  return { tried: rows.length, dated };
}
