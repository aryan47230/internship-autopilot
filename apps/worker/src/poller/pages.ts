/**
 * Jobs from sources without a feed (Workday, SuccessFactors, company sites). Read each recent one's own page once
 * a day: the employer's posting date shows a repost, and the description is what the visa and degree rules need.
 */
import { fromUtc, utc, type Db } from '@autopilot/db';
import { datesFromHtml, isoDay, jdSource } from '../ingest/jd-fetch.ts';
import { queueAlert } from './alerts.ts';
import { INDIRECT } from './curated.ts';
import { judge, listed, type Rules } from './filter.ts';
import { get, Lane, sleep, type Get } from './http.ts';

const DAYS = 8;
const REREAD_HOURS = 24;
const BATCH = 60;
/** Visa limits are often the last lines of a long page, so keep nearly all of it. */
const MAX_TEXT = 100_000;
/** A job this old is no longer news. */
const ALERT_HOURS = 48;
const FEEDS = `('greenhouse','lever','ashby')`;

interface Job { id: number; company: string; role: string; location: string | null; terms: string | null; apply_url: string; description: string | null; sponsorship: string; sponsorship_quote: string | null; posted_at: string | null; found_at: string; alert_waiting: number }

export function duePages(db: Db, now = new Date()): Job[] {
  return db.prepare(`select id, company, role, location, terms, apply_url, description, sponsorship, sponsorship_quote, posted_at, found_at, alert_waiting from jobs
    where closed_at is null and hidden_reason is null and apply_url like 'http%'
      and (platform not in ${FEEDS} or board is null or description is null)
      and ((min(coalesce(first_posted_at, found_at), found_at) > ? and (page_read_at is null or page_read_at < ?)) or (page_read_at is null and description is null))
    order by alert_waiting desc, page_read_at is not null, coalesce(posted_at, found_at) desc`)
    .all(utc(+now - DAYS * 86_400_000), utc(+now - REREAD_HOURS * 3_600_000)) as Job[];
}

export interface PageRead { closed: boolean; date: string | null; description: string | null }
const BOT_CHECK = /_cf_chl_opt|cf-challenge/;
const SLOW_DOWN = [429, 403, 503];
/** The site asked us to wait, so the job stays due. */
export class SlowDown extends Error {}
/** Read one page. Null when the site could not be read, which says nothing about the job. */
export async function readPage(url: string, fetcher: Get = get, lane?: Lane): Promise<PageRead | null> {
  const src = jdSource(url);
  if (!src) return null;
  const res = await fetcher(src.url, { lane, timeout: 15_000, headers: { accept: src.kind === 'json' ? 'application/json' : 'text/html' } });
  if (res.status === 404 || res.status === 410) return { closed: true, date: null, description: null };
  if (BOT_CHECK.test(res.text)) { // a person is wanted here: don't try to get past it, leave the site alone for a day
    if (lane) lane.pausedUntil = Date.now() + 86_400_000;
    throw new SlowDown();
  }
  if (SLOW_DOWN.includes(res.status)) throw new SlowDown();
  if (res.status !== 200) return null;
  if (INDIRECT.test(url) && /"isDeleted":true/.test(res.text)) return { closed: true, date: null, description: null };
  if (src.kind === 'html') return { closed: false, date: INDIRECT.test(url) ? null : datesFromHtml(res.text), description: src.pick(res.text)?.slice(0, MAX_TEXT) ?? null };
  const body = JSON.parse(res.text);
  const date = body?.jobPostingInfo?.startDate ?? body?.first_published ?? (body?.createdAt ? new Date(body.createdAt).toISOString() : null);
  return { closed: false, date: date ? isoDay(String(date)) : null, description: src.pick(body)?.slice(0, MAX_TEXT) ?? null };
}

export function savePage(db: Db, j: Job, p: PageRead | null, rules: Rules, now = new Date()) {
  db.transaction(() => {
    db.prepare('update jobs set page_read_at = ? where id = ?').run(utc(now), j.id);
    if (!p) return;
    if (p.closed) { db.prepare('update jobs set closed_at = ? where id = ?').run(utc(now), j.id); return; }
    if (p.date && p.date <= utc(now).slice(0, 10) && p.date !== j.posted_at?.slice(0, 10)) db.prepare('update jobs set posted_at = ? where id = ?').run(`${p.date} 00:00:00`, j.id); // the database keeps the earliest one
    if (!p.description || j.description) return;
    const v = judge({ company: j.company, role: j.role, meta: 'intern', location: j.location, description: p.description, terms: j.terms ? JSON.parse(j.terms) : null,
      ...listed(j) }, rules);
    db.prepare(`update jobs set description = ?, sponsorship = case when ? = 'unknown' then sponsorship else ? end, sponsorship_quote = coalesce(?, sponsorship_quote), hidden_reason = ? where id = ?`)
      .run(p.description, v.sponsorship, v.sponsorship, v.quote, v.hidden, j.id);
    // The alert was held until the posting could be read. Now it can, so send it if nothing rules you out.
    if (!j.alert_waiting) return;
    db.prepare('update jobs set alert_waiting = 0 where id = ?').run(j.id);
    if (!v.hidden && +now - +fromUtc(j.found_at) < ALERT_HOURS * 3_600_000) queueAlert(db, j.id, v.track, now);
  })();
}

/** Kept between batches, so a site that asked us to wait is left alone for as long as it said. */
const lanes = new Map<string, Lane>();
/** All Workday sites sit behind the same bot check, so they share one pace, and one refusal covers them all. */
const laneFor = (url: string) => {
  const host = new URL(url).hostname, name = host.endsWith('.myworkdayjobs.com') ? 'workday' : host;
  let lane = lanes.get(name);
  if (!lane) lanes.set(name, lane = new Lane(name, name === 'workday' ? 0.35 : 1));
  return lane;
};

/** Read one batch of due pages, a second or more apart for any one site. */
export async function readPages(db: Db, rules: () => Rules, opts: { stop?: () => boolean; fetcher?: Get } = {}) {
  const jobs = duePages(db).filter((j) => laneFor(j.apply_url).pausedUntil <= Date.now()).slice(0, BATCH), out = { read: 0, described: 0, dated: 0, closed: 0, waiting: 0 };
  const busy = new Set<Lane>(); // one reader per site, so nobody is left queueing for a site that then asks us to wait
  const worker = async () => {
    while (!opts.stop?.()) {
      const open = jobs.filter((j) => laneFor(j.apply_url).pausedUntil <= Date.now());
      if (!open.length) return;
      const j = open.find((o) => !busy.has(laneFor(o.apply_url)));
      if (!j) { await sleep(200); continue; }
      jobs.splice(jobs.indexOf(j), 1);
      const lane = laneFor(j.apply_url);
      busy.add(lane);
      let p: PageRead | null = null;
      try { p = await readPage(j.apply_url, opts.fetcher, lane); } catch (e) { if (e instanceof SlowDown) { out.waiting++; continue; } } finally { busy.delete(lane); }
      savePage(db, j, p, rules());
      out.read++;
      if (p?.closed) out.closed++;
      if (p?.date) out.dated++;
      if (p?.description && !j.description) out.described++;
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return out;
}
