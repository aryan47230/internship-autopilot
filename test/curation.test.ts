import { describe, expect, it } from 'vitest';
import { curate, curationProfile, earlierSightings, futureSponsorQuestion, gpaMinimum, graduationWindow, outsideUS, staleTitleYear, type CurationJob } from '@autopilot/core';
import { parseLooseDate, postingMetaFromHtml, postingMetaSource } from '../apps/worker/src/ingest/posting-dates.ts';

const now = new Date('2026-12-27T15:00:00Z');
const me = { needsSponsorship: true, citizen: false, gradMonth: 5, gradYear: 2028, gpa: 3.5 };
const opts = { now, targetYear: 2027 };
const base: CurationJob = {
  company: 'Primordiant', role: 'Hardware Engineering Intern', location: 'San Jose, CA', terms: ['Summer 2027'],
  jd_text: 'Pursuing a B.S. in Electrical Engineering. Experience with Python and oscilloscopes.',
  first_seen_anywhere: '2026-12-24T10:00:00Z', date_posted: '2026-12-23',
};

describe('Specially curated', () => {
  it('passes a new undergrad role with no limits', () => {
    const c = curate(base, me, opts);
    expect(c.blockers).toEqual([]);
    expect(c.curated).toBe(true);
    expect(c.originalPostedAt?.toISOString().slice(0, 10)).toBe('2026-12-23');
  });

  it('traces a re-listed posting to its first date (Design Ready Controls: lists Dec 26, employer Dec 18)', () => {
    const c = curate({ ...base, first_seen_anywhere: '2026-12-26T08:00:00Z', date_posted: '2026-12-26',
      posting_meta: { posted_at: '2026-12-18', posted_from: 'schema.org datePosted' } }, me, opts);
    expect(c.curated).toBe(false);
    expect(c.blockers[0]).toMatch(/^repost: first posted Dec 18, 2026/);
  });

  it('catches an earlier copy of the same posting in the same cycle', () => {
    const rows = [
      { company: 'Landis+Gyr', role: 'Hardware Engineering Intern - Summer 2027', terms: ['Summer 2027'], first_seen_anywhere: '2026-11-20T00:00:00Z' },
      { company: 'Landis+Gyr Inc.', role: 'Hardware Engineering Intern', terms: ['Summer 2027'], first_seen_anywhere: '2026-12-25T00:00:00Z' },
      { company: 'Landis+Gyr', role: 'Hardware Engineering Intern', terms: ['Summer 2026'], first_seen_anywhere: '2025-12-01T00:00:00Z' },
    ];
    const e = earlierSightings(rows);
    expect(e[1]?.toISOString().slice(0, 10)).toBe('2026-11-20');   // last cycle's Summer 2026 copy doesn't count
    expect(e[0]).toBeNull();
    const c = curate({ ...base, company: 'Landis+Gyr', first_seen_anywhere: '2026-12-25T00:00:00Z', date_posted: null }, me, { ...opts, earlierSighting: e[1] });
    expect(c.blockers.some((b) => b.startsWith('repost'))).toBe(true);
  });

  it('flags a title still naming last year (TetraMem "US 2026 Hardware - Digital Intern")', () => {
    expect(staleTitleYear('US 2026 Hardware - Digital Intern', 2027, [])).toBe(2026);
    expect(staleTitleYear('Co-op Fall 2026 - Spring 2027', 2027, ['Spring 2027'])).toBeNull();
    expect(curate({ ...base, role: 'US 2026 Hardware - Digital Intern', terms: [] }, me, opts).blockers).toContain('repost: title still says 2026');
  });

  it('blocks grad-only roles (Astera "Custom Silicon" graduate intern)', () => {
    const c = curate({ ...base, company: 'Astera Labs', jd_text: 'Currently pursuing a graduate degree in Electrical Engineering or Computer Engineering.' }, me, opts);
    expect(c.blockers.some((b) => b.startsWith('grad students only'))).toBe(true);
    expect(curate({ ...base, role: 'Graduate Intern, Analog Design' }, me, opts).curated).toBe(false);
  });

  it('blocks no-sponsorship, citizenship and export-controlled work', () => {
    expect(curate({ ...base, jd_text: 'We are unable to sponsor visas now or in the future.' }, me, opts).blockers).toContain('no visa sponsorship');
    expect(curate({ ...base, citizenship_required: true }, me, opts).blockers).toContain('US citizens / clearance only');
    expect(curate({ ...base, company: 'SPX Communication Technology (TCI International)' }, me, opts).blockers).toContain('export-controlled / defense work');
    expect(curate({ ...base, jd_text: 'This position requires access to ITAR-controlled information.' }, me, opts).blockers).toContain('export-controlled / defense work');
    // A citizen with no sponsorship need sees none of these
    expect(curate({ ...base, jd_text: 'No sponsorship available.', citizenship_required: true }, { ...me, needsSponsorship: false, citizen: true }, opts).curated).toBe(true);
  });

  it('blocks the form\'s future-sponsorship knockout (Yazaki, SPX)', () => {
    const q = 'Will you now or in the future require sponsorship for employment visa status (e.g., H-1B)?';
    expect(futureSponsorQuestion({ questions: ['LinkedIn Profile', q] })).toBe(q);
    expect(futureSponsorQuestion({ questions: ['Are you legally authorized to work in the US?'] })).toBeNull();
    expect(curate({ ...base, posting_meta: { posted_at: '2026-12-23', questions: [q] } }, me, opts).blockers)
      .toContain('form asks about future sponsorship (auto-reject risk)');
  });

  it('checks graduation windows and GPA minimums against the profile', () => {
    expect(graduationWindow('Candidates graduating between June 2027 and December 2027.')?.to).toBe(2027 * 12 + 12);
    expect(curate({ ...base, jd_text: 'Must be graduating between June 2027 and December 2027.' }, me, opts).blockers[0]).toMatch(/graduation window/);
    expect(curate({ ...base, jd_text: 'Expected graduation between Dec 2027 and Jun 2028.' }, me, opts).curated).toBe(true);
    expect(gpaMinimum('Minimum GPA of 3.0 required')).toBe(3.0);
    expect(gpaMinimum('GPA 3.7 or higher')).toBe(3.7);
    expect(curate({ ...base, jd_text: 'Cumulative GPA of 3.7 or higher.' }, me, opts).blockers).toContain('GPA minimum 3.7');
    expect(curate({ ...base, jd_text: 'Minimum GPA of 3.0' }, { ...me, gpa: null }, opts).notes).toContain('needs GPA ≥ 3');
  });

  it('blocks non-US locations, closed and filtered jobs, and old postings', () => {
    expect(outsideUS('Toronto, ON')).toBe(true);
    expect(outsideUS('Waterloo, Ontario, Canada')).toBe(true);
    expect(outsideUS('Portland, OR')).toBe(false);
    expect(outsideUS('Remote in USA')).toBe(false);
    expect(curate({ ...base, location: 'Bangalore, India' }, me, opts).blockers).toContain('outside the US');
    expect(curate({ ...base, is_closed: true }, me, opts).curated).toBe(false);
    expect(curate({ ...base, filter_reason: 'not ECE/CS/DS' }, me, opts).curated).toBe(false);
    expect(curate({ ...base, first_seen_anywhere: '2026-12-01', date_posted: '2026-12-01' }, me, opts).blockers[0]).toMatch(/older than 7 days/);
    expect(curate({ ...base, first_seen_anywhere: null, date_posted: null }, me, opts).curated).toBe(false);
  });

  it('reads the profile fields it needs', () => {
    const p = curationProfile({ work_authorization: { authorized_us: true, needs_sponsorship_future: true, citizen: false },
      education: [{ grad_month: 'May', grad_year: 2028, gpa: '3.52/4.0' }] });
    expect(p).toEqual({ needsSponsorship: true, citizen: false, gradMonth: 5, gradYear: 2028, gpa: 3.52 });
  });
});

