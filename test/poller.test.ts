import { describe, expect, it } from 'vitest';
import { openDb, addBoards, setSetting, type Board, type Db } from '../packages/db/src/index.ts';
import { couldBeInUS, gradYears, isInternRole, judge, trackOf, type Rules } from '../apps/worker/src/poller/filter.ts';
import { pollBoard, nextBoard } from '../apps/worker/src/poller/poll.ts';
import { ago, message, queueAlert, sendAlerts } from '../apps/worker/src/poller/alerts.ts';
import { boardsIn, LISTS, parseZapply, readOneList, unwrap } from '../apps/worker/src/poller/lists.ts';
import { blocksFor } from '../apps/worker/src/poller/common-crawl.ts';
import { Lane, type Get } from '../apps/worker/src/poller/http.ts';

const rules: Rules = { prefs: { terms: ['Summer 2027', 'Fall 2027'], keep_unknown_term: true, fields: ['cs', 'ece', 'ds'], exclude_grad_only: true, no_sponsorship: 'hide', citizenship_only: 'hide' }, who: { needsSponsorship: true, citizen: null }, gradYear: 2028, usOnly: true };
const all = (db: Db, q: string) => db.prepare(q).all() as any[];

describe('filter', () => {
  it('finds intern roles and skips full-time jobs about interns', () => {
    for (const t of ['Software Engineer Intern', 'Hardware Interns', 'Firmware Co-op', 'Student Researcher, ML']) expect(isInternRole(t), t).toBe(true);
    for (const t of ['Software Engineer, New Grad', 'International Sales Engineer', 'Internal Tools Engineer', 'Student Success Advisor', 'Internship Program Manager', 'University Recruiter']) expect(isInternRole(t), t).toBe(false);
    expect(isInternRole('Firmware Engineer', 'Internship')).toBe(true);
  });
  it('judges location, term, year, visa and graduation date', () => {
    const v = (c: object) => judge({ role: 'Firmware Engineer Intern', location: 'Austin, TX', ...c }, rules).hidden;
    expect(v({})).toBeNull();
    expect(v({ location: 'Bengaluru, India' })).toBe('outside the US');
    expect(v({ location: 'London; New York' })).toBeNull();
    expect(v({ role: 'Firmware Intern, Summer 2026' })).toBe('for 2026');
    expect(v({ role: 'Firmware Intern, Spring 2027' })).toBe('term: Spring 2027');
    expect(v({ role: 'Marketing Intern' })).toMatch(/ECE|your fields/);
    expect(v({ description: 'We are unable to sponsor visas for this role.' })).toBe('no visa sponsorship');
    expect(v({ description: 'U.S. citizenship is required.' })).toBe('US citizens only');
    expect(v({ description: 'Must be graduating between December 2026 and June 2027.' })).toMatch(/graduation/);
    expect(v({ description: 'Expected graduation date of Spring 2028 or later.' })).toBeNull();
  });
  it('drops roles that only sound technical, and German-style titles', () => {
    const v = (role: string, location: string | null = 'Austin, TX') => judge({ role, location }, rules).hidden;
    for (const r of ['Financial Planning Intern', 'Architectural Intern', 'Democracy, Speech & Technology Internship']) expect(v(r), r).toMatch(/ECE|your fields/);
    for (const r of ['Software Engineer Intern, Financial Data', 'Computer Architecture Intern', 'Motion Planning Intern']) expect(v(r), r).toBeNull();
    expect(v('Engineering Intern (f/m/d)', null)).toBe('outside the US');
  });
  it('reads graduation windows', () => {
    expect(gradYears('Graduating in 2027 or later')).toEqual({ min: 2027, max: 2099 });
    expect(gradYears('Must graduate no later than June 2027')).toEqual({ min: 2000, max: 2027 });
    expect(gradYears('The program starts in June 2027.')).toBeNull();
  });
  it('knows US locations from ones abroad', () => {
    for (const l of ['Remote', 'Cambridge, MA', 'US-CA-Menlo Park', null, 'Paris, TX', 'Wilmington, DE']) expect(couldBeInUS(l), String(l)).toBe(true);
    for (const l of ['Toronto, Canada', 'Remote - UK', 'Singapore', 'Darmstadt, DE', 'Lausanne']) expect(couldBeInUS(l), l).toBe(false);
  });
  it('picks a resume track', () => { expect([trackOf('FPGA Intern'), trackOf('Embedded Firmware Intern'), trackOf('Compiler Engineer Intern'), trackOf('Web Developer Intern')]).toEqual(['hardware', 'hardware', 'systems', 'software']); });
});

