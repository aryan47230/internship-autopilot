/**
 * Apply Engine (spec 3.4, 3.6, 4). Dry run fills everything and never submits.
 * Submit re-fills the same values, compares the form fingerprint with the approved
 * dry run, and only then clicks Submit. Anything different → needs_input, no submit.
 */
import type { Browser, Page } from 'playwright';
import { assertCanSubmit, db, formFingerprint, randomGapMs, SafetyError, tx, type Profile, type SubmitState } from '@autopilot/core';
import { absPath, putFile } from '../storage.ts';
import { adapterFor as defaultAdapterFor } from './adapters/index.ts';
import { planFill } from './plan.ts';
import type { AtsAdapter, FillReport, FormField } from './types.ts';

export interface EngineDeps {
  browser: Browser;
  adapterFor?: (url: string) => AtsAdapter | null;
  now?: () => Date;
}

export type RunResult = 'ok' | 'needs_input' | 'captcha' | 'login_required' | 'changed' | 'error' | 'submitted' | 'closed' | 'blocked';

async function loadContext(appId: string) {
  const { rows: [r] } = await db().query(
    `select a.*, j.apply_url, j.ats, j.company, j.role,
            p.id as packet_id, p.version as packet_version, p.field_values, p.answers, p.cover_letter, p.resume_pdf_path, p.cover_letter_pdf_path as cover_letter_pdf
       from applications a join jobs j on j.id = a.job_id
       left join lateral (select * from packets where application_id = a.id order by version desc limit 1) p on true
      where a.id = $1`, [appId]);
  if (!r) throw new Error(`application ${appId} not found`);
  const { rows: [prof] } = await db().query(`select data from profile order by updated_at desc limit 1`);
  if (!prof) throw new Error('No profile saved yet');
  return { app: r, profile: prof.data as Profile };
}

async function screenshot(page: Page, appId: string, mode: string, n: number): Promise<string> {
  const buf = await page.screenshot({ fullPage: true });
  return putFile(`screenshots/${appId}/${Date.now()}-${mode}-${n}.png`, buf);
}

interface Collected { fields: FormField[]; report: FillReport; unknown: string[]; screenshots: string[]; fingerprint: string; blocker: { kind: string; detail: string } | null }

/** Open → (blocker check) → discover → plan → fill → screenshot, across steps. Shared by dry run + submit. */
async function openAndFill(page: Page, adapter: AtsAdapter, ctx: Awaited<ReturnType<typeof loadContext>>, mode: string): Promise<Collected> {
  const { app, profile } = ctx;
  await adapter.open(page, app.apply_url);
  const shots: string[] = [];
  let blocker = await adapter.blockers(page);
  const allFields: FormField[] = [];
  const report: FillReport = { fields: [], unfilled_required: [] };
  const unknown: string[] = [];
  let step = 0;
  while (!blocker) {
    const fields = await adapter.discoverFields(page);
    allFields.push(...fields);
    const plan = planFill({
      fields, field_values: app.field_values ?? {}, answers: app.answers ?? {},
      cover_letter: app.cover_letter, profile, hasResume: !!app.resume_pdf_path,
    });
    unknown.push(...plan.unknownQuestions);
    const files = {
      resume: app.resume_pdf_path ? absPath(app.resume_pdf_path) : undefined,
      cover_letter: app.cover_letter_pdf ? absPath(app.cover_letter_pdf) : undefined,
    };
    const r = await adapter.fill(page, plan.assignments, files);
    report.fields.push(...r.fields);
    report.unfilled_required.push(...r.unfilled_required);
    shots.push(await screenshot(page, app.id, mode, step++));
    blocker = await adapter.blockers(page);
    if (blocker || !(await adapter.nextStep(page))) break;
  }
  return { fields: allFields, report, unknown, screenshots: shots, fingerprint: await formFingerprint(allFields), blocker };
}

async function recordRun(appId: string, mode: 'dry_run' | 'submit', packetVersion: number | null, c: Partial<Collected>, result: RunResult, error?: string) {
  const { rows: [r] } = await db().query(
    `insert into fill_runs (application_id, mode, packet_version, form_fingerprint, fields, unfilled_required, screenshots, result, error, finished_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9, now()) returning id, finished_at`,
    [appId, mode, packetVersion, c.fingerprint ?? null, JSON.stringify(c.report?.fields ?? []),
     JSON.stringify([...(c.report?.unfilled_required ?? []), ...(c.unknown ?? []).map((q) => `New question: ${q}`)]),
     c.screenshots ?? [], result, error ?? null]);
  return r;
}

async function setStatus(appId: string, actor: string, status: string, note?: string) {
  await tx(actor, (c) => c.query(
    `update applications set status = $2::app_status, notes = case when $3::text is null then notes else concat_ws(E'\n', notes, $3::text) end where id = $1`,
    [appId, status, note ?? null]));
}

