import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, closeMissing, db, tx, upsertJob } from '@autopilot/core';
import { freshDb, hasDb } from './helpers.ts';

describe.runIf(hasDb)('job upsert / dedupe / closed detection', () => {
  beforeAll(async () => { await freshDb('autopilot_test_jobs'); });
  afterAll(async () => { await closeDb(); });

  it('merges the same role from GitHub + Greenhouse; best link wins; board auto-discovered', async () => {
    const t0 = new Date('2026-12-01T00:00:00Z');
    const a = await tx('system', (c) => upsertJob(c, { company: 'Acme Inc.', role: 'Software Engineer Intern', location: 'New York, NY', apply_url: 'https://go.vansh.nyc/abc?s=y', source: 'github-vanshb03', date_posted: '2026-11-30' }, t0));
    expect(a.isNew).toBe(true);
    const b = await tx('system', (c) => upsertJob(c, { company: 'Acme', role: 'Software Engineer Intern', location: 'New York, NY', apply_url: 'https://job-boards.greenhouse.io/acme/jobs/42?gh_src=gh', jd_text: 'word '.repeat(200), pay: '$50/hr', source: 'greenhouse-api' }, new Date('2026-12-02T00:00:00Z')));
    expect(b).toMatchObject({ id: a.id, isNew: false });
    const { rows: [j] } = await db().query(`select * from jobs where id=$1`, [a.id]);
    expect(j.all_sources.sort()).toEqual(['github-vanshb03', 'greenhouse-api']);
    expect(j.apply_url).toBe('https://job-boards.greenhouse.io/acme/jobs/42');
    expect(j.ats).toBe('greenhouse');
    expect(j.source_tier).toBe(1);
    expect(j.quality_score).toBe(90); // 40 tier + 20 direct + 10 curated + 5 pay + 5 JD + 10 verified ATS
    expect(new Date(j.first_seen_anywhere).toISOString()).toBe(t0.toISOString());
    const { rows: wb } = await db().query(`select * from watch_boards`);
    expect(wb).toEqual([expect.objectContaining({ ats: 'greenhouse', board: 'acme', added_by: 'auto-discovery' })]);
  });

  it('marks closed on 🔒 from the primary source, and closes roles that disappear', async () => {
    const x = await tx('system', (c) => upsertJob(c, { company: 'Beta', role: 'Data Intern', apply_url: 'https://go.vansh.nyc/b', source: 'github-vanshb03' }));
    const r = await tx('system', (c) => upsertJob(c, { company: 'Beta', role: 'Data Intern', apply_url: null, source: 'github-vanshb03', is_closed: true }));
    expect(r.closedNow).toBe(true);
    const gone = await tx('system', (c) => upsertJob(c, { company: 'Gamma', role: 'ML Intern', apply_url: 'https://go.vansh.nyc/g', source: 'github-vanshb03' }, new Date('2026-12-01')));
    const n = await closeMissing(db(), 'github-vanshb03', new Date('2026-12-05'));
    expect(n).toBeGreaterThanOrEqual(1);
    const { rows: [g] } = await db().query(`select is_closed from jobs where id=$1`, [gone.id]);
    expect(g.is_closed).toBe(true);
    void x;
  });

  it('hides scam / agency postings as Tier 4', async () => {
    const s = await tx('system', (c) => upsertJob(c, { company: 'QuickHire', role: 'Remote Data Entry Intern', apply_url: 'https://example-jobs.biz/1', jd_text: 'No experience needed! $120/hr. Pay a training fee of $50 to start. Contact us on Telegram for interview.', source: 'indeed' }));
    const { rows: [j] } = await db().query(`select source_tier, hidden_reason from jobs where id=$1`, [s.id]);
    expect(j.source_tier).toBe(4);
    expect(j.hidden_reason).toMatch(/Scam/);
  });

  it('logs every status change to status_events with the actor', async () => {
    const { rows: [job] } = await db().query(`select id from jobs limit 1`);
    const app = await tx('user', async (c) => (await c.query(`insert into applications (job_id, status) values ($1,'shortlisted') returning id`, [job.id])).rows[0]);
    await tx('apply_engine', (c) => c.query(`update applications set status='dry_run_ok' where id=$1`, [app.id]));
    const { rows } = await db().query(`select from_status, to_status, source from status_events where application_id=$1 order by id`, [app.id]);
    expect(rows).toEqual([
      { from_status: null, to_status: 'shortlisted', source: 'user' },
      { from_status: 'shortlisted', to_status: 'dry_run_ok', source: 'apply_engine' },
    ]);
  });
});
