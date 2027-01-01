/**
 * npm run db:import-postgres [-- --replace] [-- --out <file>]
 * Copies your profile, saved answers, resume, jobs, applications and history from the old Postgres
 * database into the new SQLite file. Postgres is opened read-only and never changed. The new file is
 * built beside the real one, checked, and only then moved into place.
 */
import pg from 'pg';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { addBoards, dbPath, openDb, setSetting, utc, type BoardRef, type Db } from './index.ts';
import { identity, linkFor, mapSource, mapStatus, PROGRESS, profileRow, resumeEntries, sameRole, sponsorshipOf, statusNote } from './import-map.ts';

export interface OldData {
  profile: any | null; answers: any[]; jobs: any[]; applications: any[]; events: any[]; boards: any[]; prefs: any;
}
export interface ImportReport { jobs: number; mergedJobs: number; noLink: number; applications: number; mergedApplications: number; events: number; answers: number; entries: number; bullets: number; boards: number; links: number }

export async function readPostgres(url: string): Promise<OldData> {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 8000 });
  await c.connect();
  try {
    await c.query('begin isolation level repeatable read read only');
    const all = async (q: string) => (await c.query(q)).rows;
    return {
      profile: (await all('select data from profile order by updated_at desc limit 1'))[0]?.data ?? null,
      answers: await all('select * from saved_answers'),
      jobs: await all(`select id, company, role, location, season, terms, apply_url, jd_text, all_sources, source_last_seen, external_ids, date_posted::text as date_posted,
        coalesce(first_seen_anywhere, date_found) as found, is_closed, last_seen, fit_score, coalesce(hidden_reason, filter_reason) as hidden, no_sponsorship, citizenship_required
        from jobs order by coalesce(first_seen_anywhere, date_found), id`),
      applications: await all('select id, job_id, status::text as status, submitted_at, confirmation_proof, notes from applications'),
      events: await all('select application_id, from_status::text as from_status, to_status::text as to_status, source, evidence, at from status_events order by at, id'),
      boards: await all('select ats, board, company, enabled from watch_boards'),
      prefs: (await all('select search_prefs from settings limit 1'))[0]?.search_prefs ?? {},
    };
  } finally { await c.end(); }
}

/** Fill an empty database. Runs as one transaction: everything or nothing. */
export function writeSqlite(db: Db, old: OldData): ImportReport {
  const r: ImportReport = { jobs: 0, mergedJobs: 0, noLink: 0, applications: 0, mergedApplications: 0, events: 0, answers: 0, entries: 0, bullets: 0, boards: 0, links: 0 };
  db.transaction(() => {
    if (old.profile) {
      const p = profileRow(old.profile);
      db.prepare('insert into profile (id, contact, education, work_auth, demographics, availability) values (1,?,?,?,?,?)')
        .run(...[p.contact, p.education, p.work_auth, p.demographics, p.availability].map((x) => JSON.stringify(x)));
      setSetting(db, 'old_profile', old.profile); // the untouched original, for anything without its own column
      const addEntry = db.prepare('insert into resume_entries (kind, title, org, location, start_date, end_date, sort) values (?,?,?,?,?,?,?)');
      const addBullet = db.prepare('insert into resume_bullets (entry_id, text, keywords, sort) values (?,?,?,?)');
      resumeEntries(old.profile).forEach((e, i) => {
        const id = addEntry.run(e.kind, e.title, e.org, e.location, e.start, e.end, i).lastInsertRowid;
        e.bullets.forEach((b, k) => { addBullet.run(id, b.text, JSON.stringify(b.keywords), k); r.bullets++; });
        r.entries++;
      });
    }
    setSetting(db, 'search_prefs', old.prefs);
    for (const a of old.answers) {
      db.prepare('insert into saved_answers (question_key, question, answer, updated_at) values (?,?,?,?)').run(a.question_key, a.question, a.answer, utc(a.updated_at));
      r.answers++;
    }
    const jobIds = importJobs(db, old.jobs, r);
    importApplications(db, old, jobIds, r);
    r.boards = addBoards(db, old.boards.filter((b) => b.enabled).map((b): BoardRef => ({ platform: b.ats, slug: b.board, company: b.company })), 'import');
    setSetting(db, 'imported_at', utc());
  })();
  return r;
}

