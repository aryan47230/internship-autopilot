/**
 * Worker process (spec 11, scheduler.ts). Runs on the always-on VM.
 *  - ingest:  every 2 hours (GitHub lists, SimplifyJobs list, watched ATS boards), then eligibility + weighted fit
 *  - picks:   daily at Settings → Daily picks hour: top new matches, AI review, sheet + email to you
 *  - sweep:   every minute: shortlisted → packet + dry run; approved → submit
 *  - resumes: every minute: import Overleaf templates, build "Tailor resume" requests
 *  - ghosting: daily: submitted + no response for 30 days → ghosted
 * The web app only writes statuses; this process does all browser + Claude work.
 */
import { pathToFileURL } from 'node:url';
import { PgBoss } from 'pg-boss';
import type { Browser } from 'playwright';
import { db, randomGapMs, tx } from '@autopilot/core';
import { dryRun, submit } from './apply/engine.ts';
import { launchBrowser } from './browser.ts';
import { ingestBoards, ingestGithub, ingestSimplify, manualAdd } from './ingest/index.ts';
import { fillMissingJds } from './ingest/jd-fetch.ts';
import { refreshPostingMeta } from './ingest/posting-dates.ts';
import { packetModelFromEnv } from './packet/generate.ts';
import { buildPacket, onShortlisted } from './pipeline.ts';
import { rescoreJobs } from './rank.ts';
import { picksDue, runDailyPicks } from './picks/run.ts';
import { sheetDue, syncSheet } from './sheets/mirror.ts';
import { runPendingDrafts, runPendingSearches } from './contacts/run.ts';
import { runPendingImports } from './import/run.ts';
import { runPendingBuilds, runPendingTemplates } from './templates/run.ts';

const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

let browser: Browser | null = null;
async function getBrowser() {
  if (!browser || !browser.isConnected()) browser = await launchBrowser();
  return browser;
}

let nextSubmitAt = 0;
let lastSweepAt = Date.now();

let ingesting = false;

/**
 * Tailored resumes (Resumes page) are checked every few seconds instead of once per sweep, so a
 * build starts right away and doesn't wait behind ingest, packets or the Sheets sync.
 */
let building = false;
export async function buildResumesNow() {
  if (building) return 0;
  building = true;
  try { const n = await runPendingBuilds(); if (n) log('tailored resumes', n); return n; }
  catch (e: any) { log('tailored resumes failed', e?.message); return 0; }
  finally { building = false; }
}
/** Scan all sources. Unforced runs skip if a scan finished in the last 10 minutes
 *  (e.g. leftover queued jobs from an earlier worker start). */
export async function runIngest(force = false) {
  if (ingesting) return;
  if (!force) {
    const { rows: [r] } = await db().query(`select max(finished_at) > now() - interval '10 minutes' as recent from ingest_runs where error is null`);
    if (r?.recent) { log('ingest skipped (ran <10 min ago)'); return; }
  }
  ingesting = true;
  try { await ingestAll(); } finally { ingesting = false; }
}

async function ingestAll() {
  log('ingest start');
  log('github', JSON.stringify(await ingestGithub()));
  log('simplify', JSON.stringify(await ingestSimplify()));
  // Rank right away so new list jobs show up filtered (term, field, 🛂/🇺🇸) without waiting for
  // the few hundred company boards, then read the JDs the lists don't carry and rank again.
  log('rank', JSON.stringify(await rescoreJobs()));
  log('jds', JSON.stringify(await fillMissingJds()));
  log('boards', JSON.stringify(await ingestBoards()));
  // The lists date a job by when they added it; the employer's own system knows when it really went up.
  log('posting dates', JSON.stringify(await refreshPostingMeta()));
  log('rank', JSON.stringify(await rescoreJobs()));
}

