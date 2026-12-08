import { describe, expect, it } from 'vitest';
import { checkCanSubmit, dedupeKey, scoreQuality, type SubmitState } from '@autopilot/core';
import { generatePacket, type ModelPacket } from '../apps/worker/src/packet/generate.ts';
import profile from '../profile.example.json' with { type: 'json' };

const base: SubmitState = {
  status: 'approved', approved_at: new Date('2026-12-07T10:00:00Z'), packet_edited_at: new Date('2026-12-07T09:00:00Z'),
  current_packet_version: 2, dry_run: { packet_version: 2, result: 'ok', form_fingerprint: 'x', finished_at: new Date('2026-12-07T09:30:00Z') },
  already_submitted_for_job: false, submissions_paused: false, submitted_last_24h: 0, submitted_last_hour_same_domain: 0,
  last_submission_at: null, ats: 'greenhouse', limits: { max_per_day: 25, max_per_hour_per_domain: 3, min_gap_seconds: 30 },
};
const now = new Date('2026-12-07T10:05:00Z');

describe('safety rules 4.3', () => {
  it('passes a clean approved application', () => expect(checkCanSubmit(base, now)).toBeNull());
  it.each([
    ['paused', { submissions_paused: true }],
    ['not_approved', { status: 'dry_run_ok' }],
    ['stale_approval', { packet_edited_at: new Date('2026-12-07T10:01:00Z') }],
    ['no_clean_dry_run', { dry_run: { ...base.dry_run!, packet_version: 1 } }],
    ['no_clean_dry_run', { dry_run: { ...base.dry_run!, result: 'needs_input' } }],
    ['duplicate', { already_submitted_for_job: true }],
    ['rate_day', { submitted_last_24h: 25 }],
    ['rate_domain', { submitted_last_hour_same_domain: 3 }],
    ['rate_gap', { last_submission_at: new Date('2026-12-07T10:04:50Z') }],
    ['unsupported_ats', { ats: 'workday' }],
    ['manual_only', { packet_only: true }],
  ] as const)('blocks: %s', (code, patch) => {
    expect(checkCanSubmit({ ...base, ...(patch as any) }, now)?.code).toBe(code);
  });
});

describe('quality + dedupe', () => {
  it('dedupes company suffixes and season words', () => {
    expect(dedupeKey('Acme, Inc.', 'Software Engineer Intern - Summer 2027', 'NYC')).toBe(dedupeKey('Acme', 'Software Engineer Intern', 'NYC</br>Remote'));
  });
  it('upgrades an aggregator listing that resolved to a direct ATS link', () => {
    expect(scoreQuality({ company: 'Acme', apply_url: 'https://jobs.lever.co/acme/1', jd_text: null, pay: null, date_posted: null }, ['indeed']).tier).toBe(1);
    expect(scoreQuality({ company: 'Acme', apply_url: 'https://www.indeed.com/viewjob?jk=1', jd_text: null, pay: null, date_posted: null }, ['indeed']).tier).toBe(3);
  });
  it('penalizes agencies', () => {
    const q = scoreQuality({ company: 'TalentCo', apply_url: 'https://www.indeed.com/x', jd_text: 'We are hiring on behalf of our client', pay: null, date_posted: null }, ['indeed']);
    expect(q.tier).toBe(4);
  });
});

describe('packet post-processing (rules enforced in code, not the prompt)', () => {
  const raw = (over: Partial<ModelPacket> = {}): ModelPacket => ({
    fit_score: 120, fit_summary: ['I am passionate about this'], resume_choice: 'master',
    tailored_bullets: [{ original: 'Built a schedule planner used by 300 students', tailored: 'Built a planner for 300 students' }, { original: 'Led a team of 40 at Google', tailored: 'invented' }],
    cover_letter: 'Dear team', answers: [
      { question: 'Do you have an active security clearance?', answer: 'Yes' },
      { question: 'What is your gender?', answer: 'Male' },
      { question: 'I certify that all information is truthful and complete', answer: 'Yes' },
      { question: 'Will you require sponsorship?', answer: 'Yes' },
      { question: 'Years of Rust experience?', answer: 'Yes, 5 years' },
      { question: 'Favorite project?', answer: '[NEEDS INPUT: which project]' },
    ],
    contacts: { recruiter_note: 'x'.repeat(250), alumni_note: 'hi', followup_message: 'thanks' }, needs_input: [], ...over,
  });
  it('overrides unsafe model answers', async () => {
    const p = await generatePacket({ job: { company: 'Acme', role: 'SWE Intern', location: null, ats: 'greenhouse', jd_text: '', apply_url: null }, questions: [], profile: profile as any, savedAnswers: [], resumes: [] }, async () => raw());
    expect(p.fit_score).toBe(100);
    expect(p.answers['Do you have an active security clearance?']).toBe('No');          // rule 5, from profile
    expect(p.answers['What is your gender?']).toBe('Decline to self-identify');          // rule 4, EEO default
    expect(p.answers['I certify that all information is truthful and complete']).toMatch(/NEEDS INPUT/); // rule 4
    expect(p.answers['Will you require sponsorship?']).toBe('No');                        // profile says no
    expect(p.answers['Years of Rust experience?']).toMatch(/NEEDS INPUT/);                // unsupported claim
    expect(p.needs_input).toEqual(expect.arrayContaining(['which project']));
    expect(p.tailored_bullets).toHaveLength(1);                                           // invented bullet dropped
    expect(p.cover_letter).toBeNull();                                                    // form has no cover letter field
    expect(p.contacts.recruiter_note.length).toBeLessThanOrEqual(200);
    expect(p.warnings.join(' ')).toMatch(/passionate/);
    expect(p.field_values).toMatchObject({ 'First Name': 'Alex', Email: 'alex@example.com' });
  });
  it('reuses saved answers verbatim', async () => {
    const p = await generatePacket({ job: { company: 'Acme', role: 'SWE Intern', location: null, ats: 'greenhouse', jd_text: '', apply_url: null }, questions: ['Favorite project?'], profile: profile as any, savedAnswers: [{ question: 'Favorite project?', answer: 'Course Planner' }], resumes: [] }, async () => raw());
    expect(p.answers['Favorite project?']).toBe('Course Planner');
  });
});

describe('$0 mode (no API key)', () => {
  it('fills from profile and sends custom questions to you', async () => {
    const { noAiPacketModel } = await import('../apps/worker/src/packet/generate.ts');
    const p = await generatePacket({ job: { company: 'Acme', role: 'SWE Intern', location: null, ats: 'greenhouse', jd_text: '', apply_url: null }, questions: ['Why Acme?', 'Are you legally authorized to work in the US?', 'Favorite project?'], profile: profile as any, savedAnswers: [{ question: 'Favorite project?', answer: 'Course Planner' }], resumes: [] }, noAiPacketModel);
    expect(p.answers['Why Acme?']).toMatch(/NEEDS INPUT/);
    expect(p.answers['Are you legally authorized to work in the US?']).toBe('Yes');
    expect(p.answers['Favorite project?']).toBe('Course Planner');
    expect(p.field_values.Email).toBe('alex@example.com');
  });
});
