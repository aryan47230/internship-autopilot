import { describe, expect, it } from 'vitest';
import { openDb, saveJob, utc, type Db, type FoundJob } from '@autopilot/db';
import { queueAlert } from '../apps/worker/src/poller/alerts.ts';
import { judge, loadRules, rejudge } from '../apps/worker/src/poller/filter.ts';
import { duePages, savePage } from '../apps/worker/src/poller/pages.ts';
import { limitedCompanies, refusal, restriction, shareLimits, visaBlockers } from '../apps/worker/src/poller/visa.ts';
// @ts-expect-error plain browser script
import { group, matches, SORTS, UNDATED } from '../apps/dashboard/public/view.js';

const FILL = 'You will design, build and test new products with a small team of engineers. '.repeat(6);
const open = () => { const db = openDb(':memory:'); return { db, rules: loadRules(db) }; };
let n = 0;
const add = (db: Db, o: Partial<FoundJob> = {}) => { n++; return saveJob(db, { company: 'Acme', role: 'Firmware Intern', location: 'Austin, TX', apply_url: `https://acme.example/${n}`, platform: 'other', source: 'github_intern', ...o }).id; };
const row = (db: Db, id: number) => db.prepare('select hidden_reason, sponsorship, alert_waiting from jobs where id = ?').get(id);

describe('refusals, in real postings\' words', () => {
  it.each(['This position is not available to students on immigration visas', 'We do not offer employment-based immigration sponsorship for this program.', 'This program is not available to individuals working under OPT or CPT.', 'Permanent US work authorization required.',
    'Applicants must be authorized to work for any employer in the United States.', 'We are unable to accommodate temporary student work authorizations, including initial Curricular Practical Training (CPT).', 'Future sponsorship for work authorization is not available.',
    'The company does not intend to provide sponsorship for employment visa status (e.g., H-1B, TN, etc.) for this employment position.', 'Sponsorship: Not Available', 'Legally eligible to work in the United States now and in the future for any company.', 'Authorized to work in the U.S. now and in the future',
    "We’re unable to consider candidates who require sponsorship now or in the future.", 'This position is not eligible for F1 and J1 students.', 'It is not available for any work sponsorship.', 'This role is not eligible for candidates requiring VISA sponsorship.', 'The Company will not provide current or future sponsorship for this role.',
    'We are unable to offer any type of employment-based immigration sponsorship for this program', 'KBRA does not provide immigration-related sponsorship for this role.', 'Applicants must be permanently authorized to work in the US.', 'visa sponsorship or support is unavailable for this role',
    'This role is not open to visa sponsorship or transfer of visa sponsorship including those on OPT.', 'Dominion Energy cannot transfer or sponsor a work visa for this position.', 'Must not require the Company to file an employment-based immigration petition now or in the future.', 'Indefinite Work Authorization Required'])('refuses: %s', (t) => { expect(refusal(t)).toBeTruthy(); });
  it.each(['Must be authorized to work in the United States.', 'We sponsor US visas', 'We accept students eligible for CPT/OPT and we sponsor work visas for full-time positions.', "We do sponsor visas! However, we aren't able to sponsor visas for every role and every candidate.", 'Lucid may but is not obligated to sponsor foreign national employees.',
    'Full-time, permanent positions are eligible for a discretionary bonus.', 'Company-sponsored events, not meetings.', 'You may opt out of messages and will not be contacted.', 'Will you require sponsorship?', 'Applicants who need authorization through their university, such as CPT or OPT, are responsible for securing it.', 'The sponsor of a clinical trial does not pay for travel.'])('leaves alone: %s', (t) => { expect(refusal(t)).toBeNull(); });
  it('knows the immigration agency from a citizenship rule, and a clearance heading', () => {
    expect(restriction("Copart participates in the U.S. Citizenship and Immigration Services' E-Verify program (For U.S. applicants only).")).toBeNull();
    expect(restriction('Clearance: TS/SCI')).toBeTruthy(); expect(restriction('Clearance: None')).toBeNull();
  });
});

