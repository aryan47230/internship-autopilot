/** What the dashboard shows and changes. Reads the same database the job checker writes to. */
import { buildCandidate, CATEGORY_LABELS, jobCategory, scoreFit, type Candidate, type FitResult, type Profile } from '@autopilot/core';
import { getSetting, utc, type Db } from '@autopilot/db';
import { INDIRECT, copiesOf, copyKey, dateBlockers, postingVerdict, UNREAD, type Dated, type Me, type Posting, type Verdict } from '../../worker/src/poller/curated.ts';
import { loadRules, trackOf } from '../../worker/src/poller/filter.ts';
import { limitedCompanies, VISA_REASONS as VISA_LIMITS } from '../../worker/src/poller/visa.ts';

/** Statuses you can set by hand. The ones before "submitted" belong to form filling and its approval step. */
export const SENT = ['submitted', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn'] as const;
export type Sent = (typeof SENT)[number];
const SENT_SQL = SENT.map((s) => `'${s}'`).join(',');
/** Every job worth showing, as j: open matches, plus anything you saved, skipped or applied to. */
const SHOWN = `((j.closed_at is null and (j.hidden_reason is null or j.hidden_reason in (${VISA_LIMITS.map(() => '?')})))
  or j.id in (select job_id from triage) or j.id in (select job_id from applications where status in (${SENT_SQL})))`;

export type Stage = 'new' | 'saved' | 'applied' | 'skipped';
export interface JobRow {
  id: number; company: string; role: string; location: string | null; terms: string[]; url: string | null; platform: string;
  visa: string; limited: boolean; closed: boolean; posted: string | null; found: string; dayOnly: boolean; undated: boolean;
  stage: Stage; status: string | null; appliedAt: string | null; alerted: boolean; category: string; track: string; fit: number | null;
  /** Null while the posting is still being checked. */
  curated: boolean | null; blockers: string[]; checks: string[];
  /** Its description couldn't be read, so nobody knows yet whether it has visa limits. */
  unread: boolean;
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

/** Your side of the curated rules: graduation month, GPA, visa needs and the summer you want. */
export function meFrom(db: Db): Me {
  const rules = loadRules(db);
  const p = db.prepare('select education from profile where id = 1').get() as { education: string } | undefined;
  const e = p ? JSON.parse(p.education)[0] ?? {} : {};
  const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(String(e.grad_month ?? 'May').slice(0, 3).toLowerCase()) + 1;
  const gpa = Number.parseFloat(String(e.gpa ?? ''));
  return {
    grad: rules.gradYear ? { year: rules.gradYear, month: month || 5 } : null, gpa: Number.isFinite(gpa) ? gpa : null,
    needsSponsorship: p ? rules.who.needsSponsorship : true, targetYear: Math.min(...rules.prefs.terms.map((t) => Number(t.slice(-4)))),
  };
}

/**
 * "Specially curated". What a posting says is read once per change, in the background. Dates, copies and your
 * applications are looked at on every request, so each scan shows up at once.
 */
export class Curator {
  private seen = new Map<number, { print: string; verdict: Verdict }>();
  private keys = new Map<string, string>();
  private me: Me;
  constructor(private db: Db) { this.me = meFrom(db); }
  private key(j: Dated) { const raw = `${j.company}\n${j.role}`; let k = this.keys.get(raw); if (!k) this.keys.set(raw, k = copyKey(j.company, j.role)); return k; }
  async update(): Promise<number> {
    const me = meFrom(this.db);
    if (JSON.stringify(me) !== JSON.stringify(this.me)) { this.me = me; this.seen.clear(); }
    const rows = this.db.prepare(`select id, company || '|' || role || '|' || coalesce(location, '') || '|' || coalesce(length(description), 0) || '|' || sponsorship || '|' || coalesce(sponsorship_quote, '') || '|' || coalesce(hidden_reason, '') || '|' || coalesce(closed_at, '') || '|' || apply_url as print
      from jobs j where ${SHOWN}`).all(...VISA_LIMITS) as { id: number; print: string }[];
    const todo = rows.filter((r) => this.seen.get(r.id)?.print !== r.print);
    const one = this.db.prepare('select company, role, location, description, sponsorship, sponsorship_quote, hidden_reason, closed_at, apply_url from jobs where id = ?');
    for (const [i, r] of todo.entries()) {
      const j = one.get(r.id) as Posting | undefined;
      if (j) this.seen.set(r.id, { print: r.print, verdict: postingVerdict(j, this.me) });
      if (i % 20 === 19) await new Promise((next) => setImmediate(next));
    }
    return todo.length;
  }
  /** Look up one posting's verdict against everything known right now. */
  reader(now = new Date()): (id: number) => Pick<JobRow, 'curated' | 'blockers' | 'checks' | 'unread'> {
    const limited = this.me.needsSponsorship ? limitedCompanies(this.db) : new Map<string, string>();
    const all = this.db.prepare(`select j.id, j.company, j.role, j.posted_at, j.first_posted_at, j.found_at, j.sponsorship, j.hidden_reason, a.status from jobs j left join applications a on a.job_id = j.id`).all() as (Dated & { status: string | null; sponsorship: string; hidden_reason: string | null })[];
    const copies = copiesOf(all, (j) => this.key(j)), byId = new Map(all.map((j) => [j.id, j]));
    const applied = (j: { status: string | null }) => !!j.status && (SENT as readonly string[]).includes(j.status);
    return (id) => {
      const j = byId.get(id), v = this.seen.get(id)?.verdict;
      if (!j || !v) return { curated: null, blockers: [], checks: [], unread: false };
      const same = copies.get(this.key(j)) ?? [];
      const blockers = [...dateBlockers(j, same, this.me.targetYear, now), ...v.blockers, ...(limited.has(j.company) && j.sponsorship === 'unknown' && !VISA_LIMITS.includes(j.hidden_reason ?? '') ? [limited.get(j.company)!] : []), ...(applied(j) ? ['You already applied'] : same.some(applied) ? ['You already applied to another copy of this job'] : [])];
      return { curated: !blockers.length, blockers, checks: v.checks, unread: this.me.needsSponsorship && v.blockers.includes(UNREAD) };
    };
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
export function listJobs(db: Db, fits: Pick<Fits, 'get'>, curator?: Curator): JobRow[] {
  const verdict = curator?.reader();
  const rows = db.prepare(`select j.id, j.company, j.role, j.location, j.terms, j.apply_url, j.platform, j.sponsorship, j.hidden_reason, j.closed_at, j.posted_at, j.found_at,
      a.status, a.submitted_at, t.state, (n.job_id is not null) as alerted
    from jobs j left join applications a on a.job_id = j.id left join triage t on t.job_id = j.id left join alerts n on n.job_id = j.id
    where ${SHOWN}
    order by coalesce(j.posted_at, j.found_at) desc, j.id desc`).all(...VISA_LIMITS) as any[];
  return rows.map((r) => ({
    id: r.id, company: r.company, role: r.role, location: r.location, terms: list(r.terms), url: webUrl(r.apply_url), platform: r.platform,
    visa: r.sponsorship, limited: !!r.hidden_reason, closed: !!r.closed_at, posted: r.posted_at, found: r.found_at, dayOnly: !!r.posted_at?.endsWith(' 00:00:00'), undated: INDIRECT.test(r.apply_url),
    stage: stageOf(r.status, r.state), status: r.status, appliedAt: r.submitted_at, alerted: !!r.alerted,
    ...kindOf(r.role), fit: fits.get(r.id), ...(verdict?.(r.id) ?? { curated: null, blockers: [], checks: [], unread: false }),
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
