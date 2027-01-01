/**
 * The fast loop. Every known board is asked "anything new?" on a schedule: hot boards (ones with a role
 * you'd want) every minute, the rest every 15 minutes. Most answers are an empty "not changed".
 */
import { closeGone, fromUtc, saveJob, utc, type Board, type BoardPlatform, type Db } from '@autopilot/db';
import { isInternRole, judge, type Rules } from './filter.ts';
import { jobUrl, listUrl, onePosting, readList, type Posting } from './feeds.ts';
import { get, Lane, sleep, type Get } from './http.ts';
import { queueAlert } from './alerts.ts';

export const HOT_SECONDS = 60;
export const QUIET_SECONDS = 15 * 60;
/** On a board's very first read everything looks new, so only jobs published this recently count. */
export const FRESH_HOURS = 3;
const GONE_RECHECK_DAYS = 7;
const HOT_FOR_DAYS = 60;

export interface PollResult { status: number; matches: number; alerts: number; closed: number }

export async function pollBoard(db: Db, b: Board, rules: Rules, lane?: Lane, fetcher: Get = get, now = () => new Date()): Promise<PollResult> {
  const first = !b.first_polled_at;
  const res = await fetcher(listUrl(b.platform, b.slug), { etag: b.etag, lane });
  const stamp = (set: string, ...args: unknown[]) =>
    db.prepare(`update boards set last_polled_at = ?, ${set} where platform = ? and slug = ?`).run(utc(now()), ...args, b.platform, b.slug);
  const out: PollResult = { status: res.status, matches: 0, alerts: 0, closed: 0 };
  if (res.status === 304) { stamp('failures = 0, last_error = null, active = 1'); return out; }
  if (res.status === 404 || res.status === 410) {
    // A board that never answered is not a board. One that used to gets two more chances.
    const failures = b.failures + 1;
    stamp('failures = ?, active = ?, last_error = ?', failures, first || failures >= 3 ? 0 : 1, 'No such board');
    return out;
  }
  if (res.status !== 200) { stamp('failures = failures + 1, last_error = ?', `HTTP ${res.status}`); return out; }

  const { ids, picked } = readList(b.platform, b.slug, JSON.parse(res.text), isInternRole);
  await addDescriptions(db, b, picked, lane, fetcher);
  let site: string | null = null;
  db.transaction(() => {
    for (const p of picked) {
      const host = new URL(p.url).hostname.replace(/^www\./, '');
      if (b.platform === 'greenhouse' && !host.endsWith('greenhouse.io')) site = host;
      const v = judge({ company: b.company ?? p.company ?? b.slug, role: p.role, meta: p.meta, location: p.location, description: p.description }, rules);
      const { id, isNew } = saveJob(db, {
        company: b.company ?? p.company ?? b.slug, role: p.role, location: p.location, terms: v.terms, apply_url: p.url, platform: b.platform, board: b.slug,
        external_id: p.external_id, description: p.description, sponsorship: v.sponsorship, sponsorship_quote: v.quote, hidden_reason: v.hidden, posted_at: p.posted_at, source: 'ats_direct',
      }, now());
      if (v.hidden) continue;
      out.matches++;
      const fresh = !first || (p.posted_at !== null && +now() - +fromUtc(p.posted_at) < FRESH_HOURS * 3_600_000);
      if (isNew && fresh && queueAlert(db, id, v.track, now())) out.alerts++;
    }
    out.closed = closeGone(db, b.platform, b.slug, ids, now());
    const hot = db.prepare(`select max(coalesce(posted_at, found_at)) as at from jobs where platform = ? and board = ? and hidden_reason is null and (closed_at is null or found_at > ?)`)
      .get(b.platform, b.slug, utc(+now() - HOT_FOR_DAYS * 86_400_000)) as { at: string | null };
    stamp(`etag = ?, failures = 0, last_error = null, active = 1, tier = ?, last_match_at = ?, first_polled_at = coalesce(first_polled_at, ?), site = coalesce(?, site), company = coalesce(company, ?)`,
      res.etag, hot.at ? 'hot' : 'quiet', hot.at, utc(now()), site, picked.find((p) => p.company)?.company ?? null);
  })();
  return out;
}

