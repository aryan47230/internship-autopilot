import { describe, expect, it } from 'vitest';
import { copiesOf, copyKey, dateBlockers, degreeBlocker, graduationBlocker, minGpa, postingVerdict, type Me, type Posting } from '../apps/worker/src/poller/curated.ts';
import { defenseEmployer, visaBlockers } from '../apps/worker/src/poller/visa.ts';
import { duePages, readPage, readPages, savePage, SlowDown } from '../apps/worker/src/poller/pages.ts';
import { Lane } from '../apps/worker/src/poller/http.ts';
import { loadRules } from '../apps/worker/src/poller/filter.ts';
import { datesFromHtml, isoDay } from '../apps/worker/src/ingest/jd-fetch.ts';
import { openDb, saveJob, type Db, type FoundJob } from '../packages/db/src/index.ts';
import { Curator, Fits, listJobs, setStatus, setTriage } from '../apps/dashboard/src/jobs.ts';

const me: Me = { grad: { year: 2028, month: 5 }, gpa: null, needsSponsorship: true, targetYear: 2027 };
const now = new Date('2026-12-27T18:00:00Z');
const FILL = 'You will design, build and test firmware with a small team of engineers, write clear documentation, review the work of others, and present what you learned at the end of the summer. Our interns own real projects from the first week. '.repeat(3);
const job = (o: Partial<Posting> = {}): Posting => ({ company: 'Acme', role: 'Firmware Intern', location: 'Austin, TX', description: `${FILL}\nCurrently pursuing a Bachelor's degree.`, sponsorship: 'unknown', sponsorship_quote: null, hidden_reason: null, closed_at: null, ...o });
const blocked = (text: string, o: Partial<Posting> = {}) => postingVerdict(job({ description: `${FILL}\n${text}`, ...o }), me).blockers;
const dated = (posted: string | null, o = {}) => ({ id: 1, company: 'Acme', role: 'Hardware Intern', posted_at: posted, first_posted_at: posted, found_at: '2026-12-27 01:00:00', ...o });

it('passes a clean posting', () => { expect(postingVerdict(job(), me)).toEqual({ blockers: [], checks: [] }); });

describe('1. new, not a repost', () => {
  it('accepts the last 7 days and nothing older', () => {
    expect(dateBlockers(dated('2026-12-26 09:00:00'), [], 2027, now)).toEqual([]);
    expect(dateBlockers(dated('2026-12-20 00:00:00', { found_at: '2026-12-21 00:00:00' }), [], 2027, now)).toEqual([]);
    expect(dateBlockers(dated('2026-12-18 00:00:00', { found_at: '2026-12-18 05:00:00' }), [], 2027, now)).toEqual(['Not new, first posted Dec 18, 2026']);
  });
  it('uses the day we first saw it, or an earlier date from any source', () => {
    expect(dateBlockers(dated('2026-12-26 00:00:00', { found_at: '2026-12-10 00:00:00' }), [], 2027, now)).toEqual(['Repost, first posted Dec 10, 2026']);
    expect(dateBlockers(dated('2026-12-26 00:00:00', { first_posted_at: '2026-11-03 00:00:00' }), [], 2027, now)).toEqual(['Repost, first posted Nov 3, 2026']);
  });
  it('allows 2 days between sources before calling it a repost', () => {
    expect(dateBlockers(dated('2026-12-26 00:00:00', { first_posted_at: '2026-12-24 00:00:00' }), [], 2027, now)).toEqual([]);
    expect(dateBlockers(dated('2026-12-26 00:00:00', { first_posted_at: '2026-12-23 00:00:00' }), [], 2027, now)).toHaveLength(1);
  });
  it('finds an earlier copy with another year or season in its title, in this hiring cycle only', () => {
    const j = dated('2026-12-26 00:00:00', { role: 'Hardware Intern - Summer 2027' });
    const copy = (d: string) => dated(d, { id: 2, company: 'Acme, Inc.', role: '2027 Hardware Intern', found_at: d });
    const all = (d: string) => copiesOf([j, copy(d)]).get(copyKey(j.company, j.role))!;
    expect(all('2026-10-01 00:00:00')).toHaveLength(2);
    expect(dateBlockers(j, all('2026-10-01 00:00:00'), 2027, now)).toEqual(['Repost, first posted Oct 1, 2026']);
    expect(dateBlockers(j, all('2026-02-01 00:00:00'), 2027, now)).toEqual([]);
    expect(copyKey('Acme', 'Artificial Intelligence (AI) Co-Op')).toBe(copyKey('Acme', 'Artificial Intelligence Co-op'));
    expect(copyKey('Acme', 'C++ Intern')).not.toBe(copyKey('Acme', 'C Intern'));
  });
  it('treats a title that still names an older year as a repost', () => {
    expect(dateBlockers(dated('2026-12-26 00:00:00', { role: 'US 2026 Hardware Intern' }), [], 2027, now)).toEqual(['Repost: the title still says 2026']);
    expect(dateBlockers(dated('2026-12-26 00:00:00', { role: 'Intern, 2026-2027' }), [], 2027, now)).toEqual([]);
  });
});

