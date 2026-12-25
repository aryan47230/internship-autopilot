'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { canonicalUrl, upsertJob } from '@autopilot/core';
import { normalizeQuestion } from '@autopilot/core/profile';
import { CATEGORIES, categoryInterestFrom } from '@autopilot/core/category';
import { PROVIDERS } from '@autopilot/core/resume-ai';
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
  revalidatePath('/picks');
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
                            resume_pdf_path, cover_letter_pdf_path, contacts, resume_choice, resume_tex_path, resume_zip_path)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [appId, p.version + 1, p.fit_summary, JSON.stringify(p.tailored_bullets), cover, answers, p.field_values,
       JSON.stringify([
         ...Object.entries(answers).filter(([, a]) => /\[NEEDS INPUT/i.test(a)).map(([q]) => q),
         ...(p.needs_input ?? []).filter((n: string) => n.startsWith('Warning')),
       ]),
       p.resume_pdf_path, cover === p.cover_letter ? p.cover_letter_pdf_path : null, p.contacts, p.resume_choice, p.resume_tex_path, p.resume_zip_path]);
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

/** Settings → Resume AI: which model tailors resumes (API keys stay in .env). */
export async function saveResumeAi(fd: FormData) {
  await requireAuth();
  const provider = String(fd.get('provider') ?? '');
  const model = String(fd.get('model') ?? '').trim().slice(0, 120);
  const url = String(fd.get('ollama_url') ?? '').trim().slice(0, 200);
  const ollama_url = /^https?:\/\/[^\s]+$/.test(url) ? url : '';
  const value = (PROVIDERS as readonly string[]).includes(provider)
    ? { provider, model: /^[\w.:/@+-]*$/.test(model) ? model : '', ollama_url }
    : {};
  await db().query(`update settings set resume_ai = $1`, [value]);
  revalidatePath('/settings');
  revalidatePath('/resume');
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
  revalidatePath('/resume');
  redirect(`/review/${id}`);
}

/** "Run picks now" on the Picks page: the worker rescores and picks on its next sweep (within a minute). */
export async function requestPicks() {
  await requireAuth();
  await db().query(`update settings set picks_requested_at = now()`);
  revalidatePath('/picks');
}

const clampNum = (v: FormDataEntryValue | null, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return v != null && String(v).trim() !== '' && Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
};

/** Settings → Job search, Ranking and Daily picks. The worker rescores every job with the new settings right away. */
export async function saveSearch(fd: FormData) {
  await requireAuth();
  const terms = fd.getAll('terms').map(String).filter((t) => /^(Spring|Summer|Fall|Winter) 20\d\d$/.test(t));
  const extra = String(fd.get('extra_terms') ?? '').split(',').map((t) => t.trim()).filter((t) => /^(Spring|Summer|Fall|Winter) 20\d\d$/.test(t));
  const fields = fd.getAll('fields').map(String).filter((f) => ['cs', 'ece', 'ds'].includes(f));
  const prefs = {
    terms: [...new Set([...terms, ...extra])],
    keep_unknown_term: fd.get('keep_unknown_term') === 'on',
    fields,
    exclude_grad_only: fd.get('exclude_grad_only') === 'on',
    no_sponsorship: fd.get('no_sponsorship') === 'hide' ? 'hide' : 'flag',
    citizenship_only: fd.get('citizenship_only') === 'hide' ? 'hide' : 'flag',
    category_interest: categoryInterestFrom(Object.fromEntries(CATEGORIES.map((c) => [c, fd.get(`cat_${c}`)]))),
  };
  const fit: Record<string, number> = {};
  for (const k of ['skills', 'experience', 'responsibilities', 'education', 'domain', 'logistics', 'red_flags']) fit[k] = clampNum(fd.get(`fit_${k}`), 0, 100, 0);
  const sort: Record<string, number> = {};
  for (const k of ['fit', 'quality', 'freshness', 'competition']) sort[k] = clampNum(fd.get(`sort_${k}`), 0, 100, 0) / 100;
  const tz = String(fd.get('picks_tz') ?? 'America/Chicago').trim();
  let validTz = 'America/Chicago';
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); validTz = tz; } catch { /* keep default */ }
  await db().query(
    `update settings set search_prefs = $1, fit_weights = $2, sort_weights = $3, picks_enabled = $4, picks_hour = $5, picks_tz = $6,
            picks_count = $7, picks_email = $8, rank_requested_at = now()`,
    [prefs, fit, sort, fd.get('picks_enabled') === 'on', clampNum(fd.get('picks_hour'), 0, 23, 8), validTz,
     clampNum(fd.get('picks_count'), 1, 25, 10), fd.get('picks_email') === 'on']);
  revalidatePath('/settings');
  revalidatePath('/jobs');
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

