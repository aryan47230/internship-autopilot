/** DB → Google Sheet, through the Apps Script web app from Settings. See packages/core/src/sheets.ts. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db, SHEET_COLUMNS, sheetCell } from '@autopilot/core';
import { storageRoot } from '../storage.ts';

const NEXT_ACTION: Record<string, string> = {
  new: 'Triage', shortlisted: 'Packet being drafted', packet_drafted: 'Dry run pending', ready_for_review: 'Review packet, apply yourself',
  dry_run_ok: 'Review & approve', needs_input: 'Answer questions', approved: 'Queued to submit', submitting: 'Submitting',
  submit_failed: 'Check failure / apply manually', submitted: 'Wait / follow up', heard_back: 'Reply', oa: 'Do the OA',
  interviewing: 'Prepare for interview', offer: 'Decide', rejected: '—', ghosted: 'Follow up or move on', withdrawn: '—', skipped: '—',
};

function appBaseUrl() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, '');
  try { return readFileSync(join(storageRoot(), 'url.txt'), 'utf8').trim().replace(/\/+$/, '') || 'http://localhost:3000'; }
  catch { return 'http://localhost:3000'; }
}

export async function sheetRows() {
  const { rows } = await db().query(`
    select a.id, j.company, j.role, j.location, j.season, j.apply_url, j.source, j.date_posted, a.status,
           (select max(version) from packets p where p.application_id = a.id) as packet_v,
           a.approved_at, a.submitted_at, a.first_response_at, a.follow_up_at, a.notes, a.packet_only,
           (select count(*)::int from contacts c where c.application_id = a.id) as contacts_found,
           (select count(*)::int from contacts c where c.application_id = a.id and c.sent_at is not null) as outreach_sent,
           (select string_agg(coalesce(i.kind, 'interview') || coalesce(' ' || to_char(i.scheduled_at, 'YYYY-MM-DD'), ''), '; ' order by i.scheduled_at)
              from interviews i where i.application_id = a.id) as interviews
      from applications a join jobs j on j.id = a.job_id
     where a.status not in ('new', 'skipped')
     order by coalesce(a.submitted_at, a.approved_at, a.updated_at) desc`);
  const base = appBaseUrl();
  return rows.map((r) => [
    r.id, r.company, r.role, r.location, r.season, r.apply_url, r.packet_only ? 'manual (JD pasted)' : r.source, r.date_posted, r.status,
    r.packet_v ? `v${r.packet_v}` : '', `${base}/review/${r.id}`, r.approved_at, r.submitted_at,
    r.submitted_at ? Math.floor((Date.now() - new Date(r.submitted_at).getTime()) / 86_400_000) : '',
    r.first_response_at, r.contacts_found, r.outreach_sent, NEXT_ACTION[r.status] ?? '', r.follow_up_at, r.interviews, r.notes,
  ].map(sheetCell));
}

/** Pushes all applications; queues any URLs typed into the sheet's Manual Add tab. */
export async function syncSheet(fetchImpl: typeof fetch = fetch) {
  const { rows: [s] } = await db().query(`select sheets_webhook_url, sheets_secret from settings`);
  if (!s?.sheets_webhook_url) return { skipped: 'not set up' };
  const started = new Date();
  try {
    const rows = await sheetRows();
    const res = await fetchImpl(s.sheets_webhook_url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'follow',
      body: JSON.stringify({ secret: s.sheets_secret, header: SHEET_COLUMNS, rows }),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let out: { ok?: boolean; url?: string; manual?: string[]; error?: string };
    try { out = JSON.parse(text); } catch { throw new Error(`Google answered HTTP ${res.status}, not JSON. Is the web app deployed with access "Anyone"?`); }
    if (!out.ok) throw new Error(out.error ?? 'sync failed');
    for (const u of out.manual ?? []) {
      try { new URL(u); await db().query(`insert into manual_queue (url) values ($1) on conflict do nothing`, [u]); } catch { /* not a URL */ }
    }
    await db().query(`update settings set sheets_synced_at = $1, sheets_error = null, sheets_url = coalesce($2, sheets_url)`, [started, out.url ?? null]);
    return { rows: rows.length, manual: out.manual?.length ?? 0, url: out.url };
  } catch (e: any) {
    // Count a failure as a sync attempt so we retry in ~15 min, not every minute.
    await db().query(`update settings set sheets_synced_at = $1, sheets_error = $2`, [started, String(e?.message ?? e).slice(0, 500)]);
    return { error: String(e?.message ?? e) };
  }
}

/** True when the sheet is set up and stale: something changed since the last sync, or 15 minutes passed. */
export async function sheetDue(): Promise<boolean> {
  const { rows: [r] } = await db().query(`
    select s.sheets_webhook_url is not null and (
             s.sheets_synced_at is null
          or s.sheets_synced_at < now() - interval '15 minutes'
          or (s.sheets_error is null and (
                exists (select 1 from status_events e where e.at > s.sheets_synced_at)
             or exists (select 1 from packets p where p.created_at > s.sheets_synced_at)
             or exists (select 1 from applications a where a.updated_at > s.sheets_synced_at)))) as due
      from settings s`);
  return !!r?.due;
}