describe('2. undergraduate', () => {
  it.each(['We are hiring a graduate intern for this team.', 'Currently pursuing a graduate degree in Electrical Engineering.', 'PhD students preferred.', 'PhD required.', "Master's degree required.", 'Currently pursuing a M.S. or Ph.D. in Computer Science or a related technical field', 'It is intended for current PhD students and recent PhD graduates.', "Currently pursuing an MBA or a master’s degree in Business Analytics, with a bachelor’s degree in Engineering", "Completed Master’s or PhD in a STEM subject, following a Bachelor’s degree in Physics"])('blocks: %s', (t) => { expect(degreeBlocker('Hardware Intern', t)).toMatch(/Master|PhD/); });
  it.each(["PhD students preferred, Bachelor's students welcome.", 'Rising senior undergraduate or graduate student pursuing a degree in CS.', 'Undergraduate intern program.', 'You will learn from PhD researchers.', 'Pursuing a B.S. or M.S. in EE.', 'Pursuing a BS, MS, or PhD degree in Robotics.', 'Currently enrolled in a four year or graduate-level academic program.'])('allows: %s', (t) => { expect(degreeBlocker('Hardware Intern', t)).toBeNull(); });
  it('reads the title', () => {
    for (const t of ['PhD Hardware Intern', 'Graduate Hardware Intern', "Master's Intern"]) expect(degreeBlocker(t, "Bachelor's")).toBeTruthy();
    for (const t of ['Undergraduate Hardware Intern', 'New Graduate and Intern Program', 'BS/MS Intern']) expect(degreeBlocker(t, '')).toBeNull();
  });
});

describe('3. work authorization', () => {
  it.each(["We won't sponsor visas for this role.", 'No sponsorship now or in the future.', 'We are unable to offer visa sponsorship.', 'This is not a position for which sponsorship will be provided.', 'Individuals with temporary visas such as E, F-1, H-1, H-2, L, B, J, or TN or who need sponsorship for work authorization now or in the future, are not eligible for hire.', 'Must be authorized to work without sponsorship now or in the future.'])('blocks no sponsorship: %s', (t) => { expect(blocked(t).join()).toMatch(/No visa sponsorship/); });
  it.each(['Must be a U.S. citizen.', 'US citizens and green card holders only.', 'Open to lawful permanent residents.', 'Ability to obtain a security clearance.', 'Experience working in an ITAR environment.', 'This role is subject to EAR.',
    'This position requires access to export-controlled technology.', 'U.S. Person status is required.', 'We cannot hire candidates who are not US citizens.',
    'All qualified applicants will receive consideration without regard to race, but must be U.S. persons under ITAR.'])('blocks: %s', (t) => { expect(blocked(t).join()).toMatch(/Citizenship, clearance or export control/); });
  it.each(['Will you now or in the future require sponsorship for an employment visa?', 'Will you now or in the future require visa sponsorship (e.g. H-1B)? *', 'Do you require sponsorship now or in the future', 'Are you a U.S. citizen or permanent resident?',
    'I will now or in the future require sponsorship (Yes/No)', 'We consider applicants regardless of U.S. citizenship status.', 'No security clearance is required.', 'Medical clearance is required before the start date.', 'Keep an ear out for updates.', 'CPF contributions for Singapore Citizens and Permanent Residents.',  'Must be authorized to work in the United States.', 'We do sponsor and take over sponsorship of employment visas for this role.'])('does not block: %s', (t) => { expect(blocked(t)).toEqual([]); });
  it('a question that an older reading took for a refusal does not block', () => {
    expect(blocked('Do you require sponsorship now or in the future', { sponsorship: 'refuses', sponsorship_quote: 'require sponsorship' })).toEqual([]);
    expect(blocked('', { sponsorship: 'refuses' })).toEqual(['No visa sponsorship, by the job list']);
  });
  it('blocks defense employers by whole word', () => {
    for (const c of ['Lockheed Martin', 'Northrop Grumman', 'Raytheon', 'RTX', 'General Dynamics Mission Systems', 'L3Harris', 'BAE Systems', 'Leidos', 'SAIC', 'Booz Allen Hamilton', 'Anduril Industries', 'Huntington Ingalls Industries', 'MIT Lincoln Laboratory', 'Sandia National Laboratories', 'Los Alamos National Laboratory',
      'Lawrence Livermore National Laboratory', 'Argonne National Laboratory', 'CACI', 'Sierra Nevada Corporation', 'AeroVironment', 'Aerojet Rocketdyne', 'Textron', 'Collins Aerospace', 'ManTech', 'Peraton', 'Shield AI', 'SPX Communication Technologies', 'TCI International', 'Applied Research Associates', 'Johns Hopkins APL', 'Johns Hopkins University Applied Physics Laboratory', 'MITRE']) expect(defenseEmployer(c), c).toBeTruthy();
    for (const c of ['Saica', 'Mitrex', 'Baer', 'Cacique', 'Mantechnology', 'Johns Hopkins University', 'Shield', 'Dartxr']) expect(defenseEmployer(c), c).toBeNull();
    expect(visaBlockers({ company: 'Anduril', sponsorship: 'unknown', quote: null, text: '' })).toEqual(['Defense or export-controlled employer (Anduril)']);
  });
});

