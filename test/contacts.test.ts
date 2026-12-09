import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Profile } from '@autopilot/core';
import { contactType, fromJobDescription, managerTitles, mergeContacts, parseHunter, parseSearchResult, relevance } from '../apps/worker/src/contacts/find.ts';
import { makeDrafts, NOTE_LIMIT, templateDrafts } from '../apps/worker/src/contacts/drafts.ts';
import { freshDb, hasDb } from './helpers.ts';

const profile = JSON.parse(readFileSync(new URL('./fixtures/hardware-profile.json', import.meta.url), 'utf8')) as Profile;
const role = 'FPGA Engineering Intern';

describe('who is who', () => {
  it('classifies titles', () => {
    expect(contactType('University Recruiter')).toBe('recruiter');
    expect(contactType('Talent Acquisition Partner, Early Careers')).toBe('recruiter');
    expect(contactType('FPGA Engineering Manager')).toBe('hiring_manager');
    expect(contactType('Senior FPGA Design Engineer')).toBe('engineer');
  });
  it('ranks university recruiters and same-field managers above the rest', () => {
    const r = (title: string) => relevance({ title, type: contactType(title) }, role);
    expect(r('University Recruiter')).toBeGreaterThan(r('Recruiter'));
    expect(r('FPGA Engineering Manager')).toBeGreaterThan(r('Software Engineering Manager'));
    expect(r('FPGA Engineering Manager')).toBeGreaterThan(r('VP of Hardware Engineering'));
    expect(r('FPGA Engineering Manager')).toBeGreaterThan(r('Senior FPGA Design Engineer'));
  });
  it('searches for managers in the role\'s field', () => {
    expect(managerTitles(role)[0]).toMatch(/hardware|fpga/i);
    expect(managerTitles('Embedded Firmware Intern')[0]).toMatch(/embedded|firmware/i);
  });
});

describe('sources', () => {
  it('reads named recruiters and recruiting emails from the posting, skipping EEO/accommodation addresses', () => {
    const jd = 'Recruiter: Jane Doe\nQuestions? Email university-recruiting@acme.com. Accommodations: accommodations@acme.com';
    const out = fromJobDescription(jd, 'Acme', role);
    expect(out.map((c) => c.name)).toEqual(['Jane Doe', 'Acme Recruiting']);
    expect(out[1].email).toBe('university-recruiting@acme.com');
  });
  it('parses Hunter results', () => {
    const json = { data: { domain: 'acme.com', emails: [
      { value: 'jane@acme.com', first_name: 'Jane', last_name: 'Doe', position: 'University Recruiter', department: 'hr', linkedin: 'janedoe', confidence: 94 },
      { value: 'info@acme.com', first_name: null, last_name: null, position: null, department: null, linkedin: null, confidence: 50 }] } };
    expect(parseHunter(json, 'Acme', role)).toEqual([expect.objectContaining({ name: 'Jane Doe', type: 'recruiter', email: 'jane@acme.com', email_confidence: 94, linkedin_url: 'https://www.linkedin.com/in/janedoe' })]);
  });
  it('parses public search results for LinkedIn profiles, only at the right company', () => {
    const ok = parseSearchResult({ title: 'Sam Lee - FPGA Engineering Manager - Acme | LinkedIn', url: 'https://www.linkedin.com/in/samlee' }, 'Acme', role);
    expect(ok).toMatchObject({ name: 'Sam Lee', title: 'FPGA Engineering Manager', type: 'hiring_manager', linkedin_url: 'https://www.linkedin.com/in/samlee' });
    expect(parseSearchResult({ title: 'Kim Park - Recruiter at Acme | LinkedIn', url: 'https://www.linkedin.com/in/kp' }, 'Acme', role)?.title).toBe('Recruiter');
    expect(parseSearchResult({ title: 'Sam Lee - Manager - OtherCo | LinkedIn', url: 'https://www.linkedin.com/in/samlee' }, 'Acme', role)).toBeNull();
    expect(parseSearchResult({ title: 'Acme jobs - Acme | LinkedIn', url: 'https://www.linkedin.com/company/acme' }, 'Acme', role)).toBeNull();
  });
  it('merges the same person from two sources', () => {
    const a = parseHunter({ data: { emails: [{ value: 'sam@acme.com', first_name: 'Sam', last_name: 'Lee', position: 'Engineer', linkedin: null, confidence: 90 }] } }, 'Acme', role);
    const b = [parseSearchResult({ title: 'Sam Lee - FPGA Engineering Manager - Acme | LinkedIn', url: 'https://www.linkedin.com/in/samlee' }, 'Acme', role)!];
    const [m, ...rest] = mergeContacts([...a, ...b]);
    expect(rest).toEqual([]);
    expect(m).toMatchObject({ email: 'sam@acme.com', linkedin_url: 'https://www.linkedin.com/in/samlee', type: 'hiring_manager' });
  });
});

