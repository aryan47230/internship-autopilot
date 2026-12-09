import { isAuthed } from '@/lib/auth';
import { db } from '@/lib/db';

const cell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  // Quote everything; neutralize spreadsheet formulas.
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

/** Your contacts list as CSV (for Sheets / Excel). */
export async function GET() {
  if (!(await isAuthed())) return new Response('Unauthorized', { status: 401 });
  const { rows } = await db().query(
    `select company, name, title, type, relevance, email, linkedin_url, status, source, connection_note as linkedin_note, email_subject, email_body, notes, created_at
       from contacts order by lower(company), relevance desc`);
  const cols = ['company', 'name', 'title', 'type', 'relevance', 'email', 'linkedin_url', 'status', 'source', 'linkedin_note', 'email_subject', 'email_body', 'notes', 'created_at'];
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n');
  return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="contacts.csv"' } });
}
