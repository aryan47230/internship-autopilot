import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildCandidate, checkEligibility, DEFAULT_FIT_WEIGHTS, DEFAULT_PREFS, fitWeightsFrom, gradOnly, jobTerms, prefsFrom, scoreFit,
  sponsorshipSignals, termsIn, type Profile,
} from '../packages/core/src/index.ts';
import { parseSimplify } from '../apps/worker/src/ingest/simplify.ts';

const profile = JSON.parse(readFileSync(new URL('./fixtures/hardware-profile.json', import.meta.url), 'utf8')) as Profile;
const intl: Profile = { ...profile, work_authorization: { authorized_us: true, needs_sponsorship_now: false, needs_sponsorship_future: true, citizen: false } };
const who = (p: Profile) => { const c = buildCandidate(p); return { needsSponsorship: c.needsSponsorship, citizen: c.citizen }; };

const FIRMWARE_JD = `About the role
Firmware Engineering Intern, Summer 2027, on our battery management team for electric vehicles.
Responsibilities:
- Develop embedded C firmware for STM32 microcontrollers
- Debug SPI, I2C and CAN bus interfaces and write hardware-in-the-loop test benches
Requirements:
- Pursuing a Bachelor's in Electrical or Computer Engineering, graduating between December 2027 and June 2028
- Experience with C and Python
Preferred qualifications:
- Familiarity with FreeRTOS and Git
We are unable to sponsor visas for this position.`;

const WEB_JD = `Frontend Engineering Intern (Summer 2027)
Requirements: 3+ years of professional experience with React, Next.js, GraphQL, Kubernetes and AWS. Build marketing pages for our e-commerce marketplace.
Bachelor's degree in Computer Science.`;

describe('terms', () => {
  it.each([
    ['Summer 2027 SWE Intern', ['Summer 2027']], ["Fall '27 Co-op", ['Fall 2027']], ['2027 Summer Internship', ['Summer 2027']],
    ['Spring/Summer 2027 Co-op', ['Summer 2027', 'Spring 2027']], ['Intern (January – May 2027)', ['Spring 2027']],
    ['Intern, June-August 2027', ['Summer 2027']], ['Software Engineer Intern', []],
  ])('%s', (t, want) => expect(termsIn(t).sort()).toEqual([...want].sort()));
  it('prefers structured terms, then title, then list label, then description', () => {
    expect(jobTerms({ role: 'Intern', terms: ['Fall 2027'], season: 'Summer 2027' }).terms).toEqual(['Fall 2027']);
    expect(jobTerms({ role: 'Fall 2027 Intern', season: 'Summer 2027' }).terms).toEqual(['Fall 2027']);
    expect(jobTerms({ role: 'Intern', season: 'Off-season 2027' }).terms).toEqual(['Spring 2027', 'Fall 2027']);
    expect(jobTerms({ role: 'Intern', jd_text: 'This is a Spring 2027 co-op.' }).terms).toEqual(['Spring 2027']);
  });
});

describe('degree level', () => {
  it('hides Master\'s/PhD-only roles and keeps bachelor\'s ones', () => {
    expect(gradOnly({ role: 'ML Intern', degrees: ['PhD'] }).gradOnly).toBe(true);
    expect(gradOnly({ role: 'ML Intern', degrees: ["Bachelor's", "Master's"] }).gradOnly).toBe(false);
    expect(gradOnly({ role: 'PhD Research Intern, Computer Vision' }).gradOnly).toBe(true);
    expect(gradOnly({ role: "Master's Software Intern" }).gradOnly).toBe(true);
    expect(gradOnly({ role: 'Research Intern', jd_text: 'You are currently pursuing a PhD in EE.' }).gradOnly).toBe(true);
    expect(gradOnly({ role: 'Research Intern', jd_text: "Currently pursuing a Bachelor's, Master's or PhD in CS." }).gradOnly).toBe(false);
    expect(gradOnly({ role: 'Software Engineer Intern', jd_text: 'Pursuing a BS in Computer Science.' }).gradOnly).toBe(false);
  });
});

describe('sponsorship', () => {
  it.each([
    'We are unable to sponsor visas for this role.', 'This position does not offer visa sponsorship.', 'No sponsorship available.',
    'Candidates must be authorized to work in the US without current or future sponsorship.', 'Sponsorship is not available for this position.',
  ])('flags "%s"', (t) => expect(sponsorshipSignals(t).noSponsorship).toBe(true));
  it('does not flag roles that sponsor', () => expect(sponsorshipSignals('We sponsor H-1B visas for full-time conversions.').noSponsorship).toBe(false));
  it('detects citizenship / clearance', () => {
    expect(sponsorshipSignals('Must be a U.S. citizen to be considered.').citizenship).toBe(true);
    expect(sponsorshipSignals('Ability to obtain a security clearance is required.').citizenship).toBe(true);
  });
});

