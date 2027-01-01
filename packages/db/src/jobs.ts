import { utc, type Db } from './index.ts';

/** Where a job was seen. Used to measure which source finds jobs first. */
export type Source = 'ats_direct' | 'github_intern' | 'github_newgrad_filtered' | 'intern_list' | 'manual';
export type Sponsorship = 'offers' | 'refuses' | 'citizens_only' | 'clearance' | 'unknown';

export interface FoundJob {
  company: string; role: string; location?: string | null; terms?: string[] | null;
  apply_url: string; platform: string; board?: string | null; external_id?: string | null;
  description?: string | null; sponsorship?: Sponsorship; sponsorship_quote?: string | null;
  hidden_reason?: string | null; posted_at?: string | null; source: Source;
}

const FIND_ID = 'select id from jobs where platform = ? and board = ? and external_id = ?';

export function findJob(db: Db, j: Pick<FoundJob, 'platform' | 'board' | 'external_id' | 'apply_url'>): number | null {
  const row = (j.board && j.external_id ? db.prepare(FIND_ID).get(j.platform, j.board, j.external_id) : undefined)
    ?? db.prepare('select id from jobs where apply_url = ?').get(j.apply_url);
  return (row as { id: number } | undefined)?.id ?? null;
}

// ---- Lists that link to their own page instead of the employer's
/** Rows from such a list. The employer's own link replaces this one as soon as another source has it. */
const INDIRECT = 'https://jobright.ai/';
const words = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9+#]+/g, ' ').trim();
const companyOf = (s: string) => words(s.replace(/\b(inc|llc|ltd|corp|corporation|co|company|technologies|technology)\b\.?/gi, ' '));
const roleOf = (s: string) => words(s.replace(/\b(spring|summer|fall|autumn|winter|20\d\d|internships?|interns?)\b/gi, ' ')).split(' ').sort().join(' ');
const termOf = (s: string) => [s.match(/\b(spring|summer|fall|autumn|winter)\b/i)?.[0].toLowerCase(), s.match(/\b20\d\d\b/)?.[0]];
const cities = (l: string | null | undefined) => (l ?? '').split(/[;|\n]/).map((c) => words(c.split(',')[0])).filter((c) => c && !/^(united states|usa?|remote)$/.test(c));

type Named = Pick<FoundJob, 'company' | 'role' | 'location'>;
/** The same opening, told by company, title and city. Two that name different terms are two openings. */
export function sameOpening(a: Named, b: Named): boolean {
  const x = companyOf(a.company), y = companyOf(b.company);
  if (!x || !y || !(x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `)) || roleOf(a.role) !== roleOf(b.role)) return false;
  const s = termOf(a.role), t = termOf(b.role);
  if (s.some((v, i) => v && t[i] && v !== t[i])) return false;
  const p = cities(a.location), q = cities(b.location);
  return !p.length || !q.length || p.some((c) => q.includes(c));
}
/** An open job from a better source for this row of an indirect list. */
export function findDirect(db: Db, j: Named): number | null {
  const near = db.prepare(`select id, company, role, location from jobs where closed_at is null and lower(substr(company, 1, 3)) = ? and apply_url not like '${INDIRECT}%'`)
    .all(j.company.slice(0, 3).toLowerCase()) as (Named & { id: number })[];
  return near.find((o) => sameOpening(o, j))?.id ?? null;
}
function findIndirect(db: Db, j: Named): number | null {
  const rows = db.prepare(`select id, company, role, location from jobs where closed_at is null and apply_url like '${INDIRECT}%'`).all() as (Named & { id: number })[];
  return rows.find((o) => sameOpening(o, j))?.id ?? null;
}
export function saveSighting(db: Db, id: number, source: Source, now = new Date()) {
  db.prepare('insert into job_sightings (job_id, source, seen_at) values (?, ?, ?) on conflict do nothing').run(id, source, utc(now));
}

/**
 * Save one sighting. The same posting from several sources is one job with several sightings.
 * The employer's own feed is the authority: it corrects the details and reopens a closed job.
 */
export function saveJob(db: Db, j: FoundJob, now = new Date()): { id: number; isNew: boolean } {
  if (!/^https?:\/\//.test(j.apply_url)) throw new Error(`Not a web link: ${j.apply_url}`);
  const at = utc(now);
  return db.transaction(() => {
    let id = findJob(db, j);
    const isNew = id === null;
    if (id === null && !j.apply_url.startsWith(INDIRECT) && (id = findIndirect(db, j)) !== null) {
      db.prepare('update jobs set apply_url = ?, platform = ?, board = ?, external_id = ?, description = coalesce(?, description), page_read_at = null, hidden_reason = ? where id = ?')
        .run(j.apply_url, j.platform, j.board ?? null, j.external_id ?? null, j.description ?? null, j.hidden_reason ?? null, id);
    }
    if (id === null) {
      id = Number(db.prepare(`insert into jobs (company, role, location, terms, apply_url, platform, board, external_id, description,
          sponsorship, sponsorship_quote, hidden_reason, posted_at, found_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(j.company, j.role, j.location ?? null, j.terms?.length ? JSON.stringify(j.terms) : null, j.apply_url, j.platform,
          j.board ?? null, j.external_id ?? null, j.description ?? null, j.sponsorship ?? 'unknown', j.sponsorship_quote ?? null,
          j.hidden_reason ?? null, j.posted_at ?? null, at).lastInsertRowid);
    } else if (j.source === 'ats_direct') {
      db.prepare(`update jobs set role = ?, location = coalesce(?, location), platform = ?, board = ?, external_id = ?,
          description = coalesce(?, description), sponsorship = case when ? = 'unknown' then sponsorship else ? end,
          sponsorship_quote = coalesce(?, sponsorship_quote), hidden_reason = ?, posted_at = coalesce(?, posted_at), closed_at = null where id = ?`)
        .run(j.role, j.location ?? null, j.platform, j.board ?? null, j.external_id ?? null, j.description ?? null,
          j.sponsorship ?? 'unknown', j.sponsorship ?? 'unknown', j.sponsorship_quote ?? null, j.hidden_reason ?? null, j.posted_at ?? null, id);
    }
    if (!isNew && j.source !== 'ats_direct' && j.posted_at) { // a list's date never replaces the employer's, but an earlier one shows a repost
      db.prepare('update jobs set first_posted_at = min(?, coalesce(first_posted_at, ?)) where id = ?').run(j.posted_at, j.posted_at, id);
    }
    saveSighting(db, id, j.source, now);
    return { id, isNew };
  })();
}

/** Close this board's open jobs that its own feed no longer lists. Returns how many. */
export function closeGone(db: Db, platform: string, board: string, liveIds: Set<string>, now = new Date()): number {
  const open = db.prepare('select id, external_id from jobs where platform = ? and board = ? and closed_at is null and external_id is not null')
    .all(platform, board) as { id: number; external_id: string }[];
  const close = db.prepare('update jobs set closed_at = ? where id = ?');
  const gone = open.filter((j) => !liveIds.has(j.external_id));
  db.transaction(() => { for (const j of gone) close.run(utc(now), j.id); })();
  return gone.length;
}

/** Which source saw each job first, counting only jobs found after `since` (the first full read finds everything at once). */
export function sourceRace(db: Db, since: string): { source: string; first: number; total: number }[] {
  return db.prepare(`
    with s as (select s.*, min(seen_at) over (partition by job_id) as earliest from job_sightings s join jobs j on j.id = s.job_id where j.found_at > ?)
    select source, sum(seen_at = earliest) as first, count(*) as total from s group by source order by first desc`).all(since) as any;
}
