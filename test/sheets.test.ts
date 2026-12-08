import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appsScriptSource, closeDb, db, SHEET_COLUMNS, sheetCell, tx, upsertJob } from '@autopilot/core';
import { sheetDue, syncSheet } from '../apps/worker/src/sheets/mirror.ts';
import { freshDb, hasDb } from './helpers.ts';

describe('sheet cells', () => {
  it('neutralizes formulas from job data', () => {
    expect(sheetCell('=IMPORTXML("http://evil")')).toBe(`'=IMPORTXML("http://evil")`);
    expect(sheetCell('+1')).toBe(`'+1`);
    expect(sheetCell('Stripe')).toBe('Stripe');
    expect(sheetCell(null)).toBe('');
    expect(sheetCell(3)).toBe(3);
  });
  it('embeds only the hex secret in the Apps Script', () => {
    const src = appsScriptSource("abc123'; evil()");
    expect(src).toContain("const SECRET = 'abc123e';");
    expect(src).toContain('function doPost(e)');
  });
});

describe.runIf(hasDb)('Google Sheets mirror', () => {
  beforeAll(async () => { await freshDb('autopilot_test_sheets'); });
  afterAll(async () => { await closeDb(); });

  it('does nothing until set up, then pushes applications and imports Manual Add URLs', async () => {
    expect(await syncSheet()).toEqual({ skipped: 'not set up' });
    expect(await sheetDue()).toBe(false);

    const j = await tx('system', (c) => upsertJob(c, { company: '=Evil Co', role: 'FPGA Intern', apply_url: 'https://jobs.lever.co/zoox/1', source: 'lever-api' }));
    const k = await tx('system', (c) => upsertJob(c, { company: 'Ignored', role: 'SWE Intern', apply_url: 'https://jobs.lever.co/x/2', source: 'lever-api' }));
    await db().query(`insert into applications (job_id, status, packet_only) values ($1, 'ready_for_review', true), ($2, 'new', false)`, [j.id, k.id]);
    await db().query(`update settings set sheets_webhook_url = 'https://script.google.com/macros/s/X/exec'`);
    expect(await sheetDue()).toBe(true);

    let sent: any;
    const fake = (async (_url: string, init: any) => {
      sent = JSON.parse(init.body);
      return new Response(JSON.stringify({ ok: true, url: 'https://docs.google.com/spreadsheets/d/abc', manual: ['https://boards.greenhouse.io/acme/jobs/9', 'not a url'] }));
    }) as unknown as typeof fetch;
    const r = await syncSheet(fake);
    expect(r).toMatchObject({ rows: 1, manual: 2 });

    const { rows: [s] } = await db().query(`select * from settings`);
    expect(sent.secret).toBe(s.sheets_secret);
    expect(sent.header).toEqual([...SHEET_COLUMNS]);
    const row = Object.fromEntries(SHEET_COLUMNS.map((c, i) => [c, sent.rows[0][i]]));
    expect(row).toMatchObject({ Company: `'=Evil Co`, Role: 'FPGA Intern', Status: 'ready_for_review', Source: 'manual (JD pasted)', 'Next Action': 'Review packet, apply yourself' });
    expect(row['Packet link']).toMatch(/\/review\/[0-9a-f-]{36}$/);
    expect(s.sheets_url).toBe('https://docs.google.com/spreadsheets/d/abc');
    expect(s.sheets_error).toBeNull();
    const { rows: q } = await db().query(`select url from manual_queue`);
    expect(q.map((x) => x.url)).toEqual(['https://boards.greenhouse.io/acme/jobs/9']);
    expect(await sheetDue()).toBe(false);

    // A status change makes it due again right away.
    await db().query(`update applications set status = 'submitted', submitted_at = now() where job_id = $1`, [j.id]);
    expect(await sheetDue()).toBe(true);
  });

  it('records a readable error when Google returns a login page instead of JSON', async () => {
    const html = (async () => new Response('<html>Sign in</html>', { status: 200 })) as unknown as typeof fetch;
    const r = await syncSheet(html);
    expect(r.error).toMatch(/Anyone/);
    const { rows: [s] } = await db().query(`select sheets_error from settings`);
    expect(s.sheets_error).toMatch(/Anyone/);
    expect(await sheetDue()).toBe(false); // retried after 15 minutes, not every minute
  });
});
