import { describe, expect, it } from 'vitest';
import { addBoards, boardOf, closeGone, openDb, postingOf, saveJob, type Db, type FoundJob } from '../packages/db/src/index.ts';
import { verify, writeSqlite, type OldData } from '../packages/db/src/import-postgres.ts';
import { mapStatus } from '../packages/db/src/import-map.ts';

const job = (over: Partial<FoundJob> = {}): FoundJob => ({ company: 'Acme', role: 'Firmware Intern', apply_url: 'https://jobs.lever.co/acme/1', platform: 'lever', board: 'acme', external_id: '1', source: 'ats_direct', ...over });
const one = (db: Db, q: string, ...a: unknown[]) => db.prepare(q).get(...a) as any;

describe('approval rule', () => {
  function ready() {
    const db = openDb(':memory:');
    const { id } = saveJob(db, job());
    db.exec(`insert into resume_versions (id, job_id, mode) values (1, ${id}, 'strict'), (2, ${id}, 'strict');
      insert into applications (id, job_id, status, resume_id) values (1, ${id}, 'ready', 1);
      insert into form_runs (id, application_id, fingerprint, result) values (1, 1, 'a', 'filled');`);
    return db;
  }
  const submit = (db: Db) => db.exec(`update applications set status = 'submitting' where id = 1`);
  it('refuses to submit without an approval', () => { expect(() => submit(ready())).toThrow(/not approved/); });
  it('allows exactly what was approved', () => { const db = ready(); db.exec('insert into approvals (application_id, run_id, resume_id) values (1, 1, 1)'); submit(db); expect(one(db, 'select status from applications').status).toBe('submitting'); });
  it('needs a new approval after the resume or the form changes', () => {
    const a = ready(); a.exec('insert into approvals (application_id, run_id, resume_id) values (1, 1, 1); update applications set resume_id = 2'); expect(() => submit(a)).toThrow(/not approved/);
    const b = ready(); b.exec(`insert into approvals (application_id, run_id, resume_id) values (1, 1, 1); insert into form_runs (application_id, fingerprint, result) values (1, 'b', 'filled')`); expect(() => submit(b)).toThrow(/not approved/);
  });
  it('cannot be skipped by creating a row that is already approved or submitting', () => {
    const db = openDb(':memory:'); const { id } = saveJob(db, job());
    for (const s of ['approved', 'submitting']) expect(() => db.exec(`insert into applications (job_id, status) values (${id}, '${s}')`)).toThrow(/cannot start/);
  });
  it('has foreign keys on', () => { expect(() => openDb(':memory:').exec('insert into applications (job_id) values (99)')).toThrow(/FOREIGN KEY/); });
});

describe('jobs and boards', () => {
  it('keeps one job with a sighting per source, and lets the employer feed correct it', () => {
    const db = openDb(':memory:');
    const a = saveJob(db, job({ source: 'github_intern', role: 'Firmware Int…' }), new Date('2026-12-01T10:00:00Z'));
    const b = saveJob(db, job(), new Date('2026-12-01T10:05:00Z'));
    expect([a.isNew, b.isNew, a.id === b.id]).toEqual([true, false, true]);
    expect(one(db, 'select role from jobs').role).toBe('Firmware Intern');
    expect(db.prepare('select source, seen_at from job_sightings order by seen_at').all()).toEqual([{ source: 'github_intern', seen_at: '2026-12-01 10:00:00' }, { source: 'ats_direct', seen_at: '2026-12-01 10:05:00' }]);
  });
  it('closes jobs that left their own board, and reopens them', () => {
    const db = openDb(':memory:'); saveJob(db, job()); saveJob(db, job({ apply_url: 'https://jobs.lever.co/other/1', board: 'other' }));
    expect(closeGone(db, 'lever', 'acme', new Set())).toBe(1);
    expect(one(db, 'select count(*) n from jobs where closed_at is null').n).toBe(1);
    saveJob(db, job()); expect(one(db, `select closed_at from jobs where board = 'acme'`).closed_at).toBeNull();
  });
  it('refuses links that are not web links', () => { expect(() => saveJob(openDb(':memory:'), job({ apply_url: 'javascript:alert(1)' }))).toThrow(/web link/); });
  it('reads the board and posting from a link', () => {
    expect(postingOf('https://jobs.ashbyhq.com/OpenAI/abc-1/application?utm_source=x')).toEqual({ platform: 'ashby', board: 'openai', external_id: 'abc-1' });
    expect(postingOf('https://acme.wd1.myworkdayjobs.com/careers/job/City/Intern_R1/apply')).toEqual({ platform: 'workday', board: 'acme', external_id: 'Intern_R1' });
    expect(boardOf('https://jobs.lever.co/CamelCo/1')).toEqual({ platform: 'lever', slug: 'CamelCo' }); // Lever is case-sensitive
    expect(boardOf('https://boards.greenhouse.io/embed/job_board/js')).toBeNull();
    expect(boardOf('https://jobs.ashbyhq.com/robots.txt')).toBeNull();
    expect(boardOf('not a link')).toBeNull();
  });
  it('adds each board once', () => { const db = openDb(':memory:'); const b = [{ platform: 'greenhouse' as const, slug: 'Stripe' }]; expect([addBoards(db, b, 'github'), addBoards(db, b, 'common_crawl')]).toEqual([1, 0]); });
});

