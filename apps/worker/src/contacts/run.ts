/** Worker steps: run queued contact searches, then write drafts for contacts that need them. */
import { db, type Profile } from '@autopilot/core';
import { draftModelFromEnv, makeDrafts, type DraftModel } from './drafts.ts';
import { braveSearch, fromJobDescription, hunterSearch, mergeContacts, type FoundContact } from './find.ts';

export interface SearchInput { company: string; domain?: string | null; role?: string | null; jd?: string | null }

/** Runs every configured source. A failing source is noted and skipped. */
export async function findContacts(s: SearchInput, fetchFn = fetch): Promise<{ contacts: FoundContact[]; notes: string[] }> {
  const role = s.role ?? '';
  const notes: string[] = [];
  const all: FoundContact[] = [];
  if (s.jd) all.push(...fromJobDescription(s.jd, s.company, role));
  const hunter = process.env.HUNTER_API_KEY, brave = process.env.BRAVE_SEARCH_API_KEY;
  if (hunter) await hunterSearch(s.company, s.domain ?? null, role, hunter, fetchFn).then((x) => { all.push(...x); notes.push(`Hunter: ${x.length}`); }, (e) => notes.push(`Hunter failed: ${e.message}`));
  if (brave) await braveSearch(s.company, role, brave, fetchFn).then((x) => { all.push(...x); notes.push(`Search: ${x.length}`); }, (e) => notes.push(`Search failed: ${e.message}`));
  if (!hunter && !brave) notes.push('No HUNTER_API_KEY or BRAVE_SEARCH_API_KEY set: only the job posting was checked. Use the search links or add people by hand.');
  return { contacts: mergeContacts(all), notes };
}

export async function saveContacts(list: FoundContact[], jobId: string | null): Promise<number> {
  let n = 0;
  for (const c of list) {
    const r = await db().query(
      `insert into contacts (company, name, title, type, email, email_confidence, linkedin_url, source, source_url, relevance, job_id, drafts_requested)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true)
       on conflict (lower(company), lower(name)) do update set
         title = coalesce(contacts.title, excluded.title), email = coalesce(contacts.email, excluded.email),
         email_confidence = coalesce(contacts.email_confidence, excluded.email_confidence),
         linkedin_url = coalesce(contacts.linkedin_url, excluded.linkedin_url),
         relevance = greatest(contacts.relevance, excluded.relevance), job_id = coalesce(contacts.job_id, excluded.job_id), updated_at = now()
       returning (xmax = 0) as inserted`,
      [c.company, c.name, c.title, c.type, c.email ?? null, c.email_confidence ?? null, c.linkedin_url ?? null, c.source, c.source_url ?? null, c.relevance, jobId]);
    if (r.rows[0]?.inserted) n++;
  }
  return n;
}

export async function runPendingSearches(fetchFn = fetch): Promise<number> {
  const { rows } = await db().query(
    `select s.*, coalesce(j.jd_text, (select jd_text from jobs where lower(company) = lower(s.company) and jd_text is not null order by date_found desc limit 1)) as jd,
            coalesce(s.role, j.role) as role
       from contact_searches s left join jobs j on j.id = s.job_id where s.status = 'pending' order by s.created_at limit 2`);
  for (const s of rows) {
    try {
      const { contacts, notes } = await findContacts(s, fetchFn);
      const added = await saveContacts(contacts, s.job_id);
      await db().query(`update contact_searches set status = 'done', found = $2, notes = $3, finished_at = now() where id = $1`, [s.id, added, notes]);
    } catch (e: any) {
      await db().query(`update contact_searches set status = 'failed', error = $2, finished_at = now() where id = $1`, [s.id, String(e?.message ?? e)]);
    }
  }
  return rows.length;
}

export async function runPendingDrafts(model: DraftModel | null = draftModelFromEnv(), limit = 10): Promise<number> {
  const { rows: [prof] } = await db().query(`select data from profile order by updated_at desc limit 1`);
  if (!prof) return 0;
  const { rows } = await db().query(
    `select c.*, j.role as job_role, j.jd_text, j.apply_url,
            (select count(*) from applications a where a.job_id = j.id and a.submitted_at is not null) > 0 as applied
       from contacts c left join jobs j on j.id = c.job_id where c.drafts_requested order by c.relevance desc limit $1`, [limit]);
  for (const c of rows) {
    const job = c.job_role ? { role: c.job_role, jd_text: c.jd_text, apply_url: c.applied ? c.apply_url : null } : undefined;
    const d = await makeDrafts({ name: c.name, title: c.title ?? '', company: c.company, type: c.type ?? 'other' }, prof.data as Profile, job, model);
    await db().query(
      `update contacts set connection_note = $2, email_subject = $3, email_body = $4, draft_warnings = $5, drafts_requested = false, updated_at = now() where id = $1`,
      [c.id, d.linkedin_note, d.email_subject, d.email_body, d.warnings]);
  }
  return rows.length;
}
