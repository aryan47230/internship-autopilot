import { requireAuth } from '@/lib/auth';
import { addContact, deleteContact, redraftContact, requestContactSearch, updateContact } from '@/lib/actions';
import { db } from '@/lib/db';
import { ago } from '@/lib/format';
import { CompanyAvatar, PageHeader } from '../ui';
import { CopyButton } from '../review/[id]/copy';

const TYPE_LABEL: Record<string, string> = { recruiter: 'Recruiter', hiring_manager: 'Hiring manager', engineer: 'Engineer', other: 'Other' };
const TYPE_CLS: Record<string, string> = { recruiter: 'bg-sky-50 text-sky-800', hiring_manager: 'bg-violet-50 text-violet-800', engineer: 'bg-emerald-50 text-emerald-800', other: 'bg-zinc-100 text-zinc-600' };
const STATUSES = ['drafted', 'connection_sent', 'accepted', 'messaged', 'emailed', 'replied', 'no_reply', 'not_relevant'];
const SOURCE_LABEL: Record<string, string> = { job_description: 'job posting', hunter: 'Hunter.io', search: 'web search', manual: 'added by you' };

const li = (q: string) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`;
const mailto = (to: string, subject: string, body: string) =>
  `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

export default async function Contacts({ searchParams }: { searchParams: Promise<{ company?: string; type?: string; status?: string }> }) {
  await requireAuth();
  const sp = await searchParams;
  const company = sp.company?.trim() || null;
  const type = sp.type && TYPE_LABEL[sp.type] ? sp.type : null;
  const status = sp.status && STATUSES.includes(sp.status) ? sp.status : null;
  const { rows } = await db().query(
    `select c.*, j.role as job_role from contacts c left join jobs j on j.id = c.job_id
      where ($1::text is null or lower(c.company) = lower($1)) and ($2::text is null or c.type = $2) and ($3::text is null or c.status = $3)
      order by lower(c.company), c.relevance desc, c.created_at limit 500`, [company, type, status]);
  const { rows: companies } = await db().query(`select company, count(*)::int n from contacts where company is not null group by company order by lower(company)`);
  const { rows: searches } = await db().query(`select * from contact_searches order by created_at desc limit 8`);
  const { rows: shortlisted } = await db().query(
    `select distinct on (lower(j.company)) j.id, j.company, j.role from applications a join jobs j on j.id = a.job_id
      where a.status not in ('skipped','withdrawn','rejected') order by lower(j.company), a.updated_at desc limit 200`);
  const { rows: [prof] } = await db().query(`select data->'education'->0->>'school' as school from profile order by updated_at desc limit 1`);
  const keys = { hunter: !!process.env.HUNTER_API_KEY, brave: !!process.env.BRAVE_SEARCH_API_KEY, ai: !!process.env.ANTHROPIC_API_KEY };
  const pending = searches.some((s) => s.status === 'pending') || rows.some((r) => r.drafts_requested);

  const pill = (on: boolean) => `rounded-full px-3 py-1 ${on ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900' : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300'}`;
  return (
    <div className="space-y-6">
      <PageHeader title="Contacts" subtitle="Recruiters and hiring managers, with a LinkedIn note and an email drafted for each. The app never sends anything: you copy and send.">
        <a className="btn" href="/api/contacts">Download CSV</a>
      </PageHeader>

      <section className="panel space-y-3 p-5">
        <h2 className="section-title">Find people at a company</h2>
        <form action={requestContactSearch} className="grid gap-2 text-sm sm:grid-cols-[1fr_1fr_1fr_1fr_auto]">
          <input name="company" required placeholder="Company (e.g. Anduril)" defaultValue={company ?? ''} className="input" list="companies" />
          <input name="role" placeholder="Role (optional)" className="input" />
          <input name="domain" placeholder="Domain (optional)" className="input" />
          <select name="job_id" className="input" defaultValue="">
            <option value="">Link to a job (optional)</option>
            {shortlisted.map((j) => <option key={j.id} value={j.id}>{j.company}: {j.role}</option>)}
          </select>
          <button className="btn-primary">Find people</button>
          <datalist id="companies">{shortlisted.map((j) => <option key={j.id} value={j.company} />)}</datalist>
        </form>
        <p className="text-xs text-zinc-500">
          Sources: the job posting{keys.hunter && ', Hunter.io'}{keys.brave && ', web search'}, and people you add.
          {!keys.hunter && !keys.brave && <> Add <code>HUNTER_API_KEY</code> or <code>BRAVE_SEARCH_API_KEY</code> to <code>.env</code> to find people automatically.</>}
          {!keys.ai && <> Drafts use templates; set <code>ANTHROPIC_API_KEY</code> for personal drafts.</>}
        </p>
        {searches.length > 0 && <details className="text-xs text-zinc-500"><summary className="cursor-pointer">Recent searches</summary><ul className="mt-1 space-y-0.5">{searches.map((s) => (
          <li key={s.id}>{s.company}{s.role && ` (${s.role})`}: {s.status === 'pending' ? 'searching…' : s.status === 'failed' ? <span className="text-red-600">failed: {s.error}</span> : `${s.found} new`} · {ago(s.created_at)}
            {(s.notes ?? []).length > 0 && <> · {s.notes.join(' · ')}</>}</li>))}</ul></details>}
        {pending && <p className="text-xs text-amber-700">Working on it. Refresh in a minute.</p>}
        {company && <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-zinc-500">Search LinkedIn yourself:</span>
          <a className="btn" target="_blank" rel="noreferrer noopener" href={li(`${company} university recruiter`)}>University recruiters ↗</a>
          <a className="btn" target="_blank" rel="noreferrer noopener" href={li(`${company} engineering manager`)}>Engineering managers ↗</a>
          {prof?.school && <a className="btn" target="_blank" rel="noreferrer noopener" href={li(`${company} ${prof.school}`)}>Alumni ↗</a>}
        </div>}
      </section>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <a href="/contacts" className={pill(!company && !type)}>All</a>
          {companies.map((c) => <a key={c.company} href={`/contacts?company=${encodeURIComponent(c.company)}`} className={pill(company?.toLowerCase() === c.company.toLowerCase())}>{c.company} · {c.n}</a>)}
          <span className="mx-1 h-4 w-px bg-zinc-200 dark:bg-zinc-700" />
          {Object.entries(TYPE_LABEL).map(([k, v]) => <a key={k} href={`/contacts?${new URLSearchParams({ ...(company ? { company } : {}), type: k })}`} className={pill(type === k)}>{v}</a>)}
          <details className="relative ml-auto">
            <summary className="btn cursor-pointer list-none">+ Add a person</summary>
            <form action={addContact} className="panel absolute right-0 z-20 mt-2 grid w-80 gap-2 p-3 shadow-lg">
              <input name="name" required placeholder="Name" className="input" />
              <input name="title" placeholder="Title" className="input" />
              <input name="company" required placeholder="Company" defaultValue={company ?? ''} className="input" />
              <select name="type" className="input">{Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              <input name="linkedin_url" placeholder="LinkedIn URL" className="input" />
              <input name="email" placeholder="Email" className="input" />
              <button className="btn-primary">Add and draft messages</button>
            </form>
          </details>
        </div>

        {rows.length === 0 && <div className="panel p-8 text-center subtle">No contacts yet. Search a company above, or press <b>Find recruiters</b> on any application.</div>}
        {rows.length > 0 && <div className="panel divide">
        {rows.map((c) => (
          <details key={c.id} className="group" open={!!company && rows.length <= 5}>
            <summary className="row cursor-pointer list-none text-sm">
              <CompanyAvatar name={c.name} size="h-8 w-8 text-xs" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{c.name}</span><span className={`badge ${TYPE_CLS[c.type] ?? 'bg-zinc-100'}`}>{TYPE_LABEL[c.type] ?? c.type}</span></div>
                <div className="truncate text-xs text-zinc-500">{c.title}{c.title && ' · '}{c.company}{c.job_role && ` · for ${c.job_role}`}</div>
              </div>
              <span className="pill hidden sm:inline-flex">{(c.status ?? 'drafted').replace(/_/g, ' ')}</span>
              <span className="text-zinc-300 transition group-open:rotate-90">›</span>
            </summary>
            <form action={updateContact.bind(null, c.id)} className="space-y-3 border-t border-zinc-100 bg-zinc-50/60 px-4 py-4 text-sm dark:border-zinc-800 dark:bg-zinc-900/40">
              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                <span title="How useful this person is likely to be for your search">match {c.relevance}</span>
                <span>· from {SOURCE_LABEL[c.source] ?? c.source ?? '?'}{c.source_url && <> · <a className="underline" href={c.source_url} target="_blank" rel="noreferrer noopener">source</a></>}</span>
                <span className="ml-auto flex items-center gap-2">
                  {c.linkedin_url && <a className="btn" href={c.linkedin_url} target="_blank" rel="noreferrer noopener">LinkedIn ↗</a>}
                  <select name="status" defaultValue={c.status ?? 'drafted'} className="input w-auto">{STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</select>
                </span>
              </div>
              {c.drafts_requested ? <p className="text-amber-700">Writing drafts… refresh in a minute.</p> : (
              <div className="grid gap-3 lg:grid-cols-2">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs text-zinc-500"><span>LinkedIn connection note ({(c.connection_note ?? '').length}/200)</span>{c.connection_note && <CopyButton text={c.connection_note} />}</div>
                  <textarea name="linkedin_note" defaultValue={c.connection_note ?? ''} rows={4} maxLength={300} className={`input ${(c.connection_note ?? '').length > 200 ? 'border-red-500' : ''}`} />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs text-zinc-500">
                    <span>Email {c.email ? <>to {c.email}{c.email_confidence != null && ` (${c.email_confidence}% confidence)`}</> : '(no address yet)'}</span>
                    <span className="flex gap-2">{c.email_body && <CopyButton text={`${c.email_subject}\n\n${c.email_body}`} />}
                      {c.email && c.email_body && <a className="btn" href={mailto(c.email, c.email_subject ?? '', c.email_body)}>Open in email app</a>}</span>
                  </div>
                  <input name="email_subject" defaultValue={c.email_subject ?? ''} className="input" placeholder="Subject" />
                  <textarea name="email_body" defaultValue={c.email_body ?? ''} rows={8} className="input" />
                </div>
              </div>)}
              {(c.draft_warnings ?? []).length > 0 && <p className="text-xs text-amber-700">{c.draft_warnings.join(' · ')}</p>}
              <div className="grid gap-2 sm:grid-cols-3">
                <input name="email" defaultValue={c.email ?? ''} placeholder="Email address" className="input" />
                <input name="notes" defaultValue={c.notes ?? ''} placeholder="Notes (e.g. met at career fair)" className="input sm:col-span-2" />
              </div>
              <div className="flex flex-wrap gap-2">
                <button className="btn-primary">Save</button>
                <button className="btn" formAction={redraftContact.bind(null, c.id)}>Rewrite drafts</button>
                <button className="btn-danger ml-auto" formAction={deleteContact.bind(null, c.id)}>Remove</button>
                {c.sent_at && <span className="self-center text-xs text-zinc-500">Marked sent {ago(c.sent_at)}</span>}
              </div>
            </form>
          </details>))}
        </div>}
      </div>
    </div>
  );
}
