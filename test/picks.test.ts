import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, db, PICKS_COLUMNS, tx, upsertJob } from '@autopilot/core';
import { ingestSimplify } from '../apps/worker/src/ingest/index.ts';
import { rescoreJobs } from '../apps/worker/src/rank.ts';
import { localNow, picksDue, runDailyPicks, type Review } from '../apps/worker/src/picks/run.ts';
import { syncSheet } from '../apps/worker/src/sheets/mirror.ts';
import { freshDb, hasDb } from './helpers.ts';

const listings = readFileSync(new URL('./fixtures/simplify-listings.json', import.meta.url), 'utf8');
const profile = JSON.parse(readFileSync(new URL('./fixtures/hardware-profile.json', import.meta.url), 'utf8'));
profile.links = { github: 'https://github.com/your-handle' }; // no portfolio: no network in tests
profile.work_authorization = { authorized_us: true, needs_sponsorship_now: false, needs_sponsorship_future: true, citizen: false };

describe('local time', () => {
  it('uses the picks time zone', () => {
    expect(localNow('America/Chicago', new Date('2027-01-05T03:30:00Z'))).toEqual({ day: '2027-01-04', hour: 21 });
    expect(localNow('Not/AZone', new Date('2027-01-05T03:30:00Z'))).toEqual({ day: '2027-01-05', hour: 3 });
  });
});

