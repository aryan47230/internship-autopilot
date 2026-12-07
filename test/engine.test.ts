import { existsSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type BrowserContext } from 'playwright';
import { closeDb, db, tx } from '@autopilot/core';
import { submit, dryRun } from '../apps/worker/src/apply/engine.ts';
import { onShortlisted } from '../apps/worker/src/pipeline.ts';
import type { ModelPacket, PacketModel } from '../apps/worker/src/packet/generate.ts';
import { ashbyForm, greenhouseForm, leverForm, submissions } from './fixtures/forms.ts';
import { freshDb, hasDb } from './helpers.ts';
import profile from '../profile.example.json' with { type: 'json' };

const chrome = process.env.CHROME_EXECUTABLE ?? (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);

/** Fake Claude: answers whatever questions it is asked, generically. */
const fakeModel: PacketModel = async (_s, user) => {
  const qs = [...user.matchAll(/^\d+\. (.+)$/gm)].map((m) => m[1]);
  return {
    fit_score: 82, fit_summary: ['TypeScript + React match', 'Data pipeline experience'], resume_choice: 'master',
    tailored_bullets: [{ original: 'Built a schedule planner used by 300 students', tailored: 'Built a TypeScript/React schedule planner used by 300 students' }],
    cover_letter: null,
    answers: qs.map((q) => ({ question: q, answer: /office/i.test(q) ? 'New York' : 'I want to build developer tools at scale.' })),
    contacts: { recruiter_note: 'Hi! I applied for the SWE intern role and would love to connect.', alumni_note: 'Fellow Illini here!', followup_message: 'Thanks for connecting!' },
    needs_input: [],
  } satisfies ModelPacket;
};