function importJobs(db: Db, jobs: any[], r: ImportReport): Map<string, number> {
  const ids = new Map<string, number>();
  const byId = db.prepare('select id from jobs where platform = ? and board = ? and external_id = ?');
  const byUrl = db.prepare('select id, role from jobs where apply_url = ?');
  const insert = db.prepare(`insert into jobs (company, role, location, terms, apply_url, platform, board, external_id, description, sponsorship, sponsorship_quote,
    fit_score, hidden_reason, closed_at, posted_at, found_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const merge = db.prepare(`update jobs set description = coalesce(description, @d), fit_score = coalesce(fit_score, @f), closed_at = case when @closed is null then null else closed_at end,
    sponsorship = case when sponsorship = 'unknown' then @s else sponsorship end, sponsorship_quote = coalesce(sponsorship_quote, @q),
    location = case when @loc is null or instr(coalesce(location, ''), @loc) > 0 then location else coalesce(location || '; ', '') || @loc end where id = @id`);
  const sight = db.prepare('insert into job_sightings (job_id, source, seen_at) values (?,?,?) on conflict do update set seen_at = min(seen_at, excluded.seen_at)');
  const link = db.prepare('insert into links (url, target) values (?,?) on conflict do nothing');
  for (const j of jobs) {
    let url = linkFor(j);
    const who = identity(j.apply_url, j.external_ids);
    const sp = sponsorshipOf(j);
    const closed = j.is_closed ? utc(j.last_seen ?? j.found) : null;
    let same = who.board && who.external_id ? (byId.get(who.platform, who.board, who.external_id) as any)?.id : undefined;
    if (same === undefined) {
      const hit = byUrl.get(url) as { id: number; role: string } | undefined;
      // A careers page shared by different roles is not one posting: keep both, told apart by a harmless #fragment.
      if (hit && (who.external_id || sameRole(hit.role, j.role))) same = hit.id;
      else if (hit) url += `#job-${j.id}`;
    }
    if (same !== undefined) {
      merge.run({ d: j.jd_text, f: j.fit_score, closed, s: sp.sponsorship, q: sp.quote, loc: j.location, id: same });
      r.mergedJobs++;
    } else {
      same = Number(insert.run(j.company ?? 'Unknown', j.role ?? 'Unknown', j.location, j.terms?.length ? JSON.stringify(j.terms) : j.season ? JSON.stringify([j.season]) : null,
        url, who.platform, who.board, who.external_id, j.jd_text, sp.sponsorship, sp.quote, j.fit_score, j.hidden, closed, j.date_posted && `${j.date_posted} 00:00:00`, utc(j.found)).lastInsertRowid);
      r.jobs++;
      if (!j.apply_url) r.noLink++;
    }
    ids.set(j.id, same!);
    // The old app kept the order sources appeared in, but an exact first time only for the first one.
    (j.all_sources ?? []).forEach((s: string, i: number) => sight.run(same, mapSource(s), utc(i === 0 ? j.found : j.source_last_seen?.[s] ?? j.found)));
    const short = j.external_ids?.['github-vanshb03'] ?? j.external_ids?.['github-vanshb03-offseason'];
    if (j.apply_url && /^https?:\/\/go\.vansh\.nyc\//.test(short ?? '') && short !== j.apply_url) r.links += link.run(short, j.apply_url).changes;
  }
  return ids;
}

