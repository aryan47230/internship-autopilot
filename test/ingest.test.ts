import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parsePostedDate, parseVanshReadme, resolveShortLink } from '../apps/worker/src/ingest/github-readme.ts';
import { isTargetRole, parseAshby, parseGreenhouse, parseLever } from '../apps/worker/src/ingest/ats-boards.ts';

const NOW = new Date('2026-12-07T06:00:00Z');
const readme = readFileSync(new URL('./fixtures/vanshb03-README.md', import.meta.url), 'utf8');
const off = readFileSync(new URL('./fixtures/vanshb03-OFFSEASON.md', import.meta.url), 'utf8');

describe('vanshb03 README parser (snapshot of dev branch, 2026-12-07)', () => {
  const rows = parseVanshReadme(readme, 'github-vanshb03', 'Summer 2027', NOW);
  it('parses every table row', () => {
    expect(rows.length).toBe(3795);
  });
  it('reads the first row correctly', () => {
    expect(rows[0]).toMatchObject({
      company: 'NCR Voyix', role: 'Software Engineer Intern', location: 'Atlanta, GA',
      apply_url: 'https://go.vansh.nyc/1TP?s=y', is_closed: false, date_posted: '2026-12-06', season: 'Summer 2027',
    });
  });
  it('handles ↳, 🛂, 🇺🇸, 🔒 and multi-location', () => {
    const trimble = rows.filter((r) => r.company === 'Trimble');
    expect(trimble.map((r) => r.role)).toContain('Firmware Engineering Intern');
    const cme = rows.find((r) => r.company === 'CME Group')!;
    expect(cme.no_sponsorship).toBe(true);
    expect(cme.role).toBe('Data & Analytics Intern');
    expect(rows.find((r) => r.company === 'RTX' && r.role === 'Software Engineering Intern')!.citizenship_required).toBe(true);
    const cfa = rows.find((r) => r.company === 'Chick-fil-A' && r.role.includes(' and '))!;
    expect(cfa.is_closed).toBe(true);
    expect(cfa.apply_url).toBeNull();
    expect(rows.find((r) => r.location?.includes('Broomfield'))!.location).toBe('Boulder, CO; Broomfield, CO');
    expect(rows.every((r) => r.company && r.company !== '↳')).toBe(true);
  });
  it('folds a stray | in the company cell', () => {
    expect(rows.find((r) => r.company.startsWith('Stealth Startup'))!.role).toBe('Software Engineering Intern');
  });
  it('parses the off-season list', () => {
    const o = parseVanshReadme(off, 'github-vanshb03-offseason', 'Off-season 2027', NOW);
    expect(o.length).toBeGreaterThan(900);
    expect(o[0].company).toBe('ProArch');
  });
});

describe('dates', () => {
  it('infers year, never in the future', () => {
    expect(parsePostedDate('Dec 06', NOW)).toBe('2026-12-06');
    expect(parsePostedDate('Dec 25', NOW)).toBe('2025-12-25');
    expect(parsePostedDate('Apr 24', NOW)).toBe('2026-04-24');
    expect(parsePostedDate('garbage', NOW)).toBeNull();
  });
});

describe('short link resolution', () => {
  it('follows redirects to the ATS', async () => {
    const fake = (async (u: string) => {
      if (u.includes('go.vansh.nyc')) return new Response(null, { status: 302, headers: { location: 'https://job-boards.greenhouse.io/acme/jobs/123?gh_src=x' } });
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    expect(await resolveShortLink('https://go.vansh.nyc/1TP?s=y', fake)).toBe('https://job-boards.greenhouse.io/acme/jobs/123?gh_src=x');
  });
  it('returns null when unreachable', async () => {
    const fail = (async () => { throw new Error('blocked'); }) as unknown as typeof fetch;
    expect(await resolveShortLink('https://go.vansh.nyc/x', fail)).toBeNull();
  });
});

describe('ATS board parsers', () => {
  it('greenhouse', () => {
    const jobs = parseGreenhouse({ jobs: [{ id: 7, title: 'Software Engineering Intern, Summer 2027', absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/7', location: { name: 'New York, NY' }, first_published: '2026-12-01T10:00:00Z', content: '&lt;p&gt;Pay: $50 - $60/hr&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Go&lt;/li&gt;&lt;/ul&gt;' }] }, 'acme', 'Acme');
    expect(jobs[0]).toMatchObject({ company: 'Acme', location: 'New York, NY', date_posted: '2026-12-01', pay: '$50 - $60/hr', external_id: 'greenhouse:acme:7' });
    expect(jobs[0].jd_text).toContain('• Go');
  });
  it('lever', () => {
    const jobs = parseLever([{ id: 'abc', text: 'Data Intern', hostedUrl: 'https://jobs.lever.co/acme/abc', createdAt: Date.parse('2026-11-30'), categories: { location: 'Remote', allLocations: ['Remote', 'NYC'] }, descriptionPlain: 'Do data', lists: [{ text: 'You', content: '<li>SQL</li>' }], salaryRange: { min: 40, max: 45, interval: 'per-hour-wage' } }], 'acme');
    expect(jobs[0]).toMatchObject({ role: 'Data Intern', location: 'Remote; NYC', pay: '$40–$45 per-hour-wage', date_posted: '2026-11-30' });
  });
  it('ashby', () => {
    const jobs = parseAshby({ jobs: [{ id: 'u1', title: 'ML Intern', location: 'SF', secondaryLocations: [{ location: 'NYC' }], isRemote: false, jobUrl: 'https://jobs.ashbyhq.com/acme/u1', publishedAt: '2026-12-02T00:00:00Z', descriptionPlain: 'x', compensation: { compensationTierSummary: '$55/hr' } }, { id: 'u2', title: 'Hidden', isListed: false }] }, 'acme');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ location: 'SF; NYC', pay: '$55/hr' });
  });
  it('title filter', () => {
    expect(isTargetRole('Software Engineer Intern')).toBe(true);
    expect(isTargetRole('Co-op, Firmware')).toBe(true);
    expect(isTargetRole('Senior Software Engineer')).toBe(false);
    expect(isTargetRole('International Sales Manager')).toBe(false);
    expect(isTargetRole('Summer 2026 SWE Intern', { season: '2027' })).toBe(false);
    expect(isTargetRole('Summer 2027 SWE Intern', { season: '2027' })).toBe(true);
  });
});
