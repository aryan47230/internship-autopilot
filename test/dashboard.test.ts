import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, saveJob, SCHEMA_VERSION, setSetting, type Db, type FoundJob } from '../packages/db/src/index.ts';
import { checker, Fits, jobDetail, listJobs, setStatus, setTriage, undoStatus } from '../apps/dashboard/src/jobs.ts';
import { allowedHost, createDashboard } from '../apps/dashboard/src/server.ts';
// @ts-expect-error plain browser JavaScript
import { esc, group, matches, places, prose, when } from '../apps/dashboard/public/view.js';

const none = { get: () => null };
let n = 0;
const add = (db: Db, over: Partial<FoundJob> = {}) => { n++; return saveJob(db, { company: 'Acme', role: 'Firmware Intern', location: 'Austin, TX', apply_url: `https://jobs.lever.co/acme/${n}`, platform: 'lever', board: 'acme', external_id: String(n), source: 'ats_direct', ...over }).id; };
const app = (db: Db, id: number) => db.prepare('select status, submitted_at from applications where job_id = ?').get(id) as { status: string; submitted_at: string | null } | undefined;

describe('jobs shown', () => {
  it('shows matches, marks visa limits, and leaves out other hidden and closed jobs', () => {
    const db = openDb(':memory:');
    const ok = add(db), visa = add(db, { hidden_reason: 'no visa sponsorship', sponsorship: 'refuses' });
    add(db, { hidden_reason: 'outside the US' });
    const closed = add(db); db.prepare(`update jobs set closed_at = '2026-01-01 00:00:00' where id = ?`).run(closed);
    expect(listJobs(db, none).map((j) => [j.id, j.limited]).sort()).toEqual([[ok, false], [visa, true]]);
    setStatus(db, closed, 'submitted');
    expect(listJobs(db, none).find((j) => j.id === closed)).toMatchObject({ stage: 'applied', closed: true });
  });
  it('never offers a link that is not a web address', () => {
    const db = openDb(':memory:'); const id = add(db);
    db.prepare(`update jobs set apply_url = 'javascript:alert(1)' where id = ?`).run(id);
    expect(listJobs(db, none)[0].url).toBeNull();
  });
});

describe('decisions', () => {
  it('saves, skips and brings back', () => {
    const db = openDb(':memory:'); const id = add(db);
    for (const s of ['saved', 'skipped', 'new'] as const) { setTriage(db, id, s); expect(listJobs(db, none)[0].stage).toBe(s); }
    expect(() => setTriage(db, 999, 'saved')).toThrow(/No such job/);
  });
  it('records an application, and undo removes it again', () => {
    const db = openDb(':memory:'); const id = add(db);
    setStatus(db, id, 'submitted'); expect(app(db, id)?.submitted_at).toBeTruthy();
    undoStatus(db, id); expect(app(db, id)).toBeUndefined();
    expect(() => undoStatus(db, id)).toThrow(/Nothing to undo/);
  });
  it('undo puts a queued match back in the queue', () => {
    const db = openDb(':memory:'); const id = add(db);
    db.exec(`insert into applications (id, job_id) values (7, ${id}); insert into events (application_id, to_status, actor) values (7, 'queued', 'system')`);
    setStatus(db, id, 'submitted'); undoStatus(db, id);
    expect(app(db, id)).toEqual({ status: 'queued', submitted_at: null });
    expect(() => undoStatus(db, id)).toThrow(/Nothing to undo/);
  });
  it('keeps the date you applied when the status moves on', () => {
    const db = openDb(':memory:'); const id = add(db);
    setStatus(db, id, 'submitted', new Date('2026-12-01T10:00:00Z')); setStatus(db, id, 'interview', new Date('2026-12-20T10:00:00Z'));
    expect(app(db, id)).toEqual({ status: 'interview', submitted_at: '2026-12-01 10:00:00' });
    undoStatus(db, id); expect(app(db, id)).toEqual({ status: 'submitted', submitted_at: '2026-12-01 10:00:00' });
    expect(jobDetail(db, new Fits(db), id)?.history).toHaveLength(1);
  });
  it('cannot approve or start a submission', () => {
    const db = openDb(':memory:'); const id = add(db);
    for (const s of ['approved', 'submitting', 'queued']) expect(() => setStatus(db, id, s as never)).toThrow(/by hand/);
  });
});