function importApplications(db: Db, old: OldData, jobIds: Map<string, number>, r: ImportReport) {
  const byJob = new Map<number, any[]>();
  for (const a of old.applications) {
    const job = jobIds.get(a.job_id);
    if (job === undefined) throw new Error(`Application ${a.id} points to a job that is not in the old database`);
    byJob.set(job, [...(byJob.get(job) ?? []), a]);
  }
  const appIds = new Map<string, number>();
  for (const [job, apps] of byJob) {
    apps.sort((a, b) => PROGRESS.indexOf(mapStatus(b.status)) - PROGRESS.indexOf(mapStatus(a.status)));
    const [best] = apps;
    const notes = apps.flatMap((a) => [a.notes, statusNote(a.status)]).filter(Boolean).join('\n') || null;
    const submitted = apps.map((a) => a.submitted_at).filter(Boolean).sort((a, b) => +a - +b)[0];
    const id = Number(db.prepare('insert into applications (job_id, status, submitted_at, confirmation_path, notes) values (?,?,?,?,?)')
      .run(job, mapStatus(best.status), submitted ? utc(submitted) : null, best.confirmation_proof ?? null, notes).lastInsertRowid);
    for (const a of apps) appIds.set(a.id, id);
    r.applications++;
    r.mergedApplications += apps.length - 1;
  }
  const add = db.prepare('insert into events (application_id, from_status, to_status, actor, note, at) values (?,?,?,?,?,?)');
  for (const e of old.events) {
    const id = appIds.get(e.application_id);
    if (id === undefined) continue; // an event whose application was deleted
    const was = `Old status: ${[e.from_status, e.to_status].filter(Boolean).join(' to ')}`;
    add.run(id, e.from_status ? mapStatus(e.from_status) : null, mapStatus(e.to_status), e.source ?? 'system', [e.evidence, was].filter(Boolean).join('\n'), utc(e.at));
    r.events++;
  }
}

/** Compare what arrived with what was there. Throws if anything went missing. */
export function verify(db: Db, old: OldData, r: ImportReport) {
  const n = (q: string) => (db.prepare(q).get() as { n: number }).n;
  const problems: string[] = [];
  const check = (what: string, got: number, want: number) => { if (got !== want) problems.push(`${what}: expected ${want}, got ${got}`); };
  check('jobs', n('select count(*) n from jobs') + r.mergedJobs, old.jobs.length);
  check('applications', n('select count(*) n from applications') + r.mergedApplications, old.applications.length);
  check('saved answers', n('select count(*) n from saved_answers'), old.answers.length);
  const known = new Set(old.applications.map((a) => a.id));
  check('history', n('select count(*) n from events'), old.events.filter((e) => known.has(e.application_id)).length);
  if ((db.pragma('foreign_key_check') as unknown[]).length) problems.push('broken links between tables');
  if (db.pragma('integrity_check', { simple: true }) !== 'ok') problems.push('file check failed');
  if (problems.length) throw new Error(`The import did not match the old database, so nothing was replaced. ${problems.join('; ')}`);
}

async function main() {
  const args = process.argv.slice(2);
  const out = args.includes('--out') ? resolve(args[args.indexOf('--out') + 1] ?? '') : dbPath();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set, so the old database cannot be found (see .env.example)');
  if (existsSync(out) && !args.includes('--replace')) throw new Error(`${out} already exists. Add --replace to rebuild it; the current file is kept as a backup.`);
  const old = await readPostgres(url);
  const temp = `${out}.importing`;
  for (const f of [temp, `${temp}-wal`, `${temp}-shm`]) rmSync(f, { force: true });
  const db = openDb(temp);
  let report: ImportReport;
  try { report = writeSqlite(db, old); verify(db, old, report); db.pragma('wal_checkpoint(TRUNCATE)'); } finally { db.close(); }
  if (existsSync(out)) {
    const current = openDb(out); // folds any unsaved log into the file before it becomes the backup
    current.pragma('wal_checkpoint(TRUNCATE)');
    current.close();
    const backup = out.replace(/(\.db)?$/, `.backup-${new Date().toISOString().slice(0, 19).replace(/\D/g, '')}.db`);
    renameSync(out, backup);
    console.log(`Kept the previous file as ${backup}`);
  }
  renameSync(temp, out);
  console.log(`Imported into ${out}`);
  console.table(report);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e.message); process.exitCode = 1; });