describe('drafts', () => {
  const c = { name: 'Sam Lee', title: 'FPGA Engineering Manager', company: 'Acme', type: 'hiring_manager' };
  const job = { role, jd_text: 'SystemVerilog, timing closure, Vivado' };
  it('template note fits LinkedIn\'s limit and the email uses your real, most relevant work', () => {
    const d = templateDrafts(c, profile, job);
    expect(d.linkedin_note.length).toBeLessThanOrEqual(NOTE_LIMIT);
    expect(d.linkedin_note).toMatch(/^Hi Sam,/);
    expect(d.email_body).toContain('FPGA Motion-Controlled Bowling');
    expect(d.email_body).toContain(profile.email);
    expect(d.email_subject).toContain(role);
    expect(d.email_body).toMatch(/15 minutes/);
  });
  it('model drafts are trimmed and checked; a failing model falls back to the template', async () => {
    const long = await makeDrafts(c, profile, job, async () => ({ linkedin_note: 'x '.repeat(200), email_subject: 's', email_body: 'I am passionate about FPGAs' }));
    expect(long.linkedin_note.length).toBeLessThanOrEqual(NOTE_LIMIT);
    expect(long.warnings.join(' ')).toMatch(/trimmed.*passionate/s);
    const broken = await makeDrafts(c, profile, job, async () => { throw new Error('boom'); });
    expect(broken.email_body).toContain('Hi Sam');
    expect(broken.warnings[0]).toMatch(/boom/);
  });
});

describe.runIf(hasDb)('contacts in the database', () => {
  let client: pg.Client;
  beforeAll(async () => {
    const url = await freshDb('autopilot_contacts_test');
    client = new pg.Client({ connectionString: url }); await client.connect();
    await client.query(readFileSync(new URL('../packages/core/upgrades.sql', import.meta.url), 'utf8'));
    await client.query(`insert into profile (data) values ($1)`, [profile]);
    process.env.HUNTER_API_KEY = 'test-key'; delete process.env.BRAVE_SEARCH_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  });
  afterAll(async () => { await client?.end(); const { closeDb } = await import('@autopilot/core'); await closeDb(); delete process.env.HUNTER_API_KEY; });

  it('runs a search, saves contacts once, and writes drafts (nothing sent)', async () => {
    const { runPendingDrafts, runPendingSearches } = await import('../apps/worker/src/contacts/run.ts');
    const calls: string[] = [];
    const fetchFn = (async (u: string) => { calls.push(u); return Response.json({ data: { domain: 'acme.com', emails: [
      { value: 'jane@acme.com', first_name: 'Jane', last_name: 'Doe', position: 'University Recruiter', linkedin: null, confidence: 94 },
      { value: 'sam@acme.com', first_name: 'Sam', last_name: 'Lee', position: 'FPGA Engineering Manager', linkedin: null, confidence: 88 }] } }); }) as typeof fetch;
    await client.query(`insert into contact_searches (company, domain, role) values ('Acme', 'acme.com', $1), ('acme', 'acme.com', $1)`, [role]);
    expect(await runPendingSearches(fetchFn)).toBe(2);
    expect(calls.every((u) => u.startsWith('https://api.hunter.io/'))).toBe(true);
    const { rows: s } = await client.query(`select found, status from contact_searches order by created_at`);
    expect(s.map((x) => x.status)).toEqual(['done', 'done']);
    expect(s.reduce((a, x) => a + x.found, 0)).toBe(2); // second search found the same two people
    expect(await runPendingDrafts(null)).toBe(2);
    const { rows } = await client.query(`select name, type, status, connection_note, email_body, drafts_requested, sent_at from contacts order by relevance desc`);
    expect(rows.map((r) => r.name).sort()).toEqual(['Jane Doe', 'Sam Lee']);
    for (const r of rows) {
      expect(r.status).toBe('drafted'); expect(r.sent_at).toBeNull(); expect(r.drafts_requested).toBe(false);
      expect(r.connection_note.length).toBeLessThanOrEqual(NOTE_LIMIT); expect(r.email_body).toContain(r.name.split(' ')[0]);
    }
  });
});