export interface DryRunOutcome { result: RunResult; unfilledRequired: string[]; newQuestions: string[]; fingerprint?: string; screenshots: string[]; error?: string }

/** Dry run: fill everything, screenshot, NEVER submit. */
export async function dryRun(appId: string, deps: EngineDeps): Promise<DryRunOutcome> {
  const ctx = await loadContext(appId);
  if (ctx.app.packet_only) throw new Error('Packet-only application: the form is never opened or filled');
  const adapter = (deps.adapterFor ?? defaultAdapterFor)(ctx.app.apply_url ?? '');
  if (!adapter) {
    await recordRun(appId, 'dry_run', ctx.app.packet_version, {}, 'error', `No adapter for ${ctx.app.ats}`);
    await setStatus(appId, 'apply_engine', 'needs_input', `Auto-fill isn't supported for this site (${ctx.app.ats}). Use "Open form myself".`);
    return { result: 'error', unfilledRequired: [], newQuestions: [], screenshots: [], error: 'unsupported ATS' };
  }
  const page = await deps.browser.newPage({ viewport: { width: 1280, height: 1600 } });
  try {
    const c = await openAndFill(page, adapter, ctx, 'dry');
    let result: RunResult = 'ok';
    if (c.blocker) result = c.blocker.kind === 'captcha' ? 'captcha' : c.blocker.kind === 'login_required' ? 'login_required' : 'closed';
    else if (c.report.unfilled_required.length || c.unknown.length) result = 'needs_input';
    await recordRun(appId, 'dry_run', ctx.app.packet_version, c, result);
    // An optional unknown question doesn't block, but it is surfaced for review.
    const blocking = c.report.unfilled_required.length > 0 || !!c.blocker;
    const status = blocking ? 'needs_input' : 'dry_run_ok';
    const note = c.blocker ? `Dry run stopped: ${c.blocker.kind} (${c.blocker.detail})` : undefined;
    await setStatus(appId, 'apply_engine', status, note);
    return { result: blocking ? result : 'ok', unfilledRequired: c.report.unfilled_required, newQuestions: c.unknown, fingerprint: c.fingerprint, screenshots: c.screenshots };
  } catch (e: any) {
    const msg = String(e?.message ?? e).split('\n')[0];
    await recordRun(appId, 'dry_run', ctx.app.packet_version, {}, 'error', msg);
    await setStatus(appId, 'apply_engine', 'needs_input', `Dry run failed: ${msg}`);
    return { result: 'error', unfilledRequired: [], newQuestions: [], screenshots: [], error: msg };
  } finally {
    await page.close();
  }
}

/** Gather everything rule 4.3 needs, inside the caller's transaction. */
async function submitState(c: import('pg').PoolClient, appId: string): Promise<SubmitState & { dry_fingerprint: string | null }> {
  const { rows: [a] } = await c.query(
    `select a.*, j.ats, j.company, j.role, j.dedupe_key,
            (select max(version) from packets p where p.application_id = a.id) as packet_version
       from applications a join jobs j on j.id = a.job_id where a.id = $1 for update of a`, [appId]);
  const { rows: [d] } = await c.query(
    `select packet_version, result, form_fingerprint, finished_at from fill_runs
      where application_id = $1 and mode = 'dry_run' order by started_at desc limit 1`, [appId]);
  const { rows: [dup] } = await c.query(
    `select count(*)::int as n from applications a2 join jobs j2 on j2.id = a2.job_id
      where a2.id <> $1 and a2.submitted_at is not null
        and (a2.job_id = $2 or (lower(j2.company) = lower($3) and lower(j2.role) = lower($4)))`,
    [appId, a.job_id, a.company, a.role]);
  const { rows: [s] } = await c.query(`select * from settings`);
  const { rows: [cnt] } = await c.query(
    `select count(*) filter (where a.submitted_at > now() - interval '24 hours')::int as day,
            count(*) filter (where a.submitted_at > now() - interval '1 hour' and j.ats = $1)::int as hour_domain,
            max(a.submitted_at) as last
       from applications a join jobs j on j.id = a.job_id where a.submitted_at is not null`, [a.ats]);
  const maxDay = Math.min(s.max_per_day, Number(process.env.MAX_SUBMISSIONS_PER_DAY ?? s.max_per_day));
  return {
    status: a.status, approved_at: a.approved_at, packet_edited_at: a.packet_edited_at,
    current_packet_version: a.packet_version,
    dry_run: d ? { packet_version: d.packet_version, result: d.result, form_fingerprint: d.form_fingerprint, finished_at: d.finished_at } : null,
    already_submitted_for_job: dup.n > 0 || !!a.submitted_at,
    submissions_paused: s.submissions_paused,
    submitted_last_24h: cnt.day, submitted_last_hour_same_domain: cnt.hour_domain, last_submission_at: cnt.last,
    ats: a.ats, packet_only: !!a.packet_only,
    limits: { max_per_day: maxDay, max_per_hour_per_domain: s.max_per_hour_per_domain, min_gap_seconds: s.min_gap_seconds },
    dry_fingerprint: d?.form_fingerprint ?? null,
  };
}

