/**
 * Inbox events → application statuses (spec Phase 2 "inbox watcher").
 *
 * An event is one email that says something about an application: "we received your application",
 * an online assessment, an interview invite, a rejection or an offer. Events come from anywhere
 * (an Outlook / Gmail export, a Claude session reading your mailbox, a pasted email) as JSON, and
 * this module records them. The app never reads or writes your mailbox itself.
 *
 * Rules:
 * - A status only moves forward (applied → oa → interviewing → offer). A rejection closes anything
 *   that isn't an offer or withdrawn. An email never moves an application that is mid-submit.
 * - Each email (by message_id) is recorded once, so re-running the same export is a no-op.
 * - Every change is logged in status_events with source 'inbox' and the email as evidence.
 */
import type pg from 'pg';
import { dedupeKey } from './quality.ts';
import { upsertJob } from './jobs.ts';

export type InboxKind = 'applied' | 'oa' | 'interview' | 'rejected' | 'offer';
export const INBOX_KINDS: InboxKind[] = ['applied', 'oa', 'interview', 'rejected', 'offer'];

export interface InboxEvent {
  kind: InboxKind;
  company: string;
  role?: string | null;
  location?: string | null;
  url?: string | null;
  /** When the email arrived (ISO date or datetime). */
  date: string;
  /** Mailbox id of the email, so it's only recorded once. Falls back to kind+company+role+date. */
  message_id?: string | null;
  subject?: string | null;
  from?: string | null;
}

export interface InboxResult {
  event: InboxEvent;
  outcome: 'added' | 'updated' | 'unchanged' | 'duplicate' | 'needs_role' | 'invalid';
  application_id?: string;
  company?: string;
  role?: string;
  from_status?: string | null;
  to_status?: string;
  note?: string;
}

const TARGET: Record<InboxKind, string> = { applied: 'submitted', oa: 'oa', interview: 'interviewing', rejected: 'rejected', offer: 'offer' };

/** How far along each status is. An email can only move an application to a higher rank. */
const RANK: Record<string, number> = {
  new: 0, skipped: 0, shortlisted: 1, packet_drafted: 1, ready_for_review: 1, dry_run_ok: 1, needs_input: 1,
  approved: 1, submit_failed: 1, submitted: 2, ghosted: 2, heard_back: 3, oa: 4, interviewing: 5, offer: 7,
};
/** Never touched by an email. */
const FROZEN = new Set(['submitting', 'withdrawn']);

export function nextStatus(current: string | null, kind: InboxKind): string | null {
  const target = TARGET[kind];
  if (current == null) return target;
  if (FROZEN.has(current) || current === target) return null;
  if (kind === 'rejected') return current === 'offer' || current === 'rejected' ? null : target;
  if (current === 'rejected') return kind === 'offer' || kind === 'interview' || kind === 'oa' ? target : null; // a later invite beats an earlier auto-reject
  return (RANK[target] ?? 0) > (RANK[current] ?? 0) ? target : null;
}

/** 'company|role|' part of jobs.dedupe_key, so any location matches. */
const companyRolePrefix = (company: string, role: string) => dedupeKey(company, role, '');
const companyPart = (company: string) => dedupeKey(company, '', '').split('|')[0];

export function validEvent(e: InboxEvent): string | null {
  if (!e || typeof e !== 'object') return 'not an object';
  if (!INBOX_KINDS.includes(e.kind)) return `kind must be one of ${INBOX_KINDS.join(', ')}`;
  if (!e.company?.trim() || e.company.length > 200) return 'company is required';
  if (e.role && e.role.length > 200) return 'role is too long';
  if (!e.date || Number.isNaN(new Date(e.date).getTime())) return 'date must be an ISO date';
  if (e.url) { try { const u = new URL(e.url); if (!['http:', 'https:'].includes(u.protocol)) return 'url must be http(s)'; } catch { return 'url is not a URL'; } }
  return null;
}

const messageKey = (e: InboxEvent) => e.message_id?.trim()
  || `${e.kind}|${dedupeKey(e.company, e.role ?? '', '')}|${new Date(e.date).toISOString().slice(0, 10)}`;