describe('employer posting dates', () => {
  it('picks the right source for each ATS', () => {
    expect(postingMetaSource('https://job-boards.greenhouse.io/asteraearlycareer2027/jobs/4766655005')?.url)
      .toBe('https://boards-api.greenhouse.io/v1/boards/asteraearlycareer2027/jobs/4766655005?questions=true');
    expect(postingMetaSource('https://jobs.lever.co/sonatype/304ed253-5aa5-446d-b644-491cf80d28eb/apply')?.url)
      .toBe('https://api.lever.co/v0/postings/sonatype/304ed253-5aa5-446d-b644-491cf80d28eb?mode=json');
    expect(postingMetaSource('https://analogdevices.wd1.myworkdayjobs.com/External/job/Wilmington-MA/Intern_R267990-1')?.url)
      .toBe('https://analogdevices.wd1.myworkdayjobs.com/wday/cxs/analogdevices/External/job/Wilmington-MA/Intern_R267990-1');
    expect(postingMetaSource('https://careers.yazaki.com/job/Canton-Systems-Engineering-Intern/165312/')?.kind).toBe('html');
  });

  it('reads Greenhouse dates and form questions', () => {
    const src = postingMetaSource('https://boards.greenhouse.io/astera/jobs/123')!;
    expect(src.pick({ first_published: '2026-12-25T10:00:00-05:00', questions: [{ label: 'Will you now or in the future require sponsorship?' }] }))
      .toEqual({ posted_at: '2026-12-25T10:00:00-05:00', posted_from: 'greenhouse first_published', questions: ['Will you now or in the future require sponsorship?'] });
  });

  it('reads SuccessFactors, "Posting Start Date" and JSON-LD dates', () => {
    expect(postingMetaFromHtml('<span data-careersite-propertyid="date">Dec 21, 2026</span>')?.posted_at).toBe('2026-12-21');
    expect(postingMetaFromHtml('<p><b>Posting Start Date:</b> 12/7/26</p>')?.posted_at).toBe('2026-12-07');
    expect(postingMetaFromHtml('<script type="application/ld+json">{"@type":"JobPosting","datePosted":"2026-12-22T00:00:00Z"}</script>')?.posted_at).toBe('2026-12-22');
    expect(parseLooseDate('September 24, 2026')).toBe('2026-09-24');
  });
});

describe('defense employer names match whole words', () => {
  it('does not treat Mosaic as SAIC', () => {
    expect(curate({ ...base, company: 'Mosaic' }, me, opts).curated).toBe(true);
    expect(curate({ ...base, company: 'SAIC' }, me, opts).curated).toBe(false);
  });
});