describe('eligibility', () => {
  it('keeps a no-sponsorship role with a flag by default, hides it when the toggle says so', () => {
    const job = { role: 'Firmware Engineering Intern', jd_text: FIRMWARE_JD };
    const kept = checkEligibility(job, DEFAULT_PREFS, who(intl));
    expect(kept.hidden).toBeNull();
    expect(kept.flags).toContain('🛂 no sponsorship');
    expect(checkEligibility(job, prefsFrom({ no_sponsorship: 'hide' }), who(intl)).hidden).toBe('no visa sponsorship');
    // Someone who never needs sponsorship isn't bothered with the flag.
    expect(checkEligibility(job, DEFAULT_PREFS, who(profile)).flags).toEqual([]);
  });
  it('filters by term, field and degree level', () => {
    expect(checkEligibility({ role: 'Summer 2026 SWE Intern' }, DEFAULT_PREFS, who(profile)).hidden).toMatch(/^term/);
    expect(checkEligibility({ role: 'Winter 2027 SWE Intern' }, DEFAULT_PREFS, who(profile)).hidden).toMatch(/^term/);
    expect(checkEligibility({ role: 'SWE Intern', terms: ['Fall 2027'] }, DEFAULT_PREFS, who(profile)).hidden).toBeNull();
    expect(checkEligibility({ role: 'Marketing Intern', terms: ['Summer 2027'] }, DEFAULT_PREFS, who(profile)).hidden).toMatch(/not an ECE\/CS/);
    expect(checkEligibility({ role: 'ML Intern', degrees: ['PhD'], terms: ['Summer 2027'] }, DEFAULT_PREFS, who(profile)).hidden).toMatch(/Master's\/PhD/);
    expect(checkEligibility({ role: 'ML Intern', degrees: ['PhD'], terms: ['Summer 2027'] }, prefsFrom({ exclude_grad_only: false }), who(profile)).hidden).toBeNull();
    expect(checkEligibility({ role: 'FPGA Intern', terms: ['Summer 2027'] }, prefsFrom({ fields: ['cs', 'ds'] }), who(profile)).hidden).toMatch(/ECE roles/);
    const unknown = checkEligibility({ role: 'Software Engineer Intern' }, DEFAULT_PREFS, who(profile));
    expect(unknown.hidden).toBeNull();
    expect(unknown.flags).toContain('term not stated');
    expect(checkEligibility({ role: 'Software Engineer Intern' }, prefsFrom({ keep_unknown_term: false }), who(profile)).hidden).toBe('term not stated');
  });
});

describe('weighted fit', () => {
  const me = buildCandidate(profile);
  it('scores a matching hardware role well above a mismatched one, with evidence per bucket', () => {
    const good = scoreFit({ company: 'Volt EV', role: 'Firmware Engineering Intern', jd_text: FIRMWARE_JD, location: 'Austin, TX' }, me);
    const bad = scoreFit({ company: 'ShopCo', role: 'Frontend Engineering Intern', jd_text: WEB_JD, location: 'New York, NY' }, me);
    expect(good.score).toBeGreaterThanOrEqual(80);
    expect(bad.score).toBeLessThan(55);
    expect(good.score - bad.score).toBeGreaterThan(30);
    expect(good.matched).toEqual(expect.arrayContaining(['Embedded C', 'Microcontrollers', 'CAN bus', 'Python']));
    expect(bad.missing).toEqual(expect.arrayContaining(['Next.js', 'GraphQL', 'Kubernetes']));
    expect(bad.red_flags).toContain('Asks for 3+ years');
    expect(good.buckets.map((b) => b.key)).toEqual(['skills', 'experience', 'responsibilities', 'education', 'domain', 'logistics']);
    for (const b of good.buckets) expect(b.evidence.length).toBeGreaterThan(0);
  });
  it('uses your weights: all weight on logistics makes skills irrelevant', () => {
    const w = fitWeightsFrom({ skills: 0, experience: 0, responsibilities: 0, education: 0, domain: 0, logistics: 10, red_flags: 0 });
    const r = scoreFit({ company: 'ShopCo', role: 'Frontend Engineering Intern', jd_text: WEB_JD, location: 'Remote' }, me, w, { wantedTerms: ['Summer 2027'] });
    expect(r.score).toBe(100);
    expect(fitWeightsFrom({ skills: 'x', domain: -1 })).toEqual(DEFAULT_FIT_WEIGHTS);
  });
  it('a no-sponsorship role loses logistics points only for someone who needs sponsorship', () => {
    const job = { company: 'Volt EV', role: 'Firmware Engineering Intern', jd_text: FIRMWARE_JD, location: 'Champaign, IL' };
    const a = scoreFit(job, buildCandidate(intl)).buckets.find((b) => b.key === 'logistics')!;
    const b = scoreFit(job, buildCandidate(profile)).buckets.find((b) => b.key === 'logistics')!;
    expect(a.points).toBeLessThan(b.points);
    expect(a.evidence.join(' ')).toMatch(/sponsorship/);
  });
});

describe('SimplifyJobs list', () => {
  const listings = JSON.parse(readFileSync(new URL('./fixtures/simplify-listings.json', import.meta.url), 'utf8'));
  it('keeps only the wanted terms and carries terms, degrees and sponsorship', () => {
    const rows = parseSimplify(listings, { terms: DEFAULT_PREFS.terms });
    expect(rows.length).toBeGreaterThan(15);
    for (const r of rows) expect(r.terms!.some((t) => DEFAULT_PREFS.terms.includes(t))).toBe(true);
    const phd = rows.find((r) => r.company === 'ByteDance' && /Perception/.test(r.role))!;
    expect(phd.degrees).toEqual(['PhD']);
    expect(phd.source).toBe('github-simplify');
    expect(phd.external_id).toMatch(/^simplify:/);
    expect(phd.date_posted).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const all = parseSimplify(listings);
    expect(all.find((r) => r.company === 'Axiomatic AI')!.no_sponsorship).toBe(true);
    expect(all.find((r) => r.company === 'Atomic Semi')!.citizenship_required).toBe(true);
    expect(all.find((r) => r.company === 'Teledyne')).toBeUndefined(); // closed listing
  });
});
