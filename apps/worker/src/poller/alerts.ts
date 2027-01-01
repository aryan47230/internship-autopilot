/**
 * Phone alerts through ntfy (free, no account). An alert is queued in the same step that saves the job and
 * sent right away, before any resume or form work. Anyone who knows the topic name can read the alerts, so
 * the name is long and random, and an alert holds only what the public posting says.
 */
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dbPath, fromUtc, getSetting, setSetting, utc, type Db } from '@autopilot/db';
import { loadRules, type Track } from './filter.ts';
import { limitedCompanies, readable } from './visa.ts';
import { UA } from './http.ts';

const MAX_SINGLE = 5;
const GIVE_UP_HOURS = 12;

export interface AlertJob { job_id: number; company: string; role: string; location: string | null; terms: string | null; apply_url: string; posted_at: string | null; found_at: string; sponsorship: string; resume: string | null; track: Track }
export type Push = (message: Record<string, unknown>) => Promise<void>;

export const ntfyServer = () => (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, '');
export const topicOf = (db: Db): string | null => process.env.NTFY_TOPIC || getSetting<string | null>(db, 'ntfy_topic', null);
export function makeTopic(db: Db): string {
  const now = topicOf(db);
  if (now) return now;
  const topic = `jobs-${randomBytes(16).toString('hex')}`;
  setSetting(db, 'ntfy_topic', topic);
  return topic;
}

/** Save a ready-made resume for one track. */
export function setBaseResume(db: Db, track: Track, pdf: string): string {
  const bytes = readFileSync(pdf);
  if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error(`${pdf} is not a PDF`);
  const to = join(dirname(dbPath()), 'base-resumes', `${track}.pdf`);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(pdf, to);
  const all = getSetting<Record<string, unknown>>(db, 'base_resumes', {});
  setSetting(db, 'base_resumes', { ...all, [track]: { path: to, sha256: createHash('sha256').update(bytes).digest('hex') } });
  return to;
}

/**
 * Queue one alert, and put the job in the preparation queue with the ready-made resume for its track.
 * Nothing here approves or submits anything. Returns false if this job was already handled, or if your visa
 * rules it out. A job whose description hasn't been read yet waits: pages.ts reads it first and asks again.
 */
export function queueAlert(db: Db, jobId: number, track: Track, now = new Date()): boolean {
  return db.transaction(() => {
    const j = db.prepare('select company, role, description, sponsorship, hidden_reason from jobs where id = ?').get(jobId) as { company: string; role: string; description: string | null; sponsorship: string; hidden_reason: string | null };
    if (j.hidden_reason) return false;
    if (loadRules(db).who.needsSponsorship) {
      if (j.sponsorship !== 'offers' && limitedCompanies(db).has(j.company)) return false;
      if (db.prepare(`select 1 from jobs where company = ? and role = ? and sponsorship in ('refuses','citizens_only','clearance')`).get(j.company, j.role)) return false; // another copy says so
      if (!readable(j.description)) { db.prepare('update jobs set alert_waiting = 1 where id = ?').run(jobId); return false; }
    }
    if (db.prepare('select 1 from applications where job_id = ?').get(jobId)) return false;
    // One role posted once per office gets one alert.
    const twin = db.prepare(`select 1 from alerts a join jobs o on o.id = a.job_id join jobs j on j.id = ? where o.company = j.company and o.role = j.role and a.created_at > ?`);
    if (twin.get(jobId, utc(+now - 86_400_000))) return false;
    if (!db.prepare('insert into alerts (job_id, created_at) values (?, ?) on conflict do nothing').run(jobId, utc(now)).changes) return false;
    const base = getSetting<Record<string, { path: string; sha256: string }>>(db, 'base_resumes', {})[track];
    const resume = base ? db.prepare(`insert into resume_versions (job_id, mode, pdf_path, pdf_sha256) values (?, 'strict', ?, ?)`).run(jobId, base.path, base.sha256).lastInsertRowid : null;
    const app = db.prepare('insert into applications (job_id, resume_id, notes) values (?, ?, ?)').run(jobId, resume, `Resume track: ${track}`).lastInsertRowid;
    db.prepare(`insert into events (application_id, to_status, actor, note) values (?, 'queued', 'system', 'New match')`).run(app);
    return true;
  })();
}

export function ago(posted: string, now = new Date()): string {
  if (posted.endsWith(' 00:00:00')) return `on ${posted.slice(0, 10)}`; // a list that gives only the day
  const m = Math.max(0, Math.round((+now - +fromUtc(posted)) / 60_000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
}

export function message(j: AlertJob, now = new Date()) {
  const fresh = j.posted_at && !j.posted_at.endsWith(' 00:00:00') && +now - +fromUtc(j.posted_at) < 3_600_000;
  const terms = j.terms ? (JSON.parse(j.terms) as string[]).join(', ') : '';
  const lines = [
    [j.location, terms].filter(Boolean).join(' · '),
    `${j.posted_at ? `Posted ${ago(j.posted_at, now)}` : 'Just found'} · use your ${j.track} resume`,
    j.sponsorship === 'offers' ? 'Offers visa sponsorship' : '',
  ].filter(Boolean);
  return { title: `${j.company}: ${j.role}`.slice(0, 200), message: lines.join('\n').slice(0, 1500), click: j.apply_url, priority: fresh ? 5 : 4, tags: ['briefcase'], actions: [{ action: 'view', label: 'Open posting', url: j.apply_url }] };
}

const digest = (jobs: AlertJob[]) => ({
  title: `${jobs.length} new internships`, priority: 4, tags: ['briefcase'], click: jobs[0].apply_url,
  message: jobs.slice(0, 12).map((j) => `${j.company}: ${j.role.slice(0, 90)}\n${j.apply_url.slice(0, 180)}`).join('\n\n').slice(0, 3500) + (jobs.length > 12 ? `\n\nand ${jobs.length - 12} more` : ''),
});

export const ntfy = (topic: string): Push => async (m) => {
  const res = await fetch(ntfyServer(), { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': UA }, body: JSON.stringify({ topic, ...m }), signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`ntfy answered HTTP ${res.status}`);
};

/** Send everything waiting. A failed send stays queued and is tried again. */
export async function sendAlerts(db: Db, push: Push, now = () => new Date()): Promise<number> {
  const jobs = db.prepare(`select a.job_id, j.company, j.role, j.location, j.terms, j.apply_url, j.posted_at, j.found_at, j.sponsorship, r.pdf_path as resume,
      replace(p.notes, 'Resume track: ', '') as track
    from alerts a join jobs j on j.id = a.job_id left join applications p on p.job_id = j.id left join resume_versions r on r.id = p.resume_id
    where a.sent_at is null and j.closed_at is null and j.hidden_reason is null and a.created_at > ? order by a.created_at`).all(utc(+now() - GIVE_UP_HOURS * 3_600_000)) as AlertJob[];
  if (!jobs.length) return 0;
  const batches = jobs.length > MAX_SINGLE ? [jobs] : jobs.map((j) => [j]);
  let sent = 0;
  for (const batch of batches) {
    const mark = (set: string, value: string) => { for (const j of batch) db.prepare(`update alerts set attempts = attempts + 1, ${set} = ? where job_id = ?`).run(value, j.job_id); };
    try { await push(batch.length > 1 ? digest(batch) : message(batch[0], now())); mark('sent_at', utc(now())); sent += batch.length; }
    catch (e: any) { mark('error', String(e?.message ?? e).slice(0, 200)); }
  }
  return sent;
}