const NOW = new Date('2026-12-26T12:00:00Z');
/** Long enough to count as a description that could be read. */
const FILL = 'You will design, build and test new products with a small team of engineers. '.repeat(6);
const gh = (id: number, title: string, published = '2026-11-01T00:00:00Z') => ({ id, title, absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`, location: { name: 'Austin, TX' }, first_published: published, company_name: 'Acme', content: FILL });
function board(jobs: any[]) {
  const db = openDb(':memory:');
  addBoards(db, [{ platform: 'greenhouse', slug: 'acme' }], 'github');
  const state = { jobs, status: 200, asked: [] as string[] };
  const fetcher: Get = async (url, o) => {
    state.asked.push(url);
    if (state.status !== 200) return { status: state.status, etag: null, text: '' };
    const id = url.match(/jobs\/(\d+)/)?.[1];
    const etag = `v${JSON.stringify(state.jobs).length}`;
    if (!id && o?.etag === etag) return { status: 304, etag, text: '' };
    return { status: 200, etag, text: JSON.stringify(id ? state.jobs.find((j) => j.id === Number(id)) : { jobs: state.jobs }) };
  };
  const poll = (now = NOW) => pollBoard(db, all(db, 'select * from boards')[0] as Board, rules, undefined, fetcher, () => now);
  return { db, state, poll };
}

describe('polling a board', () => {
  it('stays quiet about old jobs on the first read, then alerts on the next new one', async () => {
    const t = board([gh(1, 'Firmware Intern'), gh(2, 'Account Executive')]);
    expect(await t.poll()).toMatchObject({ matches: 1, alerts: 0 });
    expect(all(t.db, 'select tier from boards')).toEqual([{ tier: 'hot' }]);
    expect(await t.poll()).toMatchObject({ status: 304 });
    t.state.jobs = [...t.state.jobs, gh(3, 'FPGA Intern', '2026-12-26T11:59:00Z'), gh(4, 'Recruiter')];
    expect(await t.poll()).toMatchObject({ alerts: 1 });
    expect(all(t.db, `select a.status, j.role from applications a join jobs j on j.id = a.job_id`)).toEqual([{ status: 'queued', role: 'FPGA Intern' }]);
    expect(await t.poll()).toMatchObject({ alerts: 0 });
  });
  it('does alert on a first read when the job was just published', async () => { expect(await board([gh(1, 'Firmware Intern', '2026-12-26T11:30:00Z')]).poll()).toMatchObject({ alerts: 1 }); });
  it('saves a filtered job with its reason and never alerts', async () => {
    const t = board([]); await t.poll();
    t.state.jobs = [{ ...gh(5, 'Firmware Intern'), content: 'We are unable to sponsor visas.' }];
    expect(await t.poll()).toMatchObject({ matches: 0, alerts: 0 });
    expect(all(t.db, 'select hidden_reason, sponsorship from jobs')).toEqual([{ hidden_reason: 'no visa sponsorship', sponsorship: 'refuses' }]);
  });
  it('sends one alert when a role is posted once per office', async () => {
    const t = board([]); await t.poll(); t.state.jobs = [gh(1, 'Firmware Intern'), gh(2, 'Firmware Intern')];
    expect(await t.poll()).toMatchObject({ matches: 2, alerts: 1 });
  });
  it('drops a board that never existed, but gives a known one more chances', async () => {
    const t = board([]); t.state.status = 404; await t.poll(); expect(all(t.db, 'select active from boards')[0].active).toBe(0);
    const u = board([]); await u.poll(); u.state.status = 404; await u.poll(); expect(all(u.db, 'select active from boards')[0].active).toBe(1);
    await u.poll(); await u.poll(); expect(all(u.db, 'select active from boards')[0].active).toBe(0);
  });
  it('keeps jobs open when a poll fails', async () => {
    const t = board([gh(1, 'Firmware Intern')]); await t.poll(); t.state.status = 500; await t.poll();
    expect(all(t.db, 'select closed_at from jobs')[0].closed_at).toBeNull();
  });
  it('asks hot boards every minute and quiet ones every 15', () => {
    const db = openDb(':memory:');
    addBoards(db, [{ platform: 'lever', slug: 'hot' }, { platform: 'lever', slug: 'quiet' }], 'github');
    db.exec(`update boards set tier = slug, last_polled_at = '2026-12-26 12:00:00', first_polled_at = '2026-12-26 12:00:00'`);
    const at = (s: number) => nextBoard(db, 'lever', new Set(), new Date(+NOW + s * 1000))?.slug ?? null;
    expect([at(30), at(61), at(901)]).toEqual([null, 'hot', 'hot']);
    expect(nextBoard(db, 'lever', new Set(['hot']), new Date(+NOW + 901_000))?.slug).toBe('quiet');
  });
});

describe('alerts', () => {
  it('retries a failed push and never sends twice', async () => {
    const t = board([gh(1, 'Firmware Intern', '2026-12-26T11:58:00Z')]); await t.poll();
    const sent: any[] = [];
    expect(await sendAlerts(t.db, async () => { throw new Error('offline'); }, () => NOW)).toBe(0);
    expect(await sendAlerts(t.db, async (m) => { sent.push(m); }, () => NOW)).toBe(1);
    expect(await sendAlerts(t.db, async (m) => { sent.push(m); }, () => NOW)).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: 'Acme: Firmware Intern', priority: 5, click: 'https://job-boards.greenhouse.io/acme/jobs/1' });
    expect(sent[0].message).toContain('Posted 2 min ago · use your hardware resume');
  });
  it('groups a burst into one push', async () => {
    const t = board(Array.from({ length: 8 }, (_, i) => gh(i + 1, `Firmware Intern ${i}`, '2026-12-26T11:58:00Z'))); await t.poll();
    let n = 0; expect(await sendAlerts(t.db, async () => { n++; }, () => NOW)).toBe(8); expect(n).toBe(1);
  });
  it('attaches the ready-made resume and still needs approval to submit', async () => {
    const t = board([gh(1, 'Firmware Intern')]); await t.poll();
    setSetting(t.db, 'base_resumes', { hardware: { path: '/r/hw.pdf', sha256: 'x' } });
    expect(queueAlert(t.db, 1, 'hardware')).toBe(true); expect(queueAlert(t.db, 1, 'hardware')).toBe(false);
    expect(all(t.db, 'select r.pdf_path from applications a join resume_versions r on r.id = a.resume_id')).toEqual([{ pdf_path: '/r/hw.pdf' }]);
    expect(() => t.db.exec(`update applications set status = 'submitting'`)).toThrow(/not approved/);
  });
  it('does not claim a time when a list gives only a day', () => {
    expect(ago('2026-12-26 00:00:00', NOW)).toBe('on 2026-12-26');
    expect(message({ job_id: 1, company: 'A', role: 'B', location: null, terms: null, apply_url: 'https://a.co', posted_at: '2026-12-26 00:00:00', found_at: '', sponsorship: 'unknown', resume: null, track: 'software' }, NOW).priority).toBe(4);
  });
});

describe('lists and discovery', () => {
  const md = '| Company | Role | Location | Posted | Visa | **Apply** |\n|--|--|--|--|--|--|\n| **Acme** | Firmware Intern | Austin, TX | 12m |  | [<img src="a.png" alt="Apply">](https://jobs.lever.co/acme/1?utm_source=zapply) |\n| **Beta** | Engineer I, New Grad | Reno, NV | First seen 2d | ✅ Sponsor | [<img src="a.png" alt="Apply">](https://jobs.ashbyhq.com/beta/2) |';
  it('reads Zapply rows', () => { expect(parseZapply(md, NOW)[0]).toEqual({ company: 'Acme', role: 'Firmware Intern', location: 'Austin, TX', url: 'https://jobs.lever.co/acme/1?utm_source=zapply', posted_at: '2026-12-26 11:48:00', closed: false }); });
  it('keeps only intern rows from a new-grad list, but learns every board', async () => {
    const db = openDb(':memory:');
    const list = LISTS.find((l) => l.source === 'github_newgrad_filtered' && l.name.startsWith('Zapply'))!;
    const r = await readOneList(db, list, rules, { left: 0 }, async () => ({ status: 200, etag: 'a', text: md }), NOW);
    expect(r).toMatchObject({ saved: 1, boards: 2, alerts: 0 });
    expect(all(db, 'select s.source, j.apply_url from jobs j join job_sightings s on s.job_id = j.id')).toEqual([{ source: 'github_newgrad_filtered', apply_url: 'https://jobs.lever.co/acme/1' }]);
  });
  it('finds boards in any text', () => { expect(boardsIn('see "https://boards.greenhouse.io/embed/job_app?for=Acme&amp;token=1" and https://jobs.ashbyhq.com/beta%20labs/1').map((b) => b.slug)).toEqual(['acme', 'beta labs']); });
  it('sees through a company page to its Greenhouse board', () => {
    const db = openDb(':memory:'); addBoards(db, [{ platform: 'greenhouse', slug: 'wehrtyou' }], 'github');
    db.exec(`update boards set site = 'hudsonrivertrading.com'`);
    expect(unwrap(db, 'https://www.hudsonrivertrading.com/careers/job/?gh_jid=55')).toEqual({ platform: 'greenhouse', board: 'wehrtyou', external_id: '55' });
    expect(unwrap(db, 'https://other.com/?gh_jid=56').board).toBeNull();
  });
  it('finds a site in the sorted Common Crawl index', async () => {
    const keys = [...Array.from({ length: 4000 }, (_, i) => `aa,site${String(i).padStart(5, '0')})/x 2026`), 'co,lever,jobs)/b 2026', 'co,lever,jobs)/z 2026', ...Array.from({ length: 4000 }, (_, i) => `zz,site${String(i).padStart(5, '0')})/x 2026`)];
    const idx = Buffer.from(keys.map((k, i) => `${k}\tcdx-00001.gz\t${i * 10}\t10\t${i}`).join('\n') + '\n');
    const blocks = await blocksFor('co,lever,jobs)/', 'x', idx.length, async (_, a, b) => idx.subarray(a, b + 1));
    expect(blocks.map((b) => b.offset)).toEqual([39990, 40000, 40010]); // plus the block before, which can hold the first keys
  });
  it('obeys Retry-After and backs off longer without one', () => { const l = new Lane('x', 1); expect(l.slowDown('120')).toBe(120_000); const m = new Lane('y', 1); expect(m.slowDown(null)).toBe(30_000); m.pausedUntil = 0; expect(m.slowDown(null)).toBe(60_000); });
  it('counts several refusals at once as one', () => { const l = new Lane('x', 1); for (let i = 0; i < 6; i++) l.slowDown(null); expect(l.pausedUntil - Date.now()).toBeLessThanOrEqual(30_000); l.pausedUntil = 0; expect(l.slowDown(null)).toBe(60_000); });
});