// ---------- Contacts (drafts only: the app never sends a message or email) ----------

export async function requestContactSearch(fd: FormData) {
  await requireAuth();
  const company = String(fd.get('company') ?? '').trim().slice(0, 200);
  const domain = String(fd.get('domain') ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').slice(0, 200) || null;
  const role = String(fd.get('role') ?? '').trim().slice(0, 200) || null;
  const jobId = String(fd.get('job_id') ?? '');
  if (!company) throw new Error('Enter a company');
  if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new Error('Domain looks wrong (example: stripe.com)');
  await db().query(`insert into contact_searches (company, domain, role, job_id) values ($1, $2, $3, $4)`,
    [company, domain, role, /^[0-9a-f-]{36}$/.test(jobId) ? jobId : null]);
  revalidatePath('/contacts');
  redirect(`/contacts?company=${encodeURIComponent(company)}`);
}

const cleanUrl = (v: FormDataEntryValue | null) => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const u = new URL(s);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Links must start with https://');
  return u.href;
};
const cleanEmail = (v: FormDataEntryValue | null) => {
  const s = String(v ?? '').trim();
  if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new Error('Email looks wrong');
  return s || null;
};
const TYPES = ['recruiter', 'hiring_manager', 'engineer', 'other'];
const CONTACT_STATUSES = ['drafted', 'connection_sent', 'accepted', 'messaged', 'emailed', 'replied', 'no_reply', 'not_relevant'];

export async function addContact(fd: FormData) {
  await requireAuth();
  const name = String(fd.get('name') ?? '').trim().slice(0, 120);
  const company = String(fd.get('company') ?? '').trim().slice(0, 200);
  const type = String(fd.get('type') ?? 'other');
  if (!name || !company || !TYPES.includes(type)) throw new Error('Enter a name, company and type');
  await db().query(
    `insert into contacts (company, name, title, type, email, linkedin_url, source, relevance, drafts_requested)
     values ($1,$2,$3,$4,$5,$6,'manual',70,true)
     on conflict (lower(company), lower(name)) do update set title = excluded.title, email = coalesce(excluded.email, contacts.email),
       linkedin_url = coalesce(excluded.linkedin_url, contacts.linkedin_url), drafts_requested = true, updated_at = now()`,
    [company, name, String(fd.get('title') ?? '').trim().slice(0, 200) || null, type, cleanEmail(fd.get('email')), cleanUrl(fd.get('linkedin_url'))]);
  revalidatePath('/contacts');
}

export async function updateContact(id: string, fd: FormData) {
  await requireAuth();
  const status = String(fd.get('status') ?? 'drafted');
  if (!CONTACT_STATUSES.includes(status)) throw new Error('Bad status');
  await db().query(
    `update contacts set connection_note = $2, email_subject = $3, email_body = $4, status = $5, email = $6, notes = $7,
       sent_at = case when $5 in ('connection_sent','messaged','emailed') then coalesce(sent_at, now()) else sent_at end, updated_at = now()
     where id = $1`,
    [id, String(fd.get('linkedin_note') ?? '').slice(0, 300), String(fd.get('email_subject') ?? '').slice(0, 200),
     String(fd.get('email_body') ?? '').slice(0, 5000), status, cleanEmail(fd.get('email')), String(fd.get('notes') ?? '').slice(0, 2000) || null]);
  revalidatePath('/contacts');
}

export async function redraftContact(id: string) {
  await requireAuth();
  await db().query(`update contacts set drafts_requested = true where id = $1`, [id]);
  revalidatePath('/contacts');
}

export async function deleteContact(id: string) {
  await requireAuth();
  await db().query(`delete from contacts where id = $1`, [id]);
  revalidatePath('/contacts');
}

// ---------- Profile import ----------

export async function requestImport(fd: FormData) {
  await requireAuth();
  const source = String(fd.get('source'));
  const input = String(fd.get('input') ?? '').trim();
  if (!['github', 'portfolio', 'linkedin_paste'].includes(source) || !input) throw new Error('Nothing to import');
  if (source === 'portfolio') cleanUrl(input);
  if (source === 'linkedin_paste' && input.length > 60_000) throw new Error('Paste is too long (60,000 characters max)');
  await db().query(`insert into profile_imports (source, input) values ($1, $2)`, [source, input]);
  revalidatePath('/profile');
}