/** Greenhouse lists leave descriptions out. Fetch them for internships we don't have yet, before judging them. */
async function addDescriptions(db: Db, b: Board, picked: Posting[], lane: Lane | undefined, fetcher: Get) {
  const saved = db.prepare('select description from jobs where platform = ? and board = ? and external_id = ?');
  const missing = picked.filter((p) => {
    p.description ??= (saved.get(b.platform, b.slug, p.external_id) as { description: string | null } | undefined)?.description ?? null;
    return !p.description;
  });
  if (b.platform !== 'greenhouse' || !missing.length) return;
  if (missing.length > 3) {
    const all = await fetcher(listUrl('greenhouse', b.slug, true), { lane, timeout: 60_000 });
    if (all.status !== 200) throw new Error(`HTTP ${all.status} reading descriptions`);
    const text = new Map(readList('greenhouse', b.slug, JSON.parse(all.text), isInternRole).picked.map((p) => [p.external_id, p.description]));
    for (const p of missing) p.description = text.get(p.external_id) ?? null;
    return;
  }
  for (const p of missing) {
    const one = await fetcher(jobUrl(b.slug, p.external_id), { lane });
    if (one.status === 200) p.description = onePosting('greenhouse', b.slug, JSON.parse(one.text)).description;
    else if (one.status !== 404) throw new Error(`HTTP ${one.status} reading a description`);
  }
}

/** The most overdue board, minute-by-minute ones first. */
export function nextBoard(db: Db, platform: BoardPlatform, busy: Set<string>, now = new Date()): Board | null {
  const rows = db.prepare(`select * from boards where platform = @p and (
      (active = 1 and (last_polled_at is null or (tier = 'hot' and failures < 3 and last_polled_at <= @hot) or last_polled_at <= @quiet))
      or (active = 0 and last_polled_at <= @gone))
    order by case when tier = 'hot' and active = 1 then 0 when last_polled_at is null then 1 else 2 end, last_polled_at limit 20`)
    .all({ p: platform, hot: utc(+now - HOT_SECONDS * 1000), quiet: utc(+now - QUIET_SECONDS * 1000), gone: utc(+now - GONE_RECHECK_DAYS * 86_400_000) }) as Board[];
  return rows.find((b) => !busy.has(b.slug)) ?? null;
}

export interface LoopStats { polls: number; unchanged: number; errors: number; alerts: number; closed: number }

/** Run one platform until `stop` says so. `once` stops when nothing is due. */
export async function pollLoop(db: Db, platform: BoardPlatform, rules: () => Rules, lane: Lane, opts: { workers?: number; once?: boolean; stop: () => boolean; onAlert: () => void; log: (m: string) => void }): Promise<LoopStats> {
  const busy = new Set<string>();
  const s: LoopStats = { polls: 0, unchanged: 0, errors: 0, alerts: 0, closed: 0 };
  const worker = async () => {
    while (!opts.stop()) {
      const wait = lane.pausedUntil - Date.now();
      if (wait > 0) { await sleep(Math.min(wait, 1000)); continue; }
      const b = nextBoard(db, platform, busy);
      if (!b) { if (opts.once && !busy.size) return; await sleep(500); continue; }
      busy.add(b.slug);
      try {
        const r = await pollBoard(db, b, rules(), lane);
        s.polls++; s.closed += r.closed; s.alerts += r.alerts;
        if (r.status === 304) s.unchanged++;
        if (r.status === 429 || r.status === 403 || r.status === 503) opts.log(`${platform} asked us to slow down (HTTP ${r.status}); pausing ${Math.ceil((lane.pausedUntil - Date.now()) / 1000)} s`);
        if (r.alerts) opts.onAlert();
      } catch (e: any) {
        s.errors++;
        const offline = e instanceof TypeError && /fetch failed/.test(e.message);
        if (offline) lane.pausedUntil = Math.max(lane.pausedUntil, Date.now() + 5000); // no connection: try again soon, blame no board
        else db.prepare('update boards set last_polled_at = ?, failures = failures + 1, last_error = ? where platform = ? and slug = ?').run(utc(), String(e?.message ?? e).slice(0, 300), platform, b.slug);
      } finally { busy.delete(b.slug); }
    }
  };
  await Promise.all(Array.from({ length: opts.workers ?? 4 }, worker));
  return s;
}
