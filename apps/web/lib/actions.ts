'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { canonicalUrl, upsertJob } from '@autopilot/core';
import { normalizeQuestion } from '@autopilot/core/profile';
import { checkPassword, endSession, requireAuth, startSession } from './auth';
import { db, tx } from './db';

export async function login(_: unknown, fd: FormData) {
  if (!checkPassword(String(fd.get('password') ?? ''))) return { error: 'Wrong password' };
  await startSession();
  redirect('/');
}
export async function logout() { await endSession(); redirect('/login'); }

/** Kill switch (rule 8). */
export async function setPaused(paused: boolean) {
  await requireAuth();
  await db().query(`update settings set submissions_paused = $1`, [paused]);
  revalidatePath('/', 'layout');
}

/** Triage: → shortlist (worker builds packet + dry run), ← skip, ↑ high priority. */
export async function triage(jobId: string, action: 'shortlist' | 'skip' | 'priority') {
  await requireAuth();
  const status = action === 'skip' ? 'skipped' : 'shortlisted';
  await tx('user', (c) => c.query(
    `insert into applications (job_id, status, priority) values ($1, $2::app_status, $3)
     on conflict (job_id) do update set status = case when applications.status in ('new','skipped') then excluded.status else applications.status end,
                                        priority = coalesce(excluded.priority, applications.priority)`,
    [jobId, status, action === 'priority' ? 'high' : null]));
  revalidatePath('/jobs');
}

/** Approve & Apply. The worker re-checks every safety rule before it clicks Submit. */
export async function approve(appId: string) {
  await requireAuth();
  const res = await tx('user', (c) => c.query(
    `update applications set status = 'approved', approved_at = now()
      where id = $1 and status = 'dry_run_ok' and not packet_only returning id`, [appId]));
  if (!res.rowCount) throw new Error('Only applications with a clean dry run can be approved');
  revalidatePath(`/review/${appId}`);
}

export async function setStatus(appId: string, status: 'skipped' | 'withdrawn' | 'dry_run_ok' | 'submitted') {
  await requireAuth();
  // 'submitted' here = you applied yourself via "Open form myself"
  await tx('user', (c) => c.query(
    `update applications set status = $2::app_status, submitted_at = case when $2 = 'submitted' then coalesce(submitted_at, now()) else submitted_at end,
            approved_at = case when $2 = 'dry_run_ok' then null else approved_at end
      where id = $1`, [appId, status]));
  revalidatePath(`/review/${appId}`);
}