describe('4. other roadblocks', () => {
  it.each(['Graduating between June 2027 and December 2027.', 'Must graduate by December 2027.', 'Expected graduation date of Fall 2028 or later.', 'Graduating in 2027.', 'Expected graduation: December 2026 - June 2027', 'Must be graduating before May 2028.'])('blocks: %s', (t) => { expect(graduationBlocker(t, me.grad)).toMatch(/leave out May 2028/); });
  it.each(['Graduating between December 2027 and June 2028.', 'Graduation date of December 2027 or later', 'Must graduate before Summer 2028.', 'graduating and obtaining their degree by June of 2028', 'Student graduating in December 2027 or May/December 2028', 'Graduating in Fall/Winter 2027 or Spring/Summer 2028.', 'expected graduation date of Spring 2028 or earlier',
    'The internship is open for students graduating in 2027 and early 2028.', 'Our Summer 2027 internship is for students graduating in 2028.', 'Applicants who have graduated before September 2027 will not be considered.', 'Within one year of undergraduate graduation (December 2027 – May 2028)', 'The internship runs June 2027 to August 2027.', 'Desired graduation date: Summer 2028, 2029 or 2030', 'Seniors graduating in May 2027 are welcome to apply', 'If you are starting a graduate degree program in Fall of 2027, apply elsewhere.', 
    "Bachelor's students graduating by June 2028.\nMaster's students graduating by December 2027."])('allows: %s', (t) => { expect(graduationBlocker(t, me.grad)).toBeNull(); });
  it('compares a minimum GPA with yours, and only notes it when yours is unknown', () => {
    expect([minGpa('Cumulative GPA of 3.0 or higher.')?.gpa, minGpa('3.7 GPA Minimum')?.gpa, minGpa('a minimum GPA of 3.5/4.0')?.gpa, minGpa('Strong GPA')]).toEqual([3, 3.7, 3.5, null]);
    const v = (gpa: number | null, t = 'Minimum GPA of 3.5.') => postingVerdict(job({ description: `${FILL}\n${t}` }), { ...me, gpa });
    expect(v(null)).toEqual({ blockers: [], checks: ['Check: minimum GPA 3.5, and yours isn’t in your profile'] });
    expect(v(3.2).blockers).toEqual(['Minimum GPA 3.5, above yours']);
    expect(v(3.6)).toEqual({ blockers: [], checks: [] });
    expect(v(3.2, 'Preferred GPA 3.5 or higher').blockers).toEqual([]);
  });
  it('blocks places abroad, closed postings and anything your settings hide', () => {
    expect(blocked('', { location: 'Toronto, Canada' })).toEqual(['Outside the US: Toronto, Canada']);
    expect(blocked('', { closed_at: '2026-12-27 00:00:00' })).toEqual(['Closed']);
    expect(blocked('', { hidden_reason: 'term: Winter 2027' })).toEqual(['Hidden by your search settings: term: Winter 2027']);
  });
  it('does not trust a posting it could not read', () => { expect(postingVerdict(job({ description: null }), me).blockers.join()).toMatch(/No readable description/); });
});

