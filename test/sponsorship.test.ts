import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, db, postingUrlKey, shareSponsorship, tx, upsertJob } from '@autopilot/core';
import { fetchJd, fillMissingJds, jdFromHtml, jdSource } from '../apps/worker/src/ingest/jd-fetch.ts';
import { rescoreJobs } from '../apps/worker/src/rank.ts';
import { CITIZENSHIP_REAL, NO_SPONSORSHIP_REAL } from './fixtures/sponsorship-jds.ts';
import { freshDb, hasDb } from './helpers.ts';

describe('same posting, different rows', () => {
  it('reads the ATS job id from every URL shape the lists and boards use', () => {
    expect(postingUrlKey('https://boards.greenhouse.io/andurilindustries/jobs/5265158007')).toBe('gh:5265158007');
    expect(postingUrlKey('https://boards.greenhouse.io/andurilindustries/jobs/5265158007?gh_jid=5265158007')).toBe('gh:5265158007');
    expect(postingUrlKey('https://stokespace.com/careers/current-openings?gh_jid=6176786004')).toBe('gh:6176786004');
    expect(postingUrlKey('https://boards.greenhouse.io/embed/job_app?token=8175510')).toBe('gh:8175510');
    expect(postingUrlKey('https://jobs.lever.co/sonatype/304ed253-5aa5-446d-b644-491cf80d28eb/apply'))
      .toBe(postingUrlKey('https://jobs.lever.co/sonatype/304ed253-5aa5-446d-b644-491cf80d28eb'));
    expect(postingUrlKey('https://jobs.ashbyhq.com/hadrian-automation/2b0423c6-947d-4226-8d23-90743bd5e63e/application?embed=true'))
      .toBe('ashby:2b0423c6-947d-4226-8d23-90743bd5e63e');
    expect(postingUrlKey('https://caci.wd1.myworkdayjobs.com/en-US/External/job/Ashburn-VA-US/Software-Development-Intern---Summer-2027_333051'))
      .toBe(postingUrlKey('https://caci.wd1.myworkdayjobs.com/external/job/Ashburn-VA-US/Software-Development-Intern---Summer-2027_333051'));
  });

  it('shares a 🛂 / 🇺🇸 limit across copies of one posting, and only those', () => {
    const rows = [
      // SimplifyJobs copy ("Other"), the vanshb03 copy (🇺🇸), and the company board copy with a longer title
      { company: 'ViaSat', role: 'System Test Automation Engineer Intern', location: 'Germantown, MD', apply_url: 'https://viasat.wd1.myworkdayjobs.com/x/job/a_1', ci: false },
      { company: 'ViaSat Inc.', role: 'System Test Automation Engineer Intern', location: 'Germantown, Maryland, United States', apply_url: null, ci: true },
      { company: 'Sonatype', role: 'Software Engineer Intern', location: 'Atlanta, GA', apply_url: 'https://jobs.lever.co/sonatype/304ed253-5aa5-446d-b644-491cf80d28eb/apply', ci: false, ns: false },
      { company: 'Sonatype', role: 'Software Engineer Intern - 2027 Summer', location: 'Atlanta, GA - Hybrid', apply_url: 'https://jobs.lever.co/sonatype/304ed253-5aa5-446d-b644-491cf80d28eb', ci: false, ns: true },
      // Same title elsewhere: a different posting, left alone
      { company: 'ViaSat', role: 'System Test Automation Engineer Intern', location: 'Carlsbad, CA', apply_url: 'https://viasat.wd1.myworkdayjobs.com/x/job/b_2', ci: false },
    ];
    const out = shareSponsorship(rows, (r) => ({ noSponsorship: !!r.ns, citizenship: r.ci }));
    expect(out.map((o) => o.citizenship)).toEqual([true, true, false, false, false]);
    expect(out.map((o) => o.noSponsorship)).toEqual([false, false, true, true, false]);
  });
});

// Shapes of the employers' public feeds, as they answered in December 2026.
const FEEDS: Record<string, unknown> = {
  'https://q2ebanking.wd5.myworkdayjobs.com/wday/cxs/q2ebanking/Q2/job/Austin-Texas/XMLNAME-2027-Summer-Internship---Software-Engineer_REQ-12794':
    { jobPostingInfo: { title: '2027 Summer Internship - Software Engineer', jobDescription: `<p><i><span>${NO_SPONSORSHIP_REAL.q2}</span></i></p>` } },
  'https://boards-api.greenhouse.io/v1/boards/andurilindustries/jobs/5265158007':
    { title: '2027 Firmware Engineer Intern', content: `&lt;ul&gt;&lt;li&gt;${CITIZENSHIP_REAL.anduril}&lt;/li&gt;&lt;/ul&gt;` },
  'https://api.lever.co/v0/postings/sonatype/304ed253-5aa5-446d-b644-491cf80d28eb?mode=json':
    { descriptionPlain: 'At Sonatype...', lists: [{ text: 'Qualifications', content: '<li>Authorized to work in the United States without sponsorship</li>' }] },
  'https://api.ashbyhq.com/posting-api/job-board/hadrian-automation':
    { jobs: [{ id: '2b0423c6-947d-4226-8d23-90743bd5e63e', descriptionPlain: 'Must be a U.S. Person as defined by ITAR.' }, { id: 'other' }] },
};
const fakeFetch = (async (u: string) => {
  if (u in FEEDS) return new Response(JSON.stringify(FEEDS[u]), { headers: { 'content-type': 'application/json' } });
  if (u === 'https://careers.example.com/jobs/42') {
    return new Response(`<html><script type="application/ld+json">{"@type":"JobPosting","title":"Intern","description":"&lt;p&gt;${CITIZENSHIP_REAL.stratolaunch}&lt;/p&gt;"}</script></html>`);
  }
  return new Response('nope', { status: 404 });
}) as unknown as typeof fetch;