export async function sweep() {
  await db().query(`insert into worker_heartbeat (id, at) values (true, now()) on conflict (id) do update set at = now()`);
  // 0) "Scan now" button in the app
  // 0b) the laptop just woke from sleep (no sweep for 10+ minutes) → scan
  const { rowCount: scan } = await db().query(`update settings set scan_requested_at = null where scan_requested_at is not null`);
  const woke = Date.now() - lastSweepAt > 10 * 60_000;
  lastSweepAt = Date.now();
  if (scan || woke) { if (woke) log('woke from sleep'); await runIngest(!!scan); }
  // 0b1) Search or weight settings changed → rescore every job (no new downloads)
  const { rowCount: rerank } = await db().query(`update settings set rank_requested_at = null where rank_requested_at is not null`);
  if (rerank) log('rank', JSON.stringify(await rescoreJobs()));
  // 0b2) Daily picks (Settings → Daily picks): rescore with current settings, then pick + review the best new jobs
  try {
    if (await picksDue()) { log('rank', JSON.stringify(await rescoreJobs())); log('picks', JSON.stringify(await runDailyPicks())); }
  } catch (e: any) { log('picks failed', e?.message); await db().query(`update settings set picks_requested_at = null`); }
  // 0c) Google Sheets mirror: after any change, or every 15 minutes
  if (await sheetDue()) log('sheets', JSON.stringify(await syncSheet()));
  // 1) shortlisted → packet + dry run (one at a time; packets cost API tokens)
  //    packet_only (Generate packet from a JD) → packet only; never opens or submits the form
  const { rows: todo } = await db().query(
    `select id, packet_only from applications
      where (status = 'shortlisted' and not packet_only) or (packet_only and packet_requested) order by updated_at limit 3`);
  for (const r of todo) {
    log(r.packet_only ? 'packet (manual application)' : 'packet+dry-run', r.id);
    try {
      const deps = { browser: await getBrowser(), model: packetModelFromEnv() };
      if (r.packet_only) await buildPacket(r.id, [], deps);
      else await onShortlisted(r.id, deps);
    } catch (e: any) {
      log('packet failed', r.id, e?.message);
      await tx('system', (c) => c.query(
        `update applications set status = case when submitted_at is null then 'needs_input'::app_status else status end,
           packet_requested = false, notes = concat_ws(E'\n', notes, $2::text) where id = $1`, [r.id, `Packet failed: ${e?.message}`]));
    }
  }
  // 1b) edited packets (status packet_drafted, idle > 1 min) → re-dry-run
  const { rows: edited } = await db().query(
    `select id from applications where status = 'packet_drafted' and not packet_only and updated_at < now() - interval '1 minute' order by updated_at limit 3`);
  for (const r of edited) { log('re-dry-run', r.id); await dryRun(r.id, { browser: await getBrowser() }); }
  // 1c) URLs pasted into the app
  const { rows: urls } = await db().query(`select url from manual_queue where processed_at is null limit 5`);
  for (const u of urls) {
    try { await manualAdd(u.url); await db().query(`update manual_queue set processed_at = now() where url = $1`, [u.url]); }
    catch (e: any) { await db().query(`update manual_queue set processed_at = now(), error = $2 where url = $1`, [u.url, String(e?.message ?? e)]); }
  }
  // 1d) Profile imports, contact searches and outreach drafts (drafts only: nothing is ever sent)
  for (const [name, step] of [['imports', runPendingImports], ['contact searches', runPendingSearches], ['drafts', () => runPendingDrafts()],
      ['resume templates', runPendingTemplates]] as const) {
    try { const n = await step(); if (n) log(name, n); } catch (e: any) { log(`${name} failed`, e?.message); }
  }
  await buildResumesNow();
  // 2) approved → submit, respecting the random 30–120 s gap
  if (Date.now() < nextSubmitAt) return;
  const { rows: [next] } = await db().query(`select id from applications where status = 'approved' and not packet_only order by approved_at limit 1`);
  if (next) {
    log('submit', next.id);
    const r = await submit(next.id, { browser: await getBrowser() });
    log('submit result', next.id, r.result, r.detail);
    const { rows: [s] } = await db().query(`select min_gap_seconds, max_gap_seconds from settings`);
    nextSubmitAt = Date.now() + (r.retryAfterMs ?? randomGapMs(s.min_gap_seconds, s.max_gap_seconds));
  }
}

export async function ghosting() {
  const { rowCount } = await tx('system', (c) => c.query(
    `update applications set status = 'ghosted'
      where status = 'submitted' and first_response_at is null and submitted_at < now() - interval '30 days'`));
  log('ghosted', rowCount);
}

async function main() {
  const boss = new PgBoss(process.env.DATABASE_URL!);
  boss.on('error', (e) => log('pg-boss error', e));
  await boss.start();
  for (const q of ['ingest', 'sweep', 'ghosting']) await boss.createQueue(q);
  await boss.schedule('ingest', '7 */2 * * *');
  await boss.schedule('sweep', '* * * * *');
  await boss.schedule('ghosting', '15 9 * * *');
  await boss.work('ingest', () => runIngest());
  await boss.work('sweep', async () => { await sweep(); });
  await boss.work('ghosting', async () => { await ghosting(); });
  await boss.send('ingest', {}); // run once at boot
  const builds = setInterval(() => { void buildResumesNow(); }, 3000);
  log('worker started');
  const stop = async () => { log('stopping'); clearInterval(builds); await boss.stop(); await browser?.close(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e); process.exit(1); });
