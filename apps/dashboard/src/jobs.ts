/** What the dashboard shows and changes. Reads the same database the job checker writes to. */
import { buildCandidate, CATEGORY_LABELS, jobCategory, scoreFit, type Candidate, type FitResult, type Profile } from '@autopilot/core';
import { getSetting, utc, type Db } from '@autopilot/db';
import { trackOf } from '../../worker/src/poller/filter.ts';

/** Statuses you can set by hand. The ones before "submitted" belong to form filling and its approval step. */
export const SENT = ['submitted', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn'] as const;
export type Sent = (typeof SENT)[number];
/** Hidden only because of visa limits: the page can show these on request. */
const VISA_LIMITS = ['no visa sponsorship', 'US citizens only'];
const SENT_SQL = SENT.map((s) => `'${s}'`).join(',');

export type Stage = 'new' | 'saved' | 'applied' | 'skipped';
export interface JobRow {
  id: number; company: string; role: string; location: string | null; terms: string[]; url: string | null; platform: string;
  visa: string; limited: boolean; closed: boolean; posted: string | null; found: string; dayOnly: boolean;
  stage: Stage; status: string | null; appliedAt: string | null; alerted: boolean; category: string; track: string; fit: number | null;
}

const webUrl = (u: string) => (/^https?:\/\//i.test(u) ? u : null);
const list = (json: string | null): string[] => { try { const v = JSON.parse(json ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

/** Fit scores, worked out in the background with the same rules as the current app, then kept in memory. */
export class Fits {
  private me: Candidate; private seen = new Map<number, { len: number; score: number }>();
  constructor(private db: Db) { this.me = buildCandidate(getSetting<Profile | null>(db, 'old_profile', null)); }
  get known() { return this.me.skills.size > 0; }
  get(id: number) { return this.seen.get(id)?.score ?? null; }
  full(j: { company: string; role: string; location: string | null; terms: string | null; description: string | null; sponsorship: string }): FitResult | null {
    if (!this.known) return null;
    return scoreFit({ company: j.company, role: j.role, location: j.location, terms: list(j.terms), jd_text: j.description,
      no_sponsorship: j.sponsorship === 'refuses', citizenship_required: j.sponsorship === 'citizens_only' || j.sponsorship === 'clearance' }, this.me);
  }
  /** Score jobs that are new or whose description changed. Returns how many. */
  async update(): Promise<number> {
    if (!this.known) return 0;
    const todo = (this.db.prepare(`select id, coalesce(length(description), 0) as len from jobs where closed_at is null and (hidden_reason is null or hidden_reason in (${VISA_LIMITS.map((v) => `'${v}'`)}))`)
      .all() as { id: number; len: number }[]).filter((j) => this.seen.get(j.id)?.len !== j.len);
    const one = this.db.prepare('select company, role, location, terms, description, sponsorship from jobs where id = ?');
    for (const [i, j] of todo.entries()) {
      const row = one.get(j.id) as Parameters<Fits['full']>[0] | undefined;
      if (row) this.seen.set(j.id, { len: j.len, score: this.full(row)!.score });
      if (i % 20 === 19) await new Promise((next) => setImmediate(next)); // keep the page answering
    }
    return todo.length;
  }
}

const stageOf = (status: string | null, triage: string | null): Stage =>
  status && (SENT as readonly string[]).includes(status) ? 'applied' : triage === 'saved' || triage === 'skipped' ? triage : 'new';

/** A title always gets the same role type and resume, so each is worked out once. */
const titles = new Map<string, { category: string; track: string }>();
function kindOf(role: string) {
  let k = titles.get(role);
  if (!k) titles.set(role, k = { category: CATEGORY_LABELS[jobCategory(role)], track: trackOf(role) });
  return k;
}

/** Every job worth showing: open matches, plus anything you saved, skipped or applied to. */
export function listJobs(db: Db, fits: Pick<Fits, 'get'>): JobRow[] {
  const rows = db.prepare(`select j.id, j.company, j.role, j.location, j.terms, j.apply_url, j.platform, j.sponsorship, j.hidden_reason, j.closed_at, j.posted_at, j.found_at,
      a.status, a.submitted_at, t.state, (n.job_id is not null) as alerted
    from jobs j left join applications a on a.job_id = j.id left join triage t on t.job_id = j.id left join alerts n on n.job_id = j.id
    where (j.closed_at is null and (j.hidden_reason is null or j.hidden_reason in (${VISA_LIMITS.map(() => '?')}))) or t.job_id is not null or a.status in (${SENT_SQL})
    order by coalesce(j.posted_at, j.found_at) desc, j.id desc`).all(...VISA_LIMITS) as any[];
  return rows.map((r) => ({
    id: r.id, company: r.company, role: r.role, location: r.location, terms: list(r.terms), url: webUrl(r.apply_url), platform: r.platform,
    visa: r.sponsorship, limited: !!r.hidden_reason, closed: !!r.closed_at, posted: r.posted_at, found: r.found_at, dayOnly: !!r.posted_at?.endsWith(' 00:00:00'),
    stage: stageOf(r.status, r.state), status: r.status, appliedAt: r.submitted_at, alerted: !!r.alerted,
    ...kindOf(r.role), fit: fits.get(r.id),
  }));
}

export function jobDetail(db: Db, fits: Fits, id: number) {
  const j = db.prepare(`select j.*, a.id as app_id, a.status, a.notes, t.state from jobs j left join applications a on a.job_id = j.id left join triage t on t.job_id = j.id where j.id = ?`).get(id) as any;
  if (!j) return null;
  const fit = fits.full(j);
  return {
    id, description: j.description, quote: j.sponsorship_quote, hidden: j.hidden_reason,
    sources: db.prepare('select source, seen_at from job_sightings where job_id = ? order by seen_at').all(id),
    history: j.app_id ? db.prepare('select from_status, to_status, actor, note, at from events where application_id = ? order by at desc, id desc').all(j.app_id) : [],
    fit: fit && { score: fit.score, buckets: fit.buckets.filter((b) => b.max > 0), matched: fit.matched, missing: fit.missing, flags: fit.red_flags },
  };
}

/** Mark a job as new, saved or skipped. */
export function setTriage(db: Db, id: number, state: 'new' | 'saved' | 'skipped') {
  if (!db.prepare('select 1 from jobs where id = ?').get(id)) throw new Error('No such job');
  if (state === 'new') db.prepare('delete from triage where job_id = ?').run(id);
  else db.prepare('insert into triage (job_id, state, at) values (?, ?, ?) on conflict (job_id) do update set state = excluded.state, at = excluded.at').run(id, state, utc());
}

/** Record an application you sent yourself, or move one along. This never sends anything. */
export function setStatus(db: Db, id: number, to: Sent, now = new Date()) {
  if (!SENT.includes(to)) throw new Error('Not a status you can set by hand');
  db.transaction(() => {
    if (!db.prepare('select 1 from jobs where id = ?').get(id)) throw new Error('No such job');
    const app = db.prepare('select id, status from applications where job_id = ?').get(id) as { id: number; status: string } | undefined;
    if (app?.status === to) return;
    const sent = app && (SENT as readonly string[]).includes(app.status);
    const appId = app?.id ?? Number(db.prepare('insert into applications (job_id, status, submitted_at) values (?, ?, ?)').run(id, to, utc(now)).lastInsertRowid);
    if (app) db.prepare(`update applications set status = ?, submitted_at = case when ? then submitted_at else ? end where id = ?`).run(to, sent ? 1 : 0, utc(now), app.id);
    db.prepare(`insert into events (application_id, from_status, to_status, actor, note, at) values (?, ?, ?, 'you', ?, ?)`)
      .run(appId, app?.status ?? null, to, sent ? null : 'Marked as applied on the dashboard', utc(now));
  })();
}

/** Undo your last status change on this job, exactly. Only changes made here can be undone. */
export function undoStatus(db: Db, id: number) {
  db.transaction(() => {
    const app = db.prepare('select id, status from applications where job_id = ?').get(id) as { id: number; status: string } | undefined;
    const last = app && db.prepare('select id, from_status, to_status, actor from events where application_id = ? order by id desc limit 1').get(app.id) as { id: number; from_status: string | null; to_status: string; actor: string } | undefined;
    if (!app || !last || last.actor !== 'you' || last.to_status !== app.status) throw new Error('Nothing to undo');
    if (last.from_status === null) { db.prepare('delete from applications where id = ?').run(app.id); return; } // the row was only created by that click
    const wasSent = (SENT as readonly string[]).includes(last.from_status);
    db.prepare('update applications set status = ?, submitted_at = case when ? then submitted_at else null end where id = ?').run(last.from_status, wasSent ? 1 : 0, app.id);
    db.prepare('delete from events where id = ?').run(last.id);
  })();
}

/** Whether the job checker is running, and what it covers. */
export function checker(db: Db, now = Date.now()) {
  const beat = getSetting<number>(db, 'poller_heartbeat', 0);
  const b = db.prepare(`select count(*) as boards, coalesce(sum(tier = 'hot'), 0) as hot, coalesce(sum(tier = 'new'), 0) as unread, max(last_polled_at) as last from boards where active = 1`).get() as { boards: number; hot: number; unread: number; last: string | null };
  const a = db.prepare(`select count(*) as sent from alerts where sent_at > ?`).get(utc(now - 86_400_000)) as { sent: number };
  return { on: now - beat < 45_000, ...b, alertsToday: a.sent, resumes: Object.keys(getSetting<Record<string, unknown>>(db, 'base_resumes', {})) };
}