describe.runIf(hasDb && !!chrome)('apply engine: dry run → approve → submit, with safety rules', () => {
  let browser: Browser; let ctx: BrowserContext;
  const variant: Record<string, { extraRequired?: boolean; captcha?: boolean }> = {};

  beforeAll(async () => {
    process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), 'autopilot-'));
    await freshDb('autopilot_test_engine');
    await db().query(`insert into profile (data) values ($1)`, [profile]);
    await db().query(`update settings set min_gap_seconds = 0`);
    browser = await chromium.launch({ executablePath: chrome, headless: true });
    ctx = await browser.newContext();
    await ctx.route(/greenhouse\.io|lever\.co|ashbyhq\.com/, async (route) => {
      const req = route.request(); const url = new URL(req.url());
      if (url.pathname.endsWith('/__submit')) { submissions.push({ url: url.toString(), body: req.postData() ?? '' }); return route.fulfill({ status: 200, body: 'ok' }); }
      const html = url.hostname.includes('greenhouse') ? greenhouseForm(variant[url.pathname] ?? {})
        : url.hostname.includes('lever') ? leverForm() : ashbyForm();
      return route.fulfill({ status: 200, contentType: 'text/html', body: html });
    });
  }, 60_000);
  afterAll(async () => { await browser?.close(); await closeDb(); });

  const deps = () => ({ browser: { newPage: (o: any) => ctx.newPage().then(async (p) => { if (o?.viewport) await p.setViewportSize(o.viewport); return p; }) } as unknown as Browser, model: fakeModel });

  async function newApp(url: string, role = 'Software Engineer Intern') {
    const { rows: [j] } = await db().query(
      `insert into jobs (company, role, apply_url, ats, source, all_sources, source_tier, quality_score, dedupe_key)
       values ('Acme', $2, $1, $3, 'greenhouse-api', '{greenhouse-api}', 1, 90, $1) returning id`,
      [url, role, url.includes('lever') ? 'lever' : url.includes('ashby') ? 'ashby' : 'greenhouse']);
    return tx('user', async (c) => (await c.query(`insert into applications (job_id, status) values ($1, 'shortlisted') returning id`, [j.id])).rows[0].id as string);
  }
  const status = async (id: string) => (await db().query(`select status, notes from applications where id=$1`, [id])).rows[0];
  const approve = (id: string) => tx('user', (c) => c.query(`update applications set status='approved', approved_at=now() where id=$1`, [id]));

  let appId: string;
  it('shortlist → packet → dry run fills the form, regenerates for the custom question, and does NOT submit', async () => {
    appId = await newApp('https://job-boards.greenhouse.io/acme/jobs/1');
    const out = await onShortlisted(appId, deps());
    expect(out.result).toBe('ok');
    expect((await status(appId)).status).toBe('dry_run_ok');
    expect(submissions).toHaveLength(0);
    const { rows: runs } = await db().query(`select * from fill_runs where application_id=$1 order by started_at`, [appId]);
    expect(runs.map((r) => r.result)).toEqual(['needs_input', 'ok']);  // first pass found "Why Acme?", packet v2 answered it
    const filled = Object.fromEntries(runs[1].fields.map((f: any) => [f.label.replace(/\*$/, ''), f.value_filled]));
    expect(filled).toMatchObject({
      'First Name': 'Alex', 'Last Name': 'Example', Email: 'alex@example.com', 'Resume/CV': 'v2.pdf',
      School: 'University of Illinois Urbana-Champaign',
      'Are you legally authorized to work in the United States?': 'Yes',
      'Will you now or in the future require visa sponsorship?': 'No',
      'Why do you want to work at Acme?': 'I want to build developer tools at scale.',
      Gender: 'Decline To Self Identify',
    });
    expect(runs[1].screenshots.length).toBe(1);
    expect(existsSync(join(process.env.STORAGE_DIR!, runs[1].screenshots[0]))).toBe(true);
  }, 60_000);

  it('refuses to submit without approval', async () => {
    await db().query(`update settings set submissions_paused = false`);
    const r = await submit(appId, deps());
    await db().query(`update settings set submissions_paused = true`);
    expect(r).toMatchObject({ result: 'blocked' });
    expect(r.detail).toMatch(/not approved/);
    expect(submissions).toHaveLength(0);
  });

  it('refuses while the kill switch is on (the default), even when approved', async () => {
    await approve(appId);
    const r = await submit(appId, deps());
    expect(r.detail).toMatch(/paused/i);
    expect(submissions).toHaveLength(0);
  });

  it('refuses if the packet was edited after approval', async () => {
    await db().query(`update applications set packet_edited_at = now() + interval '1 second' where id=$1`, [appId]);
    const r = await submit(appId, deps());
    expect(r.detail).toMatch(/edited after you approved|paused/);
    await db().query(`update applications set packet_edited_at = now() - interval '1 hour' where id=$1`, [appId]);
  });

  it('submits once approved and unpaused, with a confirmation screenshot; never twice', async () => {
    await db().query(`update settings set submissions_paused = false`);
    const r = await submit(appId, deps());
    expect(r).toMatchObject({ result: 'submitted' });
    expect(submissions).toHaveLength(1);
    const body = JSON.parse(submissions[0].body) as [string, string][];
    expect(Object.fromEntries(body)).toMatchObject({ first_name: 'Alex', q_auth: 'Yes', q_sp: 'No', gender: 'd', resume: 'v2.pdf' });
    const { rows: [a] } = await db().query(`select * from applications where id=$1`, [appId]);
    expect(a.status).toBe('submitted');
    expect(existsSync(join(process.env.STORAGE_DIR!, a.confirmation_proof))).toBe(true);
    // idempotency
    await tx('user', (c) => c.query(`update applications set status='approved', approved_at=now() where id=$1`, [appId]));
    const again = await submit(appId, deps());
    expect(again.result).toBe('blocked');
    expect(submissions).toHaveLength(1);
  }, 60_000);

  it('does NOT submit when the form gained a required question after the dry run → needs_input', async () => {
    const id = await newApp('https://job-boards.greenhouse.io/acme/jobs/2', 'Data Intern');
    await onShortlisted(id, deps());
    expect((await status(id)).status).toBe('dry_run_ok');
    await approve(id);
    variant['/acme/jobs/2'] = { extraRequired: true };
    const r = await submit(id, deps());
    expect(r.result).toBe('changed');
    expect(submissions).toHaveLength(1);
    const s = await status(id);
    expect(s.status).toBe('needs_input');
    expect(s.notes).toMatch(/form changed/);
  }, 60_000);

  it('stops at a visible CAPTCHA during the dry run', async () => {
    variant['/acme/jobs/3'] = { captcha: true };
    const id = await newApp('https://job-boards.greenhouse.io/acme/jobs/3', 'ML Intern');
    const out = await onShortlisted(id, deps());
    expect(out.result).toBe('captcha');
    expect((await status(id)).status).toBe('needs_input');
    expect(submissions).toHaveLength(1);
  }, 60_000);

  it('Lever and Ashby forms dry-run clean', async () => {
    const l = await newApp('https://jobs.lever.co/acme/abc-123', 'Backend Intern');
    expect((await onShortlisted(l, deps())).result).toBe('ok');
    const a = await newApp('https://jobs.ashbyhq.com/acme/u-1', 'Frontend Intern');
    expect((await onShortlisted(a, deps())).result).toBe('ok');
    const { rows } = await db().query(`select fields from fill_runs where application_id=$1 and result='ok'`, [l]);
    const f = Object.fromEntries(rows[0].fields.map((x: any) => [x.label, x.value_filled]));
    expect(f['Full name ✱']).toBe('Alex Example');
    expect(f['GitHub URL']).toBe('https://github.com/your-handle');
    expect(submissions).toHaveLength(1);
  }, 90_000);
});
