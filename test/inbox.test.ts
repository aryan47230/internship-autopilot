import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, db, nextStatus, recordInboxEvents, tx, upsertJob } from '@autopilot/core';
import type { InboxEvent } from '@autopilot/core';
import { freshDb, hasDb } from './helpers.ts';

describe('nextStatus', () => {
  it('only moves forward, never touches submitting / withdrawn, rejection closes', () => {
    expect(nextStatus(null, 'applied')).toBe('submitted');
    expect(nextStatus('shortlisted', 'applied')).toBe('submitted');
    expect(nextStatus('approved', 'applied')).toBe('submitted');
    expect(nextStatus('submitted', 'applied')).toBeNull();
    expect(nextStatus('interviewing', 'applied')).toBeNull();
    expect(nextStatus('interviewing', 'oa')).toBeNull();
    expect(nextStatus('submitted', 'interview')).toBe('interviewing');
    expect(nextStatus('submitting', 'applied')).toBeNull();
    expect(nextStatus('withdrawn', 'rejected')).toBeNull();
    expect(nextStatus('interviewing', 'rejected')).toBe('rejected');
    expect(nextStatus('offer', 'rejected')).toBeNull();
    expect(nextStatus('rejected', 'applied')).toBeNull();
    expect(nextStatus('rejected', 'interview')).toBe('interviewing');
  });
});

describe.runIf(hasDb)('inbox events → applications', () => {
  beforeAll(async () => { await freshDb('autopilot_test_inbox'); });
  afterAll(async () => { await closeDb(); });

  const run = (events: InboxEvent[], dryRun = false) => tx('inbox', (c) => recordInboxEvents(c, events, { dryRun }));
  const appFor = async (company: string) => (await db().query(
    `select a.*, a.status::text as status from applications a join jobs j on j.id = a.job_id where j.company = $1`, [company])).rows;

  it('dry run writes nothing', async () => {
    const r = await run([{ kind: 'applied', company: 'Nimbus', role: 'Hardware Engineering Intern', date: '2026-12-01T10:00:00Z', message_id: 'm0' }], true);
    expect(r[0]).toMatchObject({ outcome: 'added', to_status: 'submitted' });
    expect(await appFor('Nimbus')).toEqual([]);
  });

  it('adds an unknown job as submitted, logs it as inbox with the email as evidence, once', async () => {
    const e: InboxEvent = { kind: 'applied', company: 'Nimbus', role: 'Hardware Engineering Intern', date: '2026-12-01T10:00:00Z', message_id: 'm1', subject: 'Thank you for applying', from: 'no-reply@nimbus.example' };
    const [r] = await run([e]);
    expect(r).toMatchObject({ outcome: 'added', from_status: null, to_status: 'submitted' });
    const [app] = await appFor('Nimbus');
    expect(app.status).toBe('submitted');
    expect(new Date(app.submitted_at).toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(app.confirmation_proof).toMatch(/m1/);
    const { rows: ev } = await db().query(`select to_status::text, source, evidence from status_events where application_id = $1`, [app.id]);
    expect(ev).toEqual([{ to_status: 'submitted', source: 'inbox', evidence: expect.stringContaining('Thank you for applying') }]);
    const { rows: [j] } = await db().query(`select source from jobs where id = $1`, [app.job_id]);
    expect(j.source).toBe('email');
    expect((await run([e]))[0].outcome).toBe('duplicate');
    expect(await appFor('Nimbus')).toHaveLength(1);
  });

  it('matches an existing job in the app (company suffix / season ignored) and marks it applied', async () => {
    const job = await tx('system', (c) => upsertJob(c, { company: 'Acme Inc.', role: 'Software Engineer Intern - Summer 2027', location: 'Austin, TX', apply_url: 'https://job-boards.greenhouse.io/acme/jobs/7', source: 'greenhouse-api' }));
    await tx('user', (c) => c.query(`insert into applications (job_id, status) values ($1, 'shortlisted')`, [job.id]));
    const [r] = await run([{ kind: 'applied', company: 'Acme', role: 'Software Engineer Intern', date: '2026-12-02', message_id: 'm2' }]);
    expect(r).toMatchObject({ outcome: 'updated', from_status: 'shortlisted', to_status: 'submitted', company: 'Acme Inc.' });
    const { rows } = await db().query(`select count(*)::int as n from jobs where company ilike 'acme%'`);
    expect(rows[0].n).toBe(1);
  });

  it('a rejection without a role finds the only application at that company; ambiguous ones are skipped', async () => {
    const [r] = await run([{ kind: 'rejected', company: 'Acme', date: '2026-12-05', message_id: 'm3' }]);
    expect(r).toMatchObject({ outcome: 'updated', from_status: 'submitted', to_status: 'rejected' });
    const [app] = await appFor('Acme Inc.');
    expect(app.first_response_at).not.toBeNull();

    await run([{ kind: 'applied', company: 'Nimbus', role: 'FPGA Intern', date: '2026-12-03', message_id: 'm4' }]);
    const [amb] = await run([{ kind: 'interview', company: 'Nimbus', date: '2026-12-06', message_id: 'm5' }]);
    expect(amb.outcome).toBe('needs_role');
    const [none] = await run([{ kind: 'applied', company: 'Zed', date: '2026-12-06', message_id: 'm6' }]);
    expect(none.outcome).toBe('needs_role');
  });

  it('never moves an application backwards or one that is mid-submit; rejects bad input', async () => {
    await run([{ kind: 'interview', company: 'Nimbus', role: 'FPGA Intern', date: '2026-12-07', message_id: 'm7' }]);
    const [late] = await run([{ kind: 'applied', company: 'Nimbus', role: 'FPGA Intern', date: '2026-12-08', message_id: 'm8' }]);
    expect(late).toMatchObject({ outcome: 'unchanged', to_status: 'interviewing' });

    const job = await tx('system', (c) => upsertJob(c, { company: 'Busy', role: 'ML Intern', apply_url: 'https://jobs.lever.co/busy/1', source: 'lever-api' }));
    await tx('apply_engine', (c) => c.query(`insert into applications (job_id, status) values ($1, 'submitting')`, [job.id]));
    const [busy] = await run([{ kind: 'applied', company: 'Busy', role: 'ML Intern', date: '2026-12-08', message_id: 'm9' }]);
    expect(busy).toMatchObject({ outcome: 'unchanged', to_status: 'submitting' });

    const bad = await run([{ kind: 'hired' as any, company: 'X', date: '2026-12-08' }, { kind: 'applied', company: '', date: 'x' }]);
    expect(bad.map((b) => b.outcome)).toEqual(['invalid', 'invalid']);
  });
});