describe('import from Postgres', () => {
  const at = new Date('2026-11-01T00:00:00Z');
  const oldJob = (id: string, over = {}) => ({ id, company: 'Acme', role: 'SWE Intern', location: 'Austin, TX', apply_url: `https://jobs.lever.co/acme/${id}`, all_sources: ['github-simplify'], source_last_seen: {}, external_ids: {}, date_posted: '2026-10-31', found: at, is_closed: false, last_seen: at, ...over });
  const old = (over: Partial<OldData> = {}): OldData => ({ profile: null, answers: [], jobs: [], applications: [], events: [], boards: [], prefs: {}, ...over });
  const run = (o: OldData) => { const db = openDb(':memory:'); const r = writeSqlite(db, o); verify(db, o, r); return { db, r }; };

  it('merges two rows for one posting and keeps both locations', () => {
    const { db, r } = run(old({ jobs: [oldJob('1'), oldJob('2', { apply_url: 'https://jobs.lever.co/acme/1?utm_source=x', location: 'Boston, MA', role: 'Software Intern' })] }));
    expect([r.jobs, r.mergedJobs]).toEqual([1, 1]);
    expect(one(db, 'select location from jobs').location).toBe('Austin, TX; Boston, MA');
  });
  it('keeps different roles that share one careers page', () => {
    const url = 'https://acme.com/careers';
    expect(run(old({ jobs: [oldJob('1', { apply_url: url }), oldJob('2', { apply_url: url, role: 'FPGA Intern' })] })).r.jobs).toBe(2);
  });
  it('keeps a job with no link without giving it an openable one', () => {
    expect(one(run(old({ jobs: [oldJob('1', { apply_url: null })] })).db, 'select apply_url from jobs').apply_url).toBe('no-link:1');
  });
  it('keeps the furthest application when two rows were one posting, with both histories', () => {
    const { db, r } = run(old({
      jobs: [oldJob('1'), oldJob('2', { apply_url: 'https://jobs.lever.co/acme/1' })],
      applications: [{ id: 'a', job_id: '1', status: 'skipped' }, { id: 'b', job_id: '2', status: 'interviewing', submitted_at: at }],
      events: [{ application_id: 'a', to_status: 'skipped', at }, { application_id: 'b', from_status: 'oa', to_status: 'interviewing', at }],
    }));
    expect([r.applications, r.mergedApplications, r.events]).toEqual([1, 1, 2]);
    expect(one(db, 'select status, submitted_at from applications')).toEqual({ status: 'interview', submitted_at: '2026-11-01 00:00:00' });
  });
  it('never brings over an approval', () => { for (const s of ['approved', 'dry_run_ok', 'ready_for_review']) expect(mapStatus(s)).toBe('queued'); expect(mapStatus('submitting')).toBe('needs_you'); });
  it('stops on a status it does not know', () => { expect(() => mapStatus('mystery')).toThrow(/Unknown/); });
});