export interface SubmitOutcome { result: RunResult; detail: string; retryAfterMs?: number }

/** Submit an APPROVED application. Every rule in 4.3 is checked before the click. */
export async function submit(appId: string, deps: EngineDeps): Promise<SubmitOutcome> {
  // 1) Claim: approved → submitting, atomically, only if every check passes.
  let dryFingerprint: string | null = null;
  try {
    await tx('apply_engine', async (c) => {
      const st = await submitState(c, appId);
      assertCanSubmit(st, deps.now?.() ?? new Date());
      dryFingerprint = st.dry_fingerprint;
      await c.query(`update applications set status = 'submitting' where id = $1`, [appId]);
    });
  } catch (e) {
    if (e instanceof SafetyError) {
      if (e.retryable) return { result: 'blocked', detail: e.message, retryAfterMs: e.code === 'rate_gap' ? randomGapMs() : e.code === 'paused' ? 5 * 60_000 : 60 * 60_000 };
      return { result: 'blocked', detail: e.message };
    }
    throw e;
  }

  const ctx = await loadContext(appId);
  const adapter = (deps.adapterFor ?? defaultAdapterFor)(ctx.app.apply_url ?? '');
  const page = await deps.browser.newPage({ viewport: { width: 1280, height: 1600 } });
  const abort = async (result: RunResult, why: string, c: Partial<Collected> = {}) => {
    await recordRun(appId, 'submit', ctx.app.packet_version, c, result, why);
    await setStatus(appId, 'apply_engine', 'needs_input', `Not submitted: ${why}`);
    return { result, detail: why };
  };
  try {
    if (!adapter) return await abort('error', 'no adapter');
    const c = await openAndFill(page, adapter, ctx, 'submit');
    if (c.blocker) return await abort(c.blocker.kind === 'captcha' ? 'captcha' : c.blocker.kind === 'login_required' ? 'login_required' : 'closed', `${c.blocker.kind}: ${c.blocker.detail}. Finish it in the browser yourself.`, c);
    if (c.fingerprint !== dryFingerprint) return await abort('changed', 'the form changed since the dry run you approved', c);
    if (c.report.unfilled_required.length) return await abort('needs_input', `required fields unfilled: ${c.report.unfilled_required.join(', ')}`, c);
    if (c.unknown.length) return await abort('changed', `new questions: ${c.unknown.join(' | ')}`, c);

    // Last check right before the click: kill switch may have been flipped meanwhile.
    const { rows: [s] } = await db().query(`select submissions_paused from settings`);
    if (s.submissions_paused) {
      await recordRun(appId, 'submit', ctx.app.packet_version, c, 'blocked', 'paused');
      await setStatus(appId, 'apply_engine', 'approved');
      return { result: 'blocked', detail: 'Submissions paused', retryAfterMs: 5 * 60_000 };
    }

    await adapter.submit(page);
    const post = await adapter.blockers(page);
    if (post?.kind === 'captcha') return await abort('captcha', 'CAPTCHA appeared on submit. Finish it in the browser yourself.', c);
    const conf = await adapter.confirm(page);
    const finalShot = await screenshot(page, appId, 'confirmation', 99);
    c.screenshots.push(finalShot);
    if (!conf.ok) {
      await recordRun(appId, 'submit', ctx.app.packet_version, c, 'error', conf.evidence);
      await setStatus(appId, 'apply_engine', 'submit_failed', `Submit not confirmed: ${conf.evidence}. Check the screenshot before retrying.`);
      return { result: 'error', detail: conf.evidence };
    }
    await recordRun(appId, 'submit', ctx.app.packet_version, c, 'submitted');
    await tx('apply_engine', (cl) => cl.query(
      `update applications set status='submitted', submitted_at=now(), confirmation_proof=$2,
              follow_up_at = now() + interval '7 days' where id=$1`, [appId, finalShot]));
    return { result: 'submitted', detail: conf.evidence };
  } catch (e: any) {
    const msg = String(e?.message ?? e).split('\n')[0];
    await recordRun(appId, 'submit', ctx.app.packet_version, {}, 'error', msg);
    await setStatus(appId, 'apply_engine', 'submit_failed', `Submit error: ${msg}`);
    return { result: 'error', detail: msg };
  } finally {
    await page.close();
  }
}