/** Save edits → new packet version → re-dry-run (the worker picks up packet_drafted). Approval resets. */
export async function saveEdits(appId: string, fd: FormData) {
  await requireAuth();
  const { rows: [p] } = await db().query(`select * from packets where application_id = $1 order by version desc limit 1`, [appId]);
  if (!p) throw new Error('No packet');
  const answers: Record<string, string> = { ...(p.answers ?? {}) };
  const remember: [string, string][] = [];
  for (const [k, v] of fd.entries()) {
    if (k.startsWith('answer:')) {
      const q = k.slice(7);
      answers[q] = String(v);
      if (fd.get(`remember:${q}`)) remember.push([q, String(v)]);
    }
  }
  const cover = fd.has('cover_letter') ? String(fd.get('cover_letter') ?? '') || null : p.cover_letter;
  await tx('user', async (c) => {
    await c.query(
      `insert into packets (application_id, version, fit_summary, tailored_bullets, cover_letter, answers, field_values, needs_input,
                            resume_pdf_path, cover_letter_pdf_path, contacts, resume_choice, resume_tex_path)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [appId, p.version + 1, p.fit_summary, JSON.stringify(p.tailored_bullets), cover, answers, p.field_values,
       JSON.stringify([
         ...Object.entries(answers).filter(([, a]) => /\[NEEDS INPUT/i.test(a)).map(([q]) => q),
         ...(p.needs_input ?? []).filter((n: string) => n.startsWith('Warning')),
       ]),
       p.resume_pdf_path, cover === p.cover_letter ? p.cover_letter_pdf_path : null, p.contacts, p.resume_choice, p.resume_tex_path]);
    await c.query(`update applications set status = case when submitted_at is not null then status when packet_only then 'ready_for_review'::app_status else 'packet_drafted'::app_status end, packet_edited_at = now(), approved_at = null where id = $1`, [appId]);
    for (const [q, a] of remember) {
      await c.query(`insert into saved_answers (question_key, question, answer) values ($1, $2, $3)
                     on conflict (question_key) do update set answer = excluded.answer, updated_at = now()`, [normalizeQuestion(q), q, a]);
    }
  });
  revalidatePath(`/review/${appId}`);
}

export async function saveProfile(_: unknown, fd: FormData) {
  await requireAuth();
  let data: unknown;
  try { data = JSON.parse(String(fd.get('profile') ?? '')); } catch (e: any) { return { error: `Invalid JSON: ${e.message}` }; }
  const d = data as any;
  if (!d?.name?.first || !d?.email || !Array.isArray(d?.education) || !d?.work_authorization) return { error: 'Missing required keys: name.first, email, education[], work_authorization' };
  await db().query(`insert into profile (data) values ($1)`, [data]);
  revalidatePath('/profile');
  return { ok: true };
}

export async function deleteSavedAnswer(key: string) {
  await requireAuth();
  await db().query(`delete from saved_answers where question_key = $1`, [key]);
  revalidatePath('/profile');
}

export async function saveSettings(fd: FormData) {
  await requireAuth();
  const n = (k: string, d: number) => Math.max(0, Number(fd.get(k) ?? d) || d);
  await db().query(`update settings set max_per_day = least($1, 25), max_per_hour_per_domain = least($2, 3), min_gap_seconds = greatest($3, 30), max_gap_seconds = greatest($4, 30), target_season = $5`,
    [n('max_per_day', 25), n('max_per_hour_per_domain', 3), n('min_gap_seconds', 30), n('max_gap_seconds', 120), String(fd.get('target_season') ?? '2027')]);
  revalidatePath('/settings');
}

export async function addBoard(fd: FormData) {
  await requireAuth();
  const ats = String(fd.get('ats')); const board = String(fd.get('board') ?? '').trim();
  if (!['greenhouse', 'lever', 'ashby'].includes(ats) || !/^[\w.-]+$/.test(board)) return;
  await db().query(`insert into watch_boards (ats, board, company, added_by) values ($1, $2, $3, 'manual') on conflict do nothing`, [ats, board, String(fd.get('company') ?? '') || null]);
  revalidatePath('/settings');
}

export async function setSourceTier(id: string, tier: number | null) {
  await requireAuth();
  await db().query(`update sources set user_tier = $2 where id = $1`, [id, tier]);
  revalidatePath('/settings');
}

export async function addManualUrl(fd: FormData) {
  await requireAuth();
  const url = String(fd.get('url') ?? '').trim();
  try { new URL(url); } catch { return; }
  await db().query(`insert into manual_queue (url) values ($1) on conflict do nothing`, [url]);
  revalidatePath('/jobs');
}

export async function addJobPacket(fd: FormData) {
  await requireAuth();
  const company = String(fd.get('company') ?? '').trim();
  const role = String(fd.get('role') ?? '').trim();
  const location = String(fd.get('location') ?? '').trim();
  const jd = String(fd.get('jd') ?? '').trim();
  let url: URL;
  try { url = new URL(String(fd.get('url') ?? '').trim()); } catch { throw new Error('Enter the job posting URL (https://...).'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      !company || company.length > 200 || !role || role.length > 200 ||
      location.length > 200 || jd.length < 40 || jd.length > 40000) {
    throw new Error('Enter a job title, company, web URL, and complete job description.');
  }
  const id = await tx('user', async (c) => {
    const existing = await c.query('select id from jobs where apply_url = $1 order by date_found limit 1', [canonicalUrl(url.href)]);
    const jobId = existing.rows[0]?.id ?? (await upsertJob(c, {
      company, role, location: location || null, jd_text: jd, apply_url: url.href, source: 'manual',
    })).id;
    await c.query('update jobs set jd_text = $2 where id = $1', [jobId, jd]);
    const { rows: [app] } = await c.query(
      `insert into applications (job_id, status, packet_only, packet_requested)
       values ($1, 'shortlisted', true, true)
       on conflict (job_id) do update set packet_only = true, packet_requested = true, approved_at = null,
         status = case when applications.submitted_at is null then 'shortlisted'::app_status else applications.status end
       where applications.status <> 'submitting'
       returning id`, [jobId]);
    if (!app) throw new Error('This application is currently submitting.');
    return app.id as string;
  });
  revalidatePath('/jobs');
  redirect(`/review/${id}`);
}

export async function requestScan() {
  await requireAuth();
  await db().query(`update settings set scan_requested_at = now()`);
  revalidatePath('/');
}

export async function saveSheetsUrl(fd: FormData) {
  await requireAuth();
  const raw = String(fd.get('url') ?? '').trim();
  let url: string | null = null;
  if (raw) {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.hostname !== 'script.google.com' || !/\/exec$/.test(u.pathname))
      throw new Error('Paste the Web app URL from Apps Script (https://script.google.com/macros/s/.../exec).');
    url = u.href;
  }
  await db().query(`update settings set sheets_webhook_url = $1, sheets_synced_at = null, sheets_error = null`, [url]);
  revalidatePath('/settings');
}

export async function syncSheetNow() {
  await requireAuth();
  await db().query(`update settings set sheets_synced_at = null, sheets_error = null`);
  revalidatePath('/settings');
}