describe('reading JDs the lists leave out', () => {
  it('maps posting links to the public feed that has the description', () => {
    expect(jdSource('https://vanguard.wd5.myworkdayjobs.com/en-US/contractors_restricted/job/Dallas-TX/Co-op_182410')!.url)
      .toBe('https://vanguard.wd5.myworkdayjobs.com/wday/cxs/vanguard/contractors_restricted/job/Dallas-TX/Co-op_182410');
    expect(jdSource('https://job-boards.greenhouse.io/stratolaunch/jobs/5480612008')!.url).toBe('https://boards-api.greenhouse.io/v1/boards/stratolaunch/jobs/5480612008');
    expect(jdSource('https://jobs.lever.co/sonatype/304ed253-5aa5-446d-b644-491cf80d28eb/apply')!.url)
      .toBe('https://api.lever.co/v0/postings/sonatype/304ed253-5aa5-446d-b644-491cf80d28eb?mode=json');
    expect(jdSource('https://careers.example.com/jobs/42')!.kind).toBe('html');
  });

  it('pulls the description from each kind of feed', async () => {
    expect(await fetchJd('https://q2ebanking.wd5.myworkdayjobs.com/Q2/job/Austin-Texas/XMLNAME-2027-Summer-Internship---Software-Engineer_REQ-12794', fakeFetch)).toContain('unable to sponsor');
    expect(await fetchJd('https://boards.greenhouse.io/andurilindustries/jobs/5265158007', fakeFetch)).toContain('U.S. Person');
    expect(await fetchJd('https://jobs.lever.co/sonatype/304ed253-5aa5-446d-b644-491cf80d28eb/apply', fakeFetch)).toContain('without sponsorship');
    expect(await fetchJd('https://jobs.ashbyhq.com/hadrian-automation/2b0423c6-947d-4226-8d23-90743bd5e63e/application?embed=true', fakeFetch)).toContain('ITAR');
    expect(await fetchJd('https://careers.example.com/jobs/42', fakeFetch)).toContain('Green Card holder');
    expect(await fetchJd('https://careers.example.com/gone', fakeFetch)).toBeNull();
    expect(jdFromHtml('<html><body><div id="root"></div></body></html>')).toBeNull();
  });
});

const profile = JSON.parse(readFileSync(new URL('./fixtures/hardware-profile.json', import.meta.url), 'utf8'));
profile.links = { github: 'https://github.com/your-handle' };
profile.work_authorization = { authorized_us: true, needs_sponsorship_now: false, needs_sponsorship_future: true, citizen: false };

describe.runIf(hasDb)('list jobs without a JD', () => {
  beforeAll(async () => {
    await freshDb('autopilot_test_sponsorship');
    await db().query(`insert into profile (data) values ($1)`, [profile]);
  });
  afterAll(async () => { await closeDb(); });

  it('reads the JD once, flags the limit, and shares it with the other copy of the posting', async () => {
    const add = (j: any) => tx('system', (c) => upsertJob(c, { source: 'github-simplify', terms: ['Summer 2027'], ...j }));
    await add({ company: 'Q2', role: 'Software Engineer Intern', location: 'Austin, TX',
      apply_url: 'https://q2ebanking.wd5.myworkdayjobs.com/Q2/job/Austin-Texas/XMLNAME-2027-Summer-Internship---Software-Engineer_REQ-12794' });
    await add({ company: 'Anduril', role: 'Firmware Engineer Intern', location: 'Costa Mesa, CA', apply_url: 'https://boards.greenhouse.io/andurilindustries/jobs/5265158007' });
    // vanshb03's copy of the Anduril posting, under a slightly different name and title
    await add({ company: 'Anduril Industries', role: '2027 Firmware Engineer Intern', location: 'Costa Mesa, California', source: 'github-vanshb03', season: 'Summer 2027', apply_url: null });
    await add({ company: 'Gone Co', role: 'Software Engineer Intern', location: 'Remote', apply_url: 'https://careers.example.com/gone' });

    expect(await fillMissingJds({ fetchImpl: fakeFetch })).toEqual({ tried: 3, filled: 2 });
    expect(await fillMissingJds({ fetchImpl: fakeFetch })).toEqual({ tried: 0, filled: 0 }); // tried once only
    await rescoreJobs();
    const { rows } = await db().query(`select company, role, no_sponsorship, citizenship_required, flags from jobs order by company, role`);
    const by = (c: string) => rows.find((r) => r.company === c)!;
    expect(by('Q2')).toMatchObject({ no_sponsorship: true, citizenship_required: false });
    expect(by('Q2').flags).toContain('🛂 no sponsorship');
    expect(by('Anduril').citizenship_required).toBe(true);
    expect(by('Anduril Industries').citizenship_required).toBe(true);
    expect(by('Gone Co')).toMatchObject({ no_sponsorship: false, citizenship_required: false });
  });
});