describe('the whole app uses the same check', () => {
  it('hides limits and defense employers from the list, unless you are a citizen', () => {
    const { rules } = open(), v = (c: object, r = rules) => judge({ company: 'Acme', role: 'Firmware Intern', location: 'Austin, TX', ...c }, r).hidden;
    expect(v({ description: 'This position requires access to export-controlled technology.' })).toBe('US citizens only');
    expect(v({ description: 'Sponsorship: Not Available' })).toBe('no visa sponsorship');
    expect(v({ company: 'Lockheed Martin' })).toBe('defense employer');
    expect(v({ company: 'Lockheed Martin' }, { ...rules, who: { needsSponsorship: false, citizen: true } })).toBeNull();
  });
  it('keeps a chip company\'s export license boilerplate on the list, but not in curated', () => {
    const { rules } = open(), t = 'This role may require an export license for candidates with citizenship in certain countries.';
    expect(judge({ company: 'Qualcomm', role: 'ASIC Intern', location: 'Austin, TX', description: t }, rules)).toMatchObject({ hidden: null, sponsorship: 'unknown' });
    expect(visaBlockers({ company: 'Qualcomm', sponsorship: 'unknown', quote: null, text: t }).join()).toMatch(/^Export license check/);
    expect(judge({ company: 'Acme', role: 'ASIC Intern', location: 'Austin, TX', description: `${t}\nApplicants must be U.S. persons.` }, rules).hidden).toBe('US citizens only');
  });
  it('treats an empty profile as needing a visa', () => { expect(open().rules.who.needsSponsorship).toBe(true); });
  it('judges saved jobs again: new limits hide, and an old mistake opens', async () => {
    const { db, rules } = open();
    const a = add(db, { description: `${FILL}\nSponsorship: Not Available` });
    const b = add(db, { role: 'FPGA Intern', description: `${FILL}\nDo you require sponsorship?`, sponsorship: 'refuses', sponsorship_quote: 'require sponsorship', hidden_reason: 'no visa sponsorship' });
    const c = add(db, { role: 'ASIC Intern', sponsorship: 'refuses', hidden_reason: 'no visa sponsorship' }); // a list said so
    await rejudge(db, rules);
    expect([a, b, c].map((id) => row(db, id))).toMatchObject([{ hidden_reason: 'no visa sponsorship', sponsorship: 'refuses' }, { hidden_reason: null, sponsorship: 'unknown' }, { hidden_reason: 'no visa sponsorship' }]);
  });
  it('counts a limit on one copy for every copy', () => {
    const { db, rules } = open();
    const a = add(db); add(db, { sponsorship: 'citizens_only', hidden_reason: 'US citizens only' });
    expect(queueAlert(db, a, 'hardware')).toBe(false);
    expect(shareLimits(db, rules)).toBe(1); expect(row(db, a)).toMatchObject({ hidden_reason: 'US citizens only' });
  });
  it('is wary of a company whose other postings mostly refuse', () => {
    const { db } = open();
    for (let i = 0; i < 3; i++) add(db, { role: `Role ${i} Intern`, description: FILL, sponsorship: 'refuses' });
    const quiet = add(db, { description: FILL });
    expect([...limitedCompanies(db).values()][0]).toMatch(/^3 of 4 Acme postings/); expect(queueAlert(db, quiet, 'hardware')).toBe(false);
  });
});

describe('phone alerts wait until the posting was read', () => {
  const wait = (text: string | null, found = new Date()) => {
    const { db, rules } = open(), id = add(db);
    expect(queueAlert(db, id, 'hardware')).toBe(false); expect(row(db, id)).toMatchObject({ alert_waiting: 1 });
    db.prepare('update jobs set found_at = ? where id = ?').run(utc(found), id);
    savePage(db, duePages(db).find((j) => j.id === id)!, { closed: false, date: null, description: text }, rules);
    return { sent: (db.prepare('select count(*) as n from alerts').get() as { n: number }).n, job: row(db, id) };
  };
  it('sends one that passes', () => { expect(wait(FILL)).toMatchObject({ sent: 1, job: { alert_waiting: 0 } }); });
  it('drops one with a limit', () => { expect(wait(`${FILL}\nUS citizens only.`)).toMatchObject({ sent: 0, job: { hidden_reason: 'US citizens only' } }); });
  it('keeps waiting when the page has no description, and gives up on old news', () => {
    expect(wait(null)).toMatchObject({ sent: 0, job: { alert_waiting: 1 } }); expect(wait(FILL, new Date(Date.now() - 3 * 86_400_000))).toMatchObject({ sent: 0 });
  });
});

describe('the page', () => {
  const j = (o: object) => ({ company: 'A', role: 'B', location: null, terms: [], stage: 'new', visa: 'unknown', limited: false, unread: false, found: '2027-01-01 00:00:00', posted: null, ...o });
  const shows = (o: object, visa: string) => matches(j(o), { visa });
  it('never shows a job with an unconfirmed date as new', () => {
    const u = j({ undated: true, posted: '2027-01-01 15:00:00', id: 2 }), old = j({ posted: '2026-11-01 00:00:00', id: 1 }), now = new Date('2027-01-01T16:00:00Z');
    expect([group(u, now), matches(u, { posted: 7 }, now), matches(u, {}, now)]).toEqual([UNDATED, false, true]);
    expect([u, old].sort(SORTS.new)).toEqual([old, u]);
  });
  it('leaves out limits and unchecked jobs until you ask', () => {
    expect([shows({}, ''), shows({ limited: true }, ''), shows({ unread: true }, '')]).toEqual([true, false, false]);
    expect([shows({ unread: true }, 'unread'), shows({}, 'unread'), shows({ limited: true, unread: true }, 'unread')]).toEqual([true, false, false]);
    expect([shows({ limited: true }, 'all'), shows({ unread: true }, 'all')]).toEqual([true, true]);
    expect(shows({ unread: true, stage: 'saved' }, '')).toBe(true); // what you saved never disappears
  });
});