it('adds the new table and columns to a database made by the first version', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dash-')), file = join(dir, 'a.db');
  const first = openDb(file); const id = add(first);
  first.exec('drop trigger first_posted_insert; drop trigger first_posted_update; alter table jobs drop column first_posted_at; alter table jobs drop column page_read_at; alter table jobs drop column alert_waiting; drop table triage; pragma user_version = 1'); first.close();
  const db = openDb(file); setTriage(db, id, 'saved');
  expect([listJobs(db, none)[0].stage, db.pragma('user_version', { simple: true })]).toEqual(['saved', SCHEMA_VERSION]);
  expect(db.prepare('select first_posted_at = posted_at or posted_at is null as ok from jobs').get()).toEqual({ ok: 1 });
  db.close(); expect(new Database(file, { readonly: true }).close()).toBeTruthy(); rmSync(dir, { recursive: true });
});

it('says whether the checker is running', () => {
  const db = openDb(':memory:');
  expect(checker(db).on).toBe(false);
  setSetting(db, 'poller_heartbeat', Date.now()); expect(checker(db).on).toBe(true);
});

describe('server', () => {
  let server: Server | undefined;
  afterEach(() => { server?.close(); });
  async function start() {
    const db = openDb(':memory:'), id = add(db);
    server = createDashboard(db, new Fits(db)); await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const call = (method: string, path: string, headers: Record<string, string> = {}, body?: string) => new Promise<{ status: number; text: string }>((ok, no) => {
      const r = request({ port, host: '127.0.0.1', method, path, headers }, (res) => { let text = ''; res.on('data', (d) => { text += d; }).on('end', () => ok({ status: res.statusCode!, text })); }); r.on('error', no); r.end(body);
    });
    return { db, id, call };
  }
  it('answers this computer and refuses other addresses', async () => {
    const { call } = await start();
    expect((await call('GET', '/')).text).toContain('Autopilot jobs');
    expect((await call('GET', '/api/jobs')).status).toBe(200);
    expect((await call('GET', '/api/jobs', { host: 'evil.example' })).status).toBe(403);
    expect((await call('GET', '/../package.json')).status).toBe(404);
    expect(['localhost:3001', 'pc.tail1.ts.net', 'localhost.evil.com', 'ts.net.evil.com'].map((h) => allowedHost(h))).toEqual([true, true, false, false]);
  });
  it('accepts changes only from its own page', async () => {
    const { db, id, call } = await start();
    const body = JSON.stringify({ action: 'triage', value: 'saved' }), type = { 'content-type': 'application/json' };
    expect((await call('POST', `/api/jobs/${id}`, { 'content-type': 'text/plain' }, body)).status).toBe(403);
    expect((await call('POST', `/api/jobs/${id}`, { ...type, origin: 'https://evil.example' }, body)).status).toBe(403);
    expect((await call('POST', `/api/jobs/${id}`, type, JSON.stringify({ action: 'status', value: 'submitting' }))).status).toBe(400);
    expect((await call('POST', `/api/jobs/${id}`, type, body)).status).toBe(200);
    expect(listJobs(db, none)[0].stage).toBe('saved');
  });
});

describe('page helpers', () => {
  const now = new Date(2026, 11, 26, 15, 0);
  const j = (o = {}) => ({ id: 1, company: 'Acme', role: 'FPGA Intern', location: 'Austin, TX', terms: ['Summer 2027'], stage: 'new', limited: false, visa: 'unknown', posted: '2026-12-26 00:00:00', dayOnly: true, found: '2026-12-26 01:00:00', ...o });
  it('keeps a day-only date on that day in any time zone', () => {
    expect(group(j(), now)).toBe('Today'); expect(when(new Date(2026, 11, 25), now, true)).toBe('yesterday');
    expect(when(new Date(+now - 5 * 6e4), now)).toBe('5 min ago');
  });
  it('reads states and remote from a location', () => {
    expect(places('San Jose, California; Remote (US)')).toEqual(['Remote', 'CA']); expect(places('Austin, TX')).toEqual(['TX']); expect(places(null)).toEqual([]);
  });
  it('filters by words, place, term, date and visa limits', () => {
    expect(matches(j(), { q: 'fpga acme', place: 'TX', term: 'Summer 2027', posted: '1' }, now)).toBe(true);
    expect(matches(j({ posted: '2026-12-20 00:00:00' }), { posted: '1' }, now)).toBe(false);
    expect(matches(j({ limited: true }), {}, now)).toBe(false); expect(matches(j({ limited: true }), { visa: 'all' }, now)).toBe(true);
    expect(matches(j({ limited: true, stage: 'applied' }), {}, now)).toBe(true);
  });
  it('shows posting text as text, never as page code', () => {
    expect(prose('<img src=x onerror=alert(1)>\n• <b>One</b>')).not.toMatch(/<img|<b>/); expect(esc(`"'<`)).toBe('&quot;&#39;&lt;');
  });
});