/** LinkedIn's official data export (ZIP or individual CSVs). Parsed right here; nothing is sent anywhere. */
export async function uploadLinkedInExport(fd: FormData) {
  await requireAuth();
  const { parseLinkedInExport, unzip } = await import('@autopilot/core/profile-import');
  const files = new Map<string, Buffer>();
  for (const f of fd.getAll('files')) {
    if (!(f instanceof File) || !f.size) continue;
    const buf = Buffer.from(await f.arrayBuffer());
    if (/\.zip$/i.test(f.name)) for (const [k, v] of unzip(buf, (n) => /\.csv$/i.test(n))) files.set(k, v);
    else if (/\.csv$/i.test(f.name)) files.set(f.name, buf);
  }
  if (!files.size) throw new Error('Choose the LinkedIn export ZIP (or its CSV files)');
  const fragment = parseLinkedInExport(files);
  await db().query(`insert into profile_imports (source, input, status, fragment, notes, finished_at) values ('linkedin_export', $1, 'ready', $2, $3, now())`,
    [[...files.keys()].map((k) => k.split('/').pop()).join(', ').slice(0, 500), fragment,
     [`Read ${files.size} CSV file(s). Positions, Education, Projects, Skills and Profile are used.`]]);
  revalidatePath('/profile');
}

export async function mergeImport(id: string) {
  await requireAuth();
  const { mergeFragment } = await import('@autopilot/core/profile-import');
  await tx('user', async (c) => {
    const { rows: [imp] } = await c.query(`select * from profile_imports where id = $1 and status = 'ready' for update`, [id]);
    if (!imp) throw new Error('Import not found or already handled');
    const { rows: [p] } = await c.query(`select data from profile order by updated_at desc limit 1`);
    if (!p) throw new Error('Save your profile once before merging imports');
    const { profile } = mergeFragment(p.data, imp.fragment ?? {});
    await c.query(`insert into profile (data) values ($1)`, [profile]);
    await c.query(`update profile_imports set status = 'merged' where id = $1`, [id]);
  });
  revalidatePath('/profile');
}

export async function dismissImport(id: string) {
  await requireAuth();
  await db().query(`update profile_imports set status = 'dismissed' where id = $1`, [id]);
  revalidatePath('/profile');
}

// ---------- Inbox import (the web version of `cli inbox events.json`) ----------

export type InboxImportRow = { outcome: string; kind: string; company: string; role: string; change: string; note: string };
export type InboxImportState = { error?: string; dryRun?: boolean; rows?: InboxImportRow[]; raw?: string } | null;

/**
 * Paste the JSON array of inbox events (see docs/agents.md) on the Tracker page. "Preview" runs it as a
 * dry run; "Import" records it. Same rules as the CLI: each email counts once, statuses only move forward,
 * and applied events keep the email's date as the applied date.
 */
export async function importInbox(_: InboxImportState, fd: FormData): Promise<InboxImportState> {
  await requireAuth();
  const raw = String(fd.get('events') ?? '').trim();
  const dryRun = fd.get('mode') !== 'import';
  if (!raw) return { error: 'Paste a JSON array of events.' };
  if (raw.length > 500_000) return { error: 'That paste is too long (500,000 characters max).' };
  let events: unknown;
  try { events = JSON.parse(raw); } catch (e) { return { error: `Not valid JSON: ${(e as Error).message}`, raw }; }
  if (!Array.isArray(events)) return { error: 'The paste must be a JSON array: [ { "kind": "applied", ... } ]', raw };
  if (events.length > 500) return { error: 'At most 500 events at a time.', raw };
  const { recordInboxEvents } = await import('@autopilot/core/inbox');
  const results = await tx('inbox', (c) => recordInboxEvents(c, events as never[], { dryRun }));
  if (!dryRun && results.some((r) => r.outcome === 'added' || r.outcome === 'updated')) {
    await db().query(`update settings set sheets_synced_at = null`).catch(() => {}); // the worker re-syncs the sheet
    revalidatePath('/applications');
  }
  return {
    dryRun,
    raw: dryRun ? raw : '', // keep the paste after Preview so Import can follow; clear it after Import
    rows: results.map((r) => ({
      outcome: r.outcome,
      kind: String(r.event?.kind ?? ''),
      company: String(r.company ?? r.event?.company ?? ''),
      role: String(r.role ?? r.event?.role ?? ''),
      change: r.to_status ? `${r.from_status ?? 'new'} → ${r.to_status}` : '',
      note: r.note ?? '',
    })),
  };
}