/** Find the application this email is about: same company + role, or the only application at that company. */
async function findTarget(c: pg.PoolClient, e: InboxEvent): Promise<{ jobId: string; appId?: string; status?: string; company: string; role: string } | 'ambiguous' | null> {
  const comp = companyPart(e.company);
  if (e.role?.trim()) {
    const prefix = companyRolePrefix(e.company, e.role);
    const { rows } = await c.query(
      `select j.id as job_id, j.company, j.role, a.id as app_id, a.status::text as status
         from jobs j left join applications a on a.job_id = j.id
        where left(j.dedupe_key, length($1)) = $1
        order by (a.status is not null and a.status not in ('new','skipped')) desc, a.updated_at desc nulls last, j.date_found
        limit 1`, [prefix]);
    if (rows[0]) return { jobId: rows[0].job_id, appId: rows[0].app_id ?? undefined, status: rows[0].status ?? undefined, company: rows[0].company, role: rows[0].role };
    return null;
  }
  // No role in the email (common for rejections): only safe when exactly one live application exists at that company.
  const { rows } = await c.query(
    `select j.id as job_id, j.company, j.role, a.id as app_id, a.status::text as status
       from applications a join jobs j on j.id = a.job_id
      where split_part(j.dedupe_key, '|', 1) = $1 and a.status not in ('new','skipped','shortlisted')`, [comp]);
  if (rows.length === 1) return { jobId: rows[0].job_id, appId: rows[0].app_id, status: rows[0].status, company: rows[0].company, role: rows[0].role };
  return rows.length > 1 ? 'ambiguous' : null;
}

/**
 * Record emails about applications. Run inside tx('inbox', ...) so status_events say 'inbox'.
 * With dryRun, nothing is written and the results say what would happen.
 */
export async function recordInboxEvents(c: pg.PoolClient, events: InboxEvent[], { dryRun = false } = {}): Promise<InboxResult[]> {
  const out: InboxResult[] = [];
  const sorted = [...events].sort((a, b) => new Date(a?.date).getTime() - new Date(b?.date).getTime());
  for (const e of sorted) {
    const bad = validEvent(e);
    if (bad) { out.push({ event: e, outcome: 'invalid', note: bad }); continue; }
    const key = messageKey(e);
    const seen = await c.query(`select 1 from inbox_messages where message_key = $1`, [key]);
    if (seen.rowCount) { out.push({ event: e, outcome: 'duplicate' }); continue; }

    const when = new Date(e.date);
    let target = await findTarget(c, e);
    if (target === 'ambiguous' || (!target && !e.role?.trim())) {
      out.push({ event: e, outcome: 'needs_role', note: target === 'ambiguous'
        ? `several applications at ${e.company}; add the role to this event`
        : `no application at ${e.company} yet and the email names no role` });
      continue;
    }

    let jobId = target?.jobId;
    const company = target?.company ?? e.company.trim();
    const role = target?.role ?? e.role!.trim();
    if (!jobId) {
      if (dryRun) {
        out.push({ event: e, outcome: 'added', company, role, from_status: null, to_status: TARGET[e.kind] });
        continue;
      }
      jobId = (await upsertJob(c, { company, role, location: e.location ?? null, apply_url: e.url ?? null, source: 'email' }, when)).id;
      target = { jobId, company, role };
    }

    const from = target?.status ?? null;
    const to = nextStatus(from, e.kind);
    const evidence = [e.message_id && `email ${e.message_id}`, e.subject && `"${e.subject}"`, e.from && `from ${e.from}`].filter(Boolean).join(' ') || 'email';
    let appId = target?.appId;
    if (!dryRun) {
      if (!appId) {
        appId = (await c.query(
          `insert into applications (job_id, status, submitted_at, first_response_at, confirmation_proof, notes)
           values ($1, $2::app_status, $3, $4, $5, $6) returning id`,
          [jobId, to, when, e.kind === 'applied' ? null : when, e.kind === 'applied' ? evidence : null, `Added from inbox: ${evidence}`])).rows[0].id;
      } else if (to) {
        await c.query(
          `update applications set status = $2::app_status,
                  submitted_at = coalesce(submitted_at, $3),
                  first_response_at = case when $4 then coalesce(first_response_at, $3) else first_response_at end,
                  confirmation_proof = case when $5 then coalesce(confirmation_proof, $6) else confirmation_proof end
            where id = $1`, [appId, to, when, e.kind !== 'applied', e.kind === 'applied', evidence]);
      } else if (e.kind === 'applied' && !FROZEN.has(from ?? '')) {
        await c.query(`update applications set submitted_at = coalesce(submitted_at, $2), confirmation_proof = coalesce(confirmation_proof, $3) where id = $1`, [appId, when, evidence]);
      }
      if (to) {
        await c.query(
          `update status_events set evidence = $2 where id = (select max(id) from status_events where application_id = $1)`, [appId, evidence]);
      }
      await c.query(`insert into inbox_messages (message_key, application_id, kind, subject, received_at) values ($1,$2,$3,$4,$5)`,
        [key, appId, e.kind, e.subject ?? null, when]);
    }
    out.push({
      event: e, outcome: !target?.appId ? 'added' : to ? 'updated' : 'unchanged',
      application_id: appId, company, role, from_status: from, to_status: to ?? from ?? undefined,
    });
  }
  return out;
}