describe.runIf(hasDb)('daily search → picks → sheet', () => {
  beforeAll(async () => {
    await freshDb('autopilot_test_picks');
    await db().query(`insert into profile (data) values ($1)`, [profile]);
  });
  afterAll(async () => { await closeDb(); });

  it('ingests SimplifyJobs (skips unchanged downloads), filters and scores', async () => {
    let calls = 0, lastHeaders: any;
    const fake = (async (_u: string, init: any) => {
      calls++; lastHeaders = init?.headers ?? {};
      if (lastHeaders['if-none-match'] === '"v1"') return new Response(null, { status: 304 });
      return new Response(listings, { headers: { etag: '"v1"', 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const first = await ingestSimplify({ fetchImpl: fake });
    expect(first.error).toBeUndefined();
    expect(first.jobs_new).toBeGreaterThan(15);
    const again = await ingestSimplify({ fetchImpl: fake });
    expect(lastHeaders['if-none-match']).toBe('"v1"');
    expect(again).toMatchObject({ rows_seen: 0, jobs_new: 0 });
    expect(calls).toBe(2);

    // A company-board job that says it won't sponsor, with no term in the title.
    await tx('system', (c) => upsertJob(c, {
      company: 'Volt EV', role: 'Firmware Engineering Intern', apply_url: 'https://jobs.lever.co/volt/1', source: 'lever-api',
      jd_text: 'Summer 2027 internship. Embedded C firmware for STM32 microcontrollers, SPI, I2C, CAN bus. Python. We are unable to sponsor visas.',
    }));

    const r = await rescoreJobs();
    expect(r.scored).toBeGreaterThan(15);
    const { rows } = await db().query(`select company, role, filter_reason, flags, profile_fit, fit_breakdown, no_sponsorship, terms from jobs`);
    const by = (re: RegExp) => rows.find((x) => re.test(`${x.company} ${x.role}`))!;
    expect(by(/ByteDance AI Perception/).filter_reason).toMatch(/Master's\/PhD/);
    expect(by(/Chemist Intern/).filter_reason).toMatch(/not an ECE\/CS/);
    const volt = by(/Volt EV/);
    expect(volt.filter_reason).toBeNull();
    expect(volt.no_sponsorship).toBe(true);
    expect(volt.flags).toContain('🛂 no sponsorship');
    expect(volt.profile_fit).toBeGreaterThan(60);
    expect(volt.fit_breakdown.buckets).toHaveLength(6);
    const ds = by(/BNY Data Science Intern/);
    expect(ds.filter_reason).toBeNull();
    expect(ds.terms).toEqual(['Summer 2027']);

    // The toggle: hide no-sponsorship roles instead of flagging them.
    await db().query(`update settings set search_prefs = '{"no_sponsorship":"hide"}'`);
    await rescoreJobs();
    expect((await db().query(`select filter_reason from jobs where company = 'Volt EV'`)).rows[0].filter_reason).toBe('no visa sponsorship');
    await db().query(`update settings set search_prefs = '{}'`);
    await rescoreJobs();
  });

  it('picks the best eligible jobs once a day, with an AI review when a model is available', async () => {
    await db().query(`update settings set picks_hour = 8, picks_tz = 'UTC', picks_count = 3`);
    expect(await picksDue(new Date('2027-01-05T07:00:00Z'))).toBe(false);
    expect(await picksDue(new Date('2027-01-05T09:00:00Z'))).toBe(true);

    const seen: string[] = [];
    const model = async (_s: string, user: string): Promise<Review> => {
      seen.push(user);
      return {
        score: 88, summary: 'Strong embedded match', red_flags: [],
        buckets: [{ category: 'Skills and tools overlap', score: 36, max: 40, evidence: ['JD: "STM32" / Profile: "STM32 Nucleo"'] }],
        gaps: [{ gap: 'FreeRTOS', steps: ['Port the EV firmware to FreeRTOS'] }],
        cover_letter: 'I am passionate about firmware.\nAt my EV team I wrote STM32 firmware.',
        resume_edits: ['[KEYWORDS] Add CAN bus to skills'], missing_keywords: ['FreeRTOS'],
      };
    };
    const r = await runDailyPicks({ model, now: new Date('2027-01-05T09:00:00Z') });
    expect(r).toMatchObject({ day: '2027-01-05', picked: 3, reviewed: 3, errors: 0 });
    expect(await picksDue(new Date('2027-01-05T10:00:00Z'))).toBe(false);
    expect(seen[0]).toMatch(/Skills and tools overlap: 40/);
    expect(seen[0]).toMatch(/does not need sponsorship now but will in the future/);
    expect(seen[0]).not.toContain(profile.email);

    const { rows: picks } = await db().query(`select p.*, j.company, j.filter_reason, j.fit_score from daily_picks p join jobs j on j.id = p.job_id order by rank`);
    expect(picks.map((p) => p.rank)).toEqual([1, 2, 3]);
    for (const p of picks) { expect(p.filter_reason).toBeNull(); expect(p.fit_score).toBe(88); }
    expect(picks[0].best_match).toBeGreaterThanOrEqual(picks[2].best_match);
    expect(picks[0].ai.cover_letter).not.toMatch(/passionate/i);

    // Next day: never the same job twice. Without a model, picks still come with the computed breakdown.
    const r2 = await runDailyPicks({ model: null, now: new Date('2027-01-06T09:00:00Z') });
    expect(r2).toMatchObject({ picked: 3, reviewed: 0 });
    const { rows: [dup] } = await db().query(`select count(*)::int as n from (select job_id from daily_picks group by job_id having count(*) > 1) x`);
    expect(dup.n).toBe(0);

    // "Run picks now" works any time.
    await db().query(`update settings set picks_requested_at = now()`);
    expect(await picksDue(new Date('2027-01-06T01:00:00Z'))).toBe(true);
  });

  it('puts picks in the sheet and emails the day once through your own script', async () => {
    await db().query(`update settings set sheets_webhook_url = 'https://script.google.com/macros/s/X/exec', picks_ran_on = '2027-01-05'`);
    const bodies: any[] = [];
    const fake = (async (_u: string, init: any) => {
      const b = JSON.parse(init.body); bodies.push(b);
      return new Response(JSON.stringify({ ok: true, url: 'https://docs.google.com/spreadsheets/d/abc', manual: [], version: 2, emailed: b.digest?.day ?? null }));
    }) as unknown as typeof fetch;
    const out = await syncSheet(fake);
    expect(out).toMatchObject({ picks: 6, emailed: true });
    expect(bodies[0].picks.header).toEqual([...PICKS_COLUMNS]);
    const row = Object.fromEntries(PICKS_COLUMNS.map((c, i) => [c, bodies[0].picks.rows.find((r: any[]) => r[0] === '2027-01-05')[i]]));
    expect(row).toMatchObject({ 'AI Score': 88, Improvements: '[KEYWORDS] Add CAN bus to skills', Why: 'Strong embedded match' });
    expect(bodies[0].digest.subject).toBe('3 internship picks for 2027-01-05');
    expect(bodies[0].digest.html).toMatch(/Nothing has been sent or applied to/);
    const { rows: [s] } = await db().query(`select picks_emailed_on::text as d, sheets_script_version as v from settings`);
    expect(s).toEqual({ d: '2027-01-05', v: 2 });
    await syncSheet(fake);
    expect(bodies[1].digest).toBeNull();
  });
});
