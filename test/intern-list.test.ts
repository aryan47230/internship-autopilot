import { describe, expect, it } from 'vitest';
import { findDirect, openDb, sameOpening, saveJob, type Db, type FoundJob } from '@autopilot/db';
import { jobrightJd } from '../apps/worker/src/ingest/jd-fetch.ts';
import { postingVerdict } from '../apps/worker/src/poller/curated.ts';
import { loadRules } from '../apps/worker/src/poller/filter.ts';
import { LISTS, readOneList } from '../apps/worker/src/poller/lists.ts';
import { parseInternList } from '../apps/worker/src/ingest/intern-list.ts';

const page = (jobs: unknown[]) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { initialJobs: jobs } } })}</script>`;
const job = { id: '6a8ddb48a5639a4810328164', title: 'Firmware Intern', company: 'Acme ', location: 'Austin, TX', postedDate: Date.parse('2027-01-01T05:35:38Z'), applyUrl: 'https://jobright.ai/jobs/info/6a8ddb48a5639a4810328164?utm_source=1', qualifications: '1. C' };

describe('intern-list.com', () => {
  it('reads rows, with a clean link and the date the record was made, not the one it shows', () => {
    expect(parseInternList(page([job]))).toEqual([{ id: job.id, company: 'Acme', role: 'Firmware Intern', location: 'Austin, TX', url: `https://jobright.ai/jobs/info/${job.id}`, posted_at: '2026-08-25T18:13:28.000Z', qualifications: '1. C' }]);
    expect(parseInternList(page([{ ...job, id: 'x1' }]))[0].posted_at).toBeNull();
  });
  it('fails loudly when the page changes', () => {
    expect(() => parseInternList('<html></html>')).toThrow(/format/);
    expect(() => parseInternList(page([]))).toThrow(/format/);
  });
  it('cuts the company notes off a description, and keeps the visa flags', () => {
    const html = (flag: boolean) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: '<p>Build firmware.</p><p>Company H1B Sponsorship</p><p>Acme has sponsored 87 visas.</p>' })}</script><script>{"isCitizenOnly":${flag}}</script>`;
    expect(jobrightJd(html(false))).toBe('Build firmware.'); expect(jobrightJd(html(true))).toMatch(/U\.S\. citizens only/);
  });
});

describe('matching a list row to the employer\'s posting', () => {
  const same = (a: object, b: object) => sameOpening({ company: 'Acme, Inc.', role: 'Software Engineer Intern (Summer 2027)', location: 'Austin, TX; Reno, NV', ...a }, { company: 'Acme', role: '2027 Software Engineer Intern', location: 'Reno, Nevada', ...b });
  it('goes by company, title, term and city', () => {
    expect(same({}, {})).toBe(true); expect(same({ location: null }, {})).toBe(true); expect(same({ company: 'Acme Robotics' }, {})).toBe(true);
    expect(same({}, { location: 'Boston, MA' })).toBe(false); expect(same({}, { role: 'Hardware Engineer Intern' })).toBe(false); expect(same({ role: 'Software Engineer Intern Fall 2027' }, { role: 'Software Engineer Intern Summer 2027' })).toBe(false); expect(same({}, { company: 'Acmeware' })).toBe(false);
  });
  const ROW = 'https://jobright.ai/jobs/info/';
  const add = (db: Db, o: Partial<FoundJob>) => saveJob(db, { company: 'Acme', role: 'Firmware Intern', location: 'Austin, TX', apply_url: `${ROW}1`, platform: 'other', source: 'intern_list', ...o });
  const jobs = (db: Db) => db.prepare('select apply_url, board from jobs').all();
  it('lets the employer\'s posting take over a list row, whichever came first', () => {
    const db = openDb(':memory:'), a = add(db, {});
    const b = add(db, { apply_url: 'https://jobs.lever.co/acme/9', platform: 'lever', board: 'acme', external_id: '9', source: 'ats_direct' });
    expect(b).toEqual({ id: a.id, isNew: true }); expect(jobs(db)).toEqual([{ apply_url: 'https://jobs.lever.co/acme/9', board: 'acme' }]);
    expect(findDirect(db, { company: 'Acme', role: 'Firmware Intern', location: 'Austin, TX' })).toBe(a.id);
  });
  const list = LISTS.find((l) => l.indirect)!;
  const read = (db: Db, rows: unknown[], at: string) => readOneList(db, list, loadRules(db), { left: 0 }, async () => ({ status: 200, etag: null, text: page(rows) }), new Date(at));
  it('finds jobs without ever alerting, and keeps the filters', async () => {
    const db = openDb(':memory:'); add(db, { apply_url: 'https://acme.example/1', source: 'github_intern' });
    const id = (n: number) => `6b36000000000000000000${10 + n}`;
    await read(db, [job], '2027-01-01T12:00:00Z');
    expect(jobs(db)).toHaveLength(1); // already known from a better source
    expect(await read(db, [job], '2027-01-01T12:05:00Z')).toBeNull(); // not read more often than every ten minutes
    const r = await read(db, [job, { ...job, id: id(1), company: 'Beta' }, { ...job, id: id(2), company: 'Lockheed Martin' }, { ...job, id: id(3), company: 'Gamma', location: 'Toronto, ON, Canada' }, { ...job, id: id(4), company: 'Delta', qualifications: '1. applicants must be U.S. citizens.' }], '2027-01-02T12:00:00Z');
    expect(r).toMatchObject({ saved: 4, alerts: 0 });
    expect(db.prepare('select company, hidden_reason, alert_waiting from jobs where id > 1').all()).toEqual([['Beta', null], ['Lockheed Martin', 'defense employer'], ['Gamma', 'outside the US'], ['Delta', 'US citizens only']].map(([company, hidden_reason]) => ({ company, hidden_reason, alert_waiting: 0 })));
  });
  it('is never curated on its own', () => {
    const v = postingVerdict({ company: 'Acme', role: 'Firmware Intern', location: 'Austin, TX', description: 'You will design and test new products. '.repeat(12), sponsorship: 'unknown', sponsorship_quote: null, hidden_reason: null, closed_at: null, apply_url: `${ROW}1` }, { grad: null, gpa: null, needsSponsorship: true, targetYear: 2027 });
    expect(v.blockers).toEqual(['Only seen on intern-list.com, whose posting dates can’t be trusted']);
  });
});
