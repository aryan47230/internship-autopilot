import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireAuth } from '@/lib/auth';
import { approve, requestContactSearch, saveEdits, setStatus } from '@/lib/actions';
import { tailorResume } from '@/lib/resume-actions';
import { db } from '@/lib/db';
import { STATUS_CLS, statusLabel, TIER_BADGE } from '@/lib/format';
import { CompanyAvatar } from '../../ui';
import { CopyButton } from './copy';
import { OpenInOverleaf } from '../../resume/overleaf';
import { ApproveButton, OverleafButton } from '../../resume/approve-button';

const fileUrl = (p: string) => `/api/file?path=${encodeURIComponent(p)}`;

export default async function Review({ params }: { params: Promise<{ id: string }> }) {
  await requireAuth();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { rows: [a] } = await db().query(
    `select a.*, j.company, j.role, j.location, j.apply_url, j.ats, j.fit_score, j.source_tier, j.pay, j.jd_text
       from applications a join jobs j on j.id = a.job_id where a.id = $1`, [id]);
  if (!a) notFound();
  const { rows: [p] } = await db().query(`select * from packets where application_id = $1 order by version desc limit 1`, [id]);
  const { rows: [run] } = await db().query(`select * from fill_runs where application_id = $1 order by started_at desc limit 1`, [id]);
  const { rows: events } = await db().query(`select * from status_events where application_id = $1 order by at`, [id]);
  const { rows: [s] } = await db().query(`select submissions_paused from settings`);
  const dryOk = !a.packet_only && a.status === 'dry_run_ok' && run?.mode === 'dry_run' && run?.result === 'ok' && run?.packet_version === p?.version;
  const answers = Object.entries((p?.answers ?? {}) as Record<string, string>);
  const needs: string[] = p?.needs_input ?? [];

  return (
    <div className="space-y-4">
      <Link href={a.packet_only ? '/resume' : '/applications'} className="btn-ghost -ml-2.5">← {a.packet_only ? 'Resumes' : 'Tracker'}</Link>
      <div className="flex flex-wrap items-start gap-4 pb-2">
        <CompanyAvatar name={a.company} size="h-12 w-12 text-base" />
        <div className="min-w-0 flex-1">
          <h1 className="page-title">{a.role}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-zinc-600 dark:text-zinc-400">
            <span className="font-medium text-zinc-800 dark:text-zinc-200">{a.company}</span>
            {a.location && <span>{a.location}</span>}{a.pay && <span>{a.pay}</span>}<span>fit {a.fit_score ?? '—'}</span><span>{a.ats}</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <span className={`badge ${STATUS_CLS[a.status] ?? 'bg-zinc-100'}`}>{statusLabel(a.status)}</span>
            <span className={`badge ${TIER_BADGE[a.source_tier].cls}`}>{TIER_BADGE[a.source_tier].label}</span>
          </div>
          {a.notes && <pre className="mt-2 whitespace-pre-wrap rounded bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-900/20 dark:text-amber-200">{a.notes}</pre>}
        </div>
        <div className="flex flex-col items-end gap-2">
          {/* The approved resume goes to Overleaf as a new project, from the approve click itself. */}
          {p && <OpenInOverleaf id="overleaf-on-approve" hidden zipPath={p.resume_zip_path} texPath={p.resume_tex_path} name={`${a.company} - ${a.role} resume`} />}
          {dryOk && (
            <form action={approve.bind(null, id)} className="flex flex-col items-end">
              <ApproveButton overleafFormId={p?.resume_tex_path || p?.resume_zip_path ? 'overleaf-on-approve' : null} className="btn-primary px-5 py-2 text-base">Approve &amp; apply</ApproveButton>
              <p className="mt-1 max-w-56 text-right text-xs text-zinc-500">
                {s.submissions_paused ? 'Submissions are paused: this will queue until you resume.' : 'Submits within about a minute, exactly as shown below.'}
              </p>
            </form>)}
          {a.status === 'approved' && <span className="text-sm text-sky-700">Approved {new Date(a.approved_at).toLocaleString()}: queued to submit.</span>}
          {a.status === 'submitted' && a.confirmation_proof && <a className="underline text-sm" href={fileUrl(a.confirmation_proof)} target="_blank">Submitted ✓ View proof</a>}
          <div className="flex gap-2">
            {a.apply_url && <a className="btn" href={a.apply_url} target="_blank" rel="noreferrer noopener">Open posting ↗</a>}
            {!['submitted', 'submitting'].includes(a.status) && <form action={setStatus.bind(null, id, 'submitted')}>
              <ApproveButton overleafFormId={!dryOk && (p?.resume_tex_path || p?.resume_zip_path) ? 'overleaf-on-approve' : null} className="btn" title="Mark as applied by hand">I applied myself</ApproveButton></form>}
            {!['submitted', 'skipped'].includes(a.status) && <form action={setStatus.bind(null, id, 'skipped')}><button className="btn">Skip</button></form>}
          </div>
        </div>
      </div>

      {!p ? <div className="card text-sm text-zinc-500">{a.status === 'needs_input' ? 'Packet generation failed. See the details above.' : 'Your packet is queued. Refresh in a minute.'}</div> : (
      <form action={saveEdits.bind(null, id)} className="grid gap-4 lg:grid-cols-2">
        <section className="card space-y-2 lg:col-span-2">
          <h2 className="section-title">Why you fit</h2>
          <ul className="list-disc pl-5 text-sm">{String(p.fit_summary ?? '').split('\n').filter(Boolean).map((l) => <li key={l}>{l}</li>)}</ul>
          {p.contacts?.keyword_audit?.length > 0 && <details className="text-sm">
            <summary className="cursor-pointer">Keyword audit</summary>
            <ul className="mt-1 list-disc pl-5">
              {p.contacts.keyword_audit.map((x: { term: string; status: string }) => <li key={x.term}>{x.term}: {x.status}</li>)}
            </ul>
          </details>}
          {needs.length > 0 && (<div className="rounded bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-900/20 dark:text-amber-200"><b>Needs your input:</b><ul className="list-disc pl-5">{needs.map((n) => <li key={n}>{n}</li>)}</ul></div>)}
        </section>

        <section className="card space-y-2">
          <h2 className="section-title">{a.packet_only ? 'Tailored resume' : 'Resume that will be uploaded'}</h2>
          {p.resume_pdf_path && <a className="btn mr-2" href={fileUrl(p.resume_pdf_path)} download="resume.pdf">Download PDF</a>}
          {p.resume_tex_path && <a className="btn" href={fileUrl(p.resume_tex_path)} download="resume.tex">Overleaf source (.tex)</a>}
          {(p.resume_zip_path || p.resume_tex_path) && <OverleafButton formId="overleaf-on-approve" />}
          {p.resume_zip_path && !process.env.ANTHROPIC_API_KEY && <form action={tailorResume.bind(null, a.job_id)} className="inline">
            <button className="btn-ghost" title="Free: copy a prompt into Claude chat and paste its answer back. It picks and rewrites your experiences for this job.">Make it smarter with Claude chat (free) →</button></form>}
          {p.resume_pdf_path ? <iframe src={fileUrl(p.resume_pdf_path)} className="h-[28rem] w-full rounded border" /> : <p className="text-sm">No resume file.</p>}
          {p.resume_choice?.startsWith('LaTeX resume') && (<p className="text-xs text-zinc-500">{p.resume_choice}</p>)}
          {(p.tailored_bullets ?? []).length > 0 && (<details className="text-sm"><summary className="cursor-pointer">Changes vs. your base resume ({p.tailored_bullets.length})</summary>
            <ul className="mt-2 space-y-2">{p.tailored_bullets.map((b: any, i: number) => (<li key={i}><div className="text-red-700 line-through">{b.original}</div><div className="text-emerald-700">{b.tailored}</div></li>))}</ul></details>)}
        </section>

        <section className="card space-y-2">
          <h2 className="section-title">Links being entered</h2>
          <ul className="text-sm">{Object.entries(p.field_values ?? {}).filter(([k]) => /linkedin|github|website/i.test(k)).map(([k, v]) => (
            <li key={k}>{k}: <a className="underline" href={String(v)} target="_blank" rel="noreferrer noopener">{String(v)}</a></li>))}</ul>
          <h2 className="section-title pt-2">Cover letter</h2>
          {p.cover_letter != null ? <textarea name="cover_letter" defaultValue={p.cover_letter} className="input h-48" /> : <p className="text-sm text-zinc-500">This form has no cover letter field.</p>}
        </section>

        <section className="card space-y-3 lg:col-span-2">
          <h2 className="section-title">Answers</h2>
          {answers.length === 0 && <p className="text-sm text-zinc-500">No custom questions on this form.</p>}
          {answers.map(([q, ans]) => (
            <div key={q} className="space-y-1">
              <label className="text-sm font-medium">{q}</label>
              <textarea name={`answer:${q}`} defaultValue={ans} className={`input ${/NEEDS INPUT/.test(ans) ? 'border-amber-500' : ''}`} rows={Math.min(6, Math.ceil(ans.length / 90) + 1)} />
              <div className="flex justify-between text-xs text-zinc-500"><span>{ans.split(/\s+/).filter(Boolean).length} words</span>
                <label className="flex items-center gap-1"><input type="checkbox" name={`remember:${q}`} /> Remember this answer</label></div>
            </div>))}
          <div className="flex gap-2"><button className="btn">Save edits &amp; re-dry-run</button>
            <span className="text-xs text-zinc-500 self-center">Saving makes a new packet version. It needs a fresh dry run and your approval again.</span></div>
        </section>
      </form>)}

      {run && (
        <section className="card space-y-2">
          <h2 className="section-title">Form fields: {run.mode === 'dry_run' ? 'dry run' : 'submit run'} {new Date(run.started_at).toLocaleString()} · result <b>{run.result}</b>{run.packet_version != null && <> · packet v{run.packet_version}</>}</h2>
          {run.error && <p className="text-sm text-red-600">{run.error}</p>}
          <table className="w-full text-sm"><thead><tr><th>Label</th><th>Value</th><th>Source</th><th>Req.</th></tr></thead><tbody>
            {(run.fields ?? []).map((f: any, i: number) => (
              <tr key={i} className={(!f.ok && f.required) ? 'bg-red-50 text-red-900 dark:bg-red-900/20' : ''}>
                <td>{f.label}</td><td className="max-w-md truncate">{f.value_filled ?? <i className="text-zinc-400">{f.error ?? 'blank'}</i>}</td><td>{f.source}</td><td>{f.required ? '✱' : ''}</td></tr>))}
          </tbody></table>
          {(run.unfilled_required ?? []).length > 0 && <p className="text-sm text-red-700">Unfilled / new: {run.unfilled_required.join(' · ')}</p>}
          <div className="flex gap-3 overflow-x-auto pb-2">{(run.screenshots ?? []).map((sh: string) => (
            <a key={sh} href={fileUrl(sh)} target="_blank"><img src={fileUrl(sh)} alt="Filled form screenshot" className="h-96 rounded border" /></a>))}</div>
        </section>)}

      {p?.contacts && (
        <section className="card space-y-2 text-sm">
          <h2 className="section-title">People to reach out to (you send these yourself)</h2>
          <form action={requestContactSearch} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="company" value={a.company} /><input type="hidden" name="role" value={a.role} /><input type="hidden" name="job_id" value={a.job_id} />
            <button className="btn-primary">Find recruiters and hiring managers at {a.company}</button>
            <a className="underline" href={`/contacts?company=${encodeURIComponent(a.company)}`}>Contacts list with LinkedIn and email drafts →</a>
          </form>
          <div className="flex flex-wrap gap-2">{Object.entries(p.contacts.search_urls ?? {}).map(([k, u]) => <a key={k} className="btn" href={String(u)} target="_blank" rel="noreferrer noopener">Find {k} ↗</a>)}</div>
          {(['recruiter_note', 'alumni_note', 'followup_message'] as const).map((k) => p.contacts[k] && (
            <div key={k} className="flex items-start gap-2"><div className="flex-1"><div className="text-xs text-zinc-500">{k.replace(/_/g, ' ')} ({p.contacts[k].length} chars)</div><div>{p.contacts[k]}</div></div><CopyButton text={p.contacts[k]} /></div>))}
        </section>)}

      <section className="card text-sm">
        <h2 className="section-title mb-1">Timeline</h2>
        <ol className="space-y-0.5">{events.map((e) => <li key={e.id}>{new Date(e.at).toLocaleString()} · {e.from_status ?? 'found'} → <b>{e.to_status}</b> <span className="text-zinc-500">({e.source})</span></li>)}</ol>
      </section>
    </div>
  );
}
