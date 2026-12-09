import { deflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Profile } from '@autopilot/core';
import { mergeFragment, parseCsv, parseLinkedInExport, toBullets, unzip } from '@autopilot/core/profile-import';
import { grounded, toFragment } from '../apps/worker/src/import/extract.ts';
import { githubUser, pickRepos, repoTitle, reposToFragment, type Repo } from '../apps/worker/src/import/github.ts';
import { htmlToText, interestingPages, profileLinks } from '../apps/worker/src/import/portfolio.ts';
import { importPortfolio } from '../apps/worker/src/import/run.ts';

const profile = JSON.parse(readFileSync(new URL('./fixtures/hardware-profile.json', import.meta.url), 'utf8')) as Profile;

/** Tiny ZIP writer (deflate) for test fixtures. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), n = Buffer.from(name);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    locals.push(l, n, data); centrals.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, e]);
}

const EXPORT = {
  'Profile.csv': 'First Name,Last Name,Maiden Name,Address,Birth Date,Headline,Summary,Industry,Zip Code,Geo Location,Twitter Handles,Websites,Instant Messengers\nAlex,Example,,,,"EE @ UIUC | FPGA, embedded","I like building hardware.",,,"Champaign, Illinois",,"[PERSONAL:https://example.dev,OTHER:https://github.com/alex-example]",\n',
  'Positions.csv': 'Company Name,Title,Description,Location,Started On,Finished On\n"Medical Gas Company",Software Quality Intern,"Automated regression tests using Python, Playwright, and Gherkin BDD; raised Azure DevOps CI/CD pipeline success from 67% to 90% of builds and cut runtime by 20.1%\n• Built a Modbus fuzzing harness that found 3 firmware bugs","Rock Hill, SC",Jun 2026,Aug 2026\nAcme Robotics,Hardware Intern,"- Brought up 2 motor-driver PCB revisions\n- Wrote I2C sensor drivers in C","Chicago, IL",Jan 2025,May 2025\n',
  'Education.csv': 'School Name,Start Date,End Date,Notes,Degree Name,Activities\nUniversity of Illinois Urbana-Champaign,2024,2028,,"Bachelor of Science - BS, Electrical Engineering",\n',
  'Skills.csv': 'Name\nSystemVerilog\nRust\nFPGA prototyping\n',
  'Projects.csv': 'Title,Description,Url,Started On,Finished On\nLoRa Radio,Built a 5 kbps voice link over LoRa,https://github.com/alex-example/lora,,\n',
  'messages.csv': 'should,be,ignored\n',
};

describe('LinkedIn data export', () => {
  it('reads the ZIP and its CSVs (quotes, newlines in cells, bullets)', () => {
    const files = unzip(zip(EXPORT), (n) => n.endsWith('.csv'));
    expect(files.size).toBe(6);
    const f = parseLinkedInExport(files);
    expect(f.name).toEqual({ first: 'Alex', last: 'Example' });
    expect(f.links).toEqual({ github: 'https://github.com/alex-example', portfolio: 'https://example.dev' });
    expect(f.experience![0].bullets).toHaveLength(2);
    expect(f.experience![1]).toMatchObject({ org: 'Acme Robotics', start: 'Jan 2025', end: 'May 2025', bullets: ['Brought up 2 motor-driver PCB revisions', 'Wrote I2C sensor drivers in C'] });
    expect(f.education![0]).toMatchObject({ degree: 'Bachelor of Science', major: 'Electrical Engineering', grad_year: 2028 });
    expect(f.skills).toEqual(['SystemVerilog', 'Rust', 'FPGA prototyping']);
  });

  it('skips the "Notes:" preamble LinkedIn puts in some CSVs', () => {
    expect(parseCsv('Notes:\n"When exporting..."\n\nName\nVerilog\n')).toEqual([{ Name: 'Verilog' }]);
  });

  it('splits descriptions into bullets', () => {
    expect(toBullets('Did A.\n• Did B\n- Did C')).toEqual(['Did A.', 'Did B', 'Did C']);
  });
});

describe('merging imports into the Profile', () => {
  it('adds only what is missing and never overwrites', () => {
    const f = parseLinkedInExport(unzip(zip(EXPORT)));
    const { profile: out, changes } = mergeFragment(profile, f);
    // Existing job: its existing bullet is recognized; the new one is added.
    const job = out.experience.find((e) => e.org === 'Medical Gas Company')!;
    expect(job.bullets).toHaveLength(profile.experience[0].bullets.length + 1);
    expect(job.bullets.at(-1)).toBe('Built a Modbus fuzzing harness that found 3 firmware bugs');
    expect(out.experience.map((e) => e.org)).toContain('Acme Robotics');
    expect(out.projects.map((p) => p.name)).toContain('LoRa Radio');
    expect(out.skills.languages).toContain('Rust');
    expect(out.skills.tools).toContain('FPGA prototyping');
    expect(out.skills.languages.filter((s) => s === 'SystemVerilog')).toHaveLength(1);
    expect(out.links.github).toBe(profile.links.github); // not overwritten
    expect(out.education).toHaveLength(1); // same school, matched
    expect(changes.join('\n')).toMatch(/Acme Robotics/);
    // The original object is untouched.
    expect(profile.experience.find((e) => e.org === 'Acme Robotics')).toBeUndefined();
  });

  it('is idempotent', () => {
    const f = parseLinkedInExport(unzip(zip(EXPORT)));
    const once = mergeFragment(profile, f).profile;
    expect(mergeFragment(once, f).changes).toEqual([]);
  });
});

describe('GitHub import', () => {
  const repo = (x: Partial<Repo>): Repo => ({ name: 'r', html_url: 'https://github.com/u/r', description: 'Thing', language: 'C', topics: [], stargazers_count: 0, fork: false, archived: false, pushed_at: '2026-01-01T00:00:00Z', ...x });
  it('parses usernames and URLs', () => {
    expect(githubUser('https://github.com/aryan47230/')).toBe('aryan47230');
    expect(githubUser('@someone')).toBe('someone');
    expect(() => githubUser('bad name')).toThrow();
  });
  it('titles repos', () => { expect(repoTitle('fpga-bowling_game')).toBe('FPGA Bowling Game'); });
  it('uses your own described repos as projects (no forks, archived, or blank descriptions)', () => {
    const repos = [repo({ name: 'fpga-bowling', description: 'Motion-controlled bowling on a Spartan-7', language: 'SystemVerilog', topics: ['fpga'], stargazers_count: 5 }),
      repo({ name: 'fork', fork: true }), repo({ name: 'old', archived: true }), repo({ name: 'nodesc', description: '' })];
    expect(pickRepos(repos).map((r) => r.name)).toEqual(['fpga-bowling']);
    const f = reposToFragment('u', repos);
    expect(f.projects).toEqual([{ name: 'FPGA Bowling', link: 'https://github.com/u/r', tech: ['SystemVerilog', 'fpga'], bullets: ['Motion-controlled bowling on a Spartan-7'] }]);
  });
});

describe('portfolio import', () => {
  const html = `<html><head><style>x{}</style></head><body><nav><a href="/projects">Projects</a></nav>
    <h1>Alex</h1><p>EE student &amp; FPGA person</p><a href="/projects">Projects</a><a href="/about">About</a><a href="/cv.pdf">CV</a>
    <a href="https://github.com/alex-example">GitHub</a><a href="https://www.linkedin.com/in/alex-example">LinkedIn</a><a href="https://other.com/projects">x</a></body></html>`;
  it('extracts text, profile links and same-site pages', () => {
    expect(htmlToText(html)).toContain('EE student & FPGA person');
    expect(htmlToText(html)).not.toContain('x{}');
    const urls = ['https://example.dev/projects', 'https://example.dev/about', 'https://example.dev/cv.pdf', 'https://github.com/alex-example', 'https://www.linkedin.com/in/alex-example', 'https://other.com/projects'];
    expect(profileLinks(urls)).toEqual({ github: 'https://github.com/alex-example', linkedin: 'https://www.linkedin.com/in/alex-example' });
    expect(interestingPages(urls, 'https://example.dev/')).toEqual(['https://example.dev/projects', 'https://example.dev/about']);
  });
  it('without an API key imports only links (and shows the text)', async () => {
    const fetchFn = (async (u: string) => new Response(u.endsWith('/') ? html : u.includes('resume.json') ? 'nope' : '<p>Projects page</p>')) as typeof fetch;
    const r = await importPortfolio('https://example.dev/', null, fetchFn);
    expect(r.fragment).toEqual({ links: { github: 'https://github.com/alex-example', linkedin: 'https://www.linkedin.com/in/alex-example', portfolio: 'https://example.dev/' } });
  });
  it('with a model, drops extracted bullets whose numbers are not in the source', async () => {
    const source = 'Built a 240 Hz physics engine on a Spartan-7 FPGA.';
    expect(grounded('Built a 240 Hz physics engine', source)).toBe(true);
    expect(grounded('Built a 500 Hz physics engine', source)).toBe(false);
    const { fragment, dropped } = toFragment({ headline: null, links: { linkedin: null, github: null, portfolio: null }, education: [], experience: [], skills: [],
      projects: [{ name: 'Bowling', link: null, tech: [], bullets: ['Built a 240 Hz physics engine', 'Reached 99% accuracy'] }] }, source);
    expect(fragment.projects![0].bullets).toEqual(['Built a 240 Hz physics engine']);
    expect(dropped).toEqual(['Reached 99% accuracy']);
  });
});