describe('employer dates', () => {
  it('reads each kind of date', () => {
    expect(['2026-12-05T10:00:00Z', 'Dec 5, 2026', '5 December 2026', '12/5/26', '12/05/2026', 'soon'].map(isoDay)).toEqual([...Array(5).fill('2026-12-05'), null]);
    expect(datesFromHtml('<script type="application/ld+json">{"datePosted":"2026-12-20"}</script>')).toBe('2026-12-20');
    expect(datesFromHtml('<span data-careersite-propertyid="date"> Nov 30, 2026 </span>')).toBe('2026-11-30');
    expect(datesFromHtml('<b>Posting Start Date:</b> <span>12/1/26</span> "datePosted":"2026-12-20"')).toBe('2026-12-01');
  });
  it('reads a Workday page, and treats only a missing page as closed', async () => {
    const url = 'https://acme.wd1.myworkdayjobs.com/Ext/job/Austin/Intern_R1';
    const reply = (status: number, body: unknown = {}) => async (asked: string) => { expect(asked).toContain('/wday/cxs/acme/Ext/job/'); return { status, etag: null, text: JSON.stringify(body) }; };
    expect(await readPage(url, reply(200, { jobPostingInfo: { startDate: '2026-11-02', jobDescription: '<p>Build things</p>' } }))).toEqual({ closed: false, date: '2026-11-02', description: 'Build things' });
    expect((await readPage(url, reply(404)))?.closed).toBe(true); expect(await readPage(url, reply(500))).toBeNull();
    await expect(readPage(url, reply(429))).rejects.toThrow(SlowDown);
    const lane = new Lane('workday', 1);
    await expect(readPage(url, async () => ({ status: 429, etag: null, text: '<script>window._cf_chl_opt = {}</script>' }), lane)).rejects.toThrow(SlowDown);
    expect(lane.pausedUntil - Date.now()).toBeGreaterThan(23 * 3_600_000);
  });
});

describe('in the database', () => {
  let n = 0;
  const add = (db: Db, o: Partial<FoundJob> = {}, at = new Date()) => { n++; return saveJob(db, { company: 'Acme', role: `Firmware Intern ${n}`, location: 'Austin, TX', apply_url: `https://acme.example/${n}`, platform: 'other', description: job().description, source: 'github_intern', posted_at: new Date().toISOString().slice(0, 19).replace('T', ' '), ...o }, at).id; };
  const rows = async (db: Db) => { const c = new Curator(db); await c.update(); return new Map(listJobs(db, new Fits(db), c).map((j) => [j.id, j])); };
  it('keeps the earliest date when a posting is refreshed', () => {
    const db = openDb(':memory:'), id = add(db, { posted_at: '2026-10-01 00:00:00' });
    const first = () => (db.prepare('select first_posted_at f from jobs where id = ?').get(id) as { f: string }).f;
    db.prepare(`update jobs set posted_at = '2026-12-26 00:00:00' where id = ?`).run(id); expect(first()).toBe('2026-10-01 00:00:00');
    saveJob(db, { company: 'Acme', role: 'x', apply_url: `https://acme.example/${n}`, platform: 'other', source: 'github_intern', posted_at: '2026-09-01 00:00:00' }); expect(first()).toBe('2026-09-01 00:00:00');
  });
  it('marks curated rows, and changes them after the next scan or an application', async () => {
    const db = openDb(':memory:'), id = add(db);
    expect((await rows(db)).get(id)).toMatchObject({ curated: true, blockers: [] });
    db.prepare(`update jobs set description = description || char(10) || 'Must be a U.S. citizen.' where id = ?`).run(id);
    expect((await rows(db)).get(id)?.blockers).toHaveLength(1);
    const other = add(db); setTriage(db, other, 'saved'); expect((await rows(db)).get(other)?.curated).toBe(true);
    setStatus(db, other, 'submitted'); expect((await rows(db)).get(other)?.blockers).toEqual(['You already applied']);
  });
  it('reads new pages once a day and applies what they say', () => {
    const db = openDb(':memory:'), id = add(db, { description: null }), old = add(db, { posted_at: '2026-01-01 00:00:00' });
    const due = duePages(db); expect(due.map((j) => j.id)).toEqual([id]); expect(old).not.toBe(id);
    savePage(db, due[0], { closed: false, date: '2026-10-05', description: `${FILL} Must be a U.S. citizen.` }, loadRules(db));
    expect(db.prepare('select posted_at, sponsorship, hidden_reason from jobs where id = ?').get(id)).toMatchObject({ posted_at: '2026-10-05 00:00:00', sponsorship: 'citizens_only', hidden_reason: 'US citizens only' });
    expect(duePages(db)).toEqual([]);
  });
  it('stops at the first bot check instead of asking for the other jobs there', async () => {
    const db = openDb(':memory:'); let asked = 0;
    for (const i of [1, 2, 3]) add(db, { description: null, apply_url: `https://t${i}.wd1.myworkdayjobs.com/Ext/job/Austin/Intern_R${i}` });
    const fetcher = async () => { asked++; return { status: 429, etag: null, text: 'window._cf_chl_opt = {}' }; };
    expect(await readPages(db, () => loadRules(db), { fetcher })).toMatchObject({ read: 0, waiting: 1 }); expect(asked).toBe(1);
    expect(duePages(db)).toHaveLength(3);
  });
  it('leaves a job due when its site says slow down', async () => {
    const db = openDb(':memory:'), id = add(db, { description: null });
    expect(await readPages(db, () => loadRules(db), { fetcher: async () => ({ status: 429, etag: null, text: '' }) })).toMatchObject({ read: 0, waiting: 1 });
    expect(duePages(db).map((j) => j.id)).toEqual([id]);
  });
});
