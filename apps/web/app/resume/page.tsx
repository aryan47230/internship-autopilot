import Link from 'next/link';
import { requireAuth } from '@/lib/auth';
import { addJobPacket } from '@/lib/actions';
import { db } from '@/lib/db';
import { ago, STATUS_CLS, statusLabel } from '@/lib/format';
import {
  linkOverleafProjects, refreshTemplate, removeTemplate, renameTemplate, setDefaultTemplate, tailorResume, uploadTemplates, usePastedReply, deleteBuild, deleteUnusedBuilds,
} from '@/lib/resume-actions';
import { CompanyAvatar, PageHeader } from '../ui';
import { dirSize, mb } from '@/lib/storage-size';
import { CopyPrompt } from './claude-chat';
import { OpenInOverleaf } from './overleaf';
import { aiConfig, FREE_PROVIDERS, PROVIDER_LABELS, providerName } from '@autopilot/core/resume-ai';

type SP = Record<string, string | string[] | undefined>;
const fileUrl = (p: string) => `/api/file?path=${encodeURIComponent(p)}`;
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Resumes: your Overleaf resumes as templates, a resume tailored to any job description,
 * and every resume the app has made.
 */
export default async function Resumes({ searchParams }: { searchParams: Promise<SP> }) {
  await requireAuth();
  const sp = await searchParams;
  const { rows: templates } = await db().query(`select * from resume_templates order by is_default desc, created_at`);
  const ready = templates.filter((t) => t.status === 'ready');
  const def = ready.find((t) => t.is_default) ?? ready[0];
  const { rows: builds } = await db().query(
    `select b.*, j.company, j.role, t.name as template_name, t.engine
       from resume_builds b join jobs j on j.id = b.job_id left join resume_templates t on t.id = b.template_id
      order by b.created_at desc limit 30`);
  const wanted = typeof sp.build === 'string' && UUID.test(sp.build) ? sp.build : null;
  const b = wanted ? builds.find((x) => x.id === wanted) : null;
  const { rows: packets } = await db().query(
    `select distinct on (a.id) a.id, a.status, a.packet_only, a.packet_requested, j.company, j.role, p.version, p.created_at, p.resume_pdf_path, p.resume_tex_path, p.resume_zip_path
       from applications a join jobs j on j.id = a.job_id left join packets p on p.application_id = a.id
      where p.id is not null or a.packet_requested
      order by a.id, p.version desc nulls last`);
  // One list: resumes from "Tailor resume" and resumes made for application packets, newest first.
  const list = [
    ...builds.map((x) => ({ kind: 'build' as const, at: x.created_at, x })),
    ...packets.map((x) => ({ kind: 'packet' as const, at: x.created_at ?? new Date(), x })),
  ].sort((p, q) => new Date(q.at).getTime() - new Date(p.at).getTime());
  const pending = templates.some((t) => t.status === 'pending') || b?.status === 'queued';
  const gitToken = !!process.env.OVERLEAF_GIT_TOKEN;
  const { rows: [unused] } = await db().query(`
    select count(*)::int as n from resume_builds b
     where b.status = 'failed'
        or (b.status = 'done' and exists (select 1 from resume_builds n where n.job_id = b.job_id and n.status = 'done' and n.created_at > b.created_at))`);
  const buildsSize = await dirSize('resumes/builds');
  // Same rule as the worker: Settings → Resume AI, else RESUME_AI in .env.
  const { rows: [st] } = await db().query(`select resume_ai from settings limit 1`).catch(() => ({ rows: [] as any[] }));
  const ai = aiConfig(st?.resume_ai);
  const chatMode = ai.provider === 'chat';
  const freeModel = FREE_PROVIDERS.includes(ai.provider);

  return (
    <div className="space-y-8">
      {pending && <meta httpEquiv="refresh" content="4" />}
      <PageHeader title="Resumes" subtitle={<>Your Overleaf resumes are the templates. For each job the app picks the one that matches best and makes a copy.
        An AI then rewrites your bullets for the role: for free with a local Ollama model, Groq or Gemini, through Claude chat (copy a prompt, paste the answer back),
        or with the Claude API. It may use only facts from your own resumes, profile and master resume bank. The app checks that, fits the result to one page and compiles the PDF. Your Overleaf projects are never changed.
        {' '}Now using <Link className="underline" href="/settings#resume-ai">{freeModel ? providerName(ai) : PROVIDER_LABELS[ai.provider]}</Link>.</>} />

      {typeof sp.error === 'string' && <div role="alert" className="panel border-red-300 bg-red-50 p-4 text-sm text-red-800 dark:bg-red-900/20 dark:text-red-200">{sp.error}</div>}
      {sp.need === 'template' && <div className="panel border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:bg-amber-900/20 dark:text-amber-200">
        Add a resume from Overleaf below first, then press <b>Tailor resume</b> on the job again.</div>}

      {b && (
        <section className="panel space-y-3 p-5">
          <div className="flex flex-wrap items-center gap-3">
            <CompanyAvatar name={b.company} size="h-9 w-9 text-xs" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{b.role}</div>
              <div className="text-xs text-zinc-500">{b.company} · {b.template_name ? <>from “{b.template_name}”{b.auto_template && ' (best match)'}</> : b.status === 'queued' && b.auto_template ? 'picking the best-matching resume…' : 'removed template'}</div>
            </div>
            {b.status === 'done' && <div className="flex flex-wrap gap-1.5">
              <a className="btn-primary" href={fileUrl(b.pdf_path)} download={`${b.company} resume.pdf`}>Download PDF</a>
              <OpenInOverleaf zipPath={b.zip_path} engine={b.engine} name={`${b.company} - ${b.role} resume`} />
              <a className="btn" href={fileUrl(b.zip_path)} download={`${b.company} resume (Overleaf).zip`}>Source .zip</a>
            </div>}
            {b.status !== 'queued' && <form action={deleteBuild.bind(null, b.id)}><button className="btn-ghost text-zinc-400 hover:text-red-600" title="Delete this resume and its files">Delete</button></form>}
          </div>
          {b.status === 'queued' && <p className="subtle">{b.pasted_reply ? "Checking Claude's answer and compiling…" : 'Tailoring and compiling…'} this page refreshes by itself ({ai.provider === 'ollama' ? 'a local model can take a few minutes' : 'usually under a minute'}).</p>}
          {b.status === 'failed' && <p className="whitespace-pre-wrap text-sm text-red-600">{b.error}</p>}
          {b.status === 'done' && <>
            <p className="text-xs text-zinc-500">{b.note}</p>
            {(b.changes ?? []).length > 0 && <details className="text-xs text-zinc-600 dark:text-zinc-400" open>
              <summary className="cursor-pointer">What changed ({b.changes.length})</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">{b.changes.map((c: string, i: number) => <li key={i}>{c}</li>)}</ul></details>}
            {/* Old builds carry a "Without ANTHROPIC_API_KEY…" note; the free Claude chat panel below replaces it. */}
            {(b.warnings ?? []).filter((w: string) => !/ANTHROPIC_API_KEY/.test(w)).map((w: string) => <p key={w} className="text-xs text-amber-700">{w}</p>)}
          </>}
          {chatMode && (b.pasted_reply ? b.status === 'failed' : b.status === 'done' && !(b.changes ?? []).length) && (
            <div className="space-y-2 rounded-lg border border-violet-300 bg-violet-50 p-4 text-sm dark:border-violet-900 dark:bg-violet-900/10">
              <div className="font-medium">{b.pasted_reply ? 'Try again with Claude chat' : '✨ Make it smarter with Claude chat (free)'}</div>
              <p className="text-xs text-zinc-600 dark:text-zinc-400">{b.pasted_reply ? 'Fix it in the same Claude chat and paste the new answer.' : <>
                This version only reorders and trims your resume. For Claude to pick your best experiences for this job
                (from all your resumes) and rewrite the bullets: copy the prompt, paste it into a new Claude chat and send, then paste Claude's whole answer below.
                The app rejects any number that isn't in your own resumes or profile.</>}</p>
              {b.prompt_path ? <>
                <div className="flex flex-wrap items-center gap-2">
                  <CopyPrompt url={fileUrl(b.prompt_path)} />
                  <a className="btn" href="https://claude.ai/new" target="_blank" rel="noreferrer">2. Open Claude ↗</a>
                  <a className="btn-ghost" href={fileUrl(b.prompt_path)} download="claude-prompt.txt">Download prompt</a>
                </div>
                <form action={usePastedReply.bind(null, b.id)} className="space-y-2">
                  <textarea name="reply" rows={5} required className="input font-mono text-xs" placeholder="3. Paste Claude's whole answer here (the ```latex block and the Changes list)" />
                  <button className="btn-primary">Use Claude's version</button>
                </form>
              </> : (
                // Made before the free option existed (or its prompt was deleted): build it again, which writes the prompt.
                <form action={tailorResume.bind(null, b.job_id)}>
                  {b.template_id && <input type="hidden" name="template" value={b.template_id} />}
                  <button className="btn-primary">Get the Claude prompt</button>
                  <span className="ml-2 text-xs text-zinc-500">Takes about a minute.</span>
                </form>)}
            </div>)}
          {b.status === 'done' && <iframe src={fileUrl(b.pdf_path)} className="h-[44rem] w-full rounded-lg border border-zinc-200 dark:border-zinc-800" />}
          {ready.length > 1 && b.status !== 'queued' && (
            <form action={tailorResume.bind(null, b.job_id)} className="flex items-center gap-2 text-sm">
              <span className="whitespace-nowrap text-zinc-500">Use a different resume</span>
              <select name="template" className="input max-w-xs" defaultValue={b.template_id ?? def?.id}>
                {ready.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <button className="btn">Tailor</button>
            </form>)}
        </section>
      )}

      <section className="space-y-3">
        <h2 className="section-title">Your Overleaf resumes <span className="count ml-1">{templates.length}</span></h2>
        {templates.length > 0 && (
          <div className="panel divide">
            {templates.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <form action={renameTemplate.bind(null, t.id)} className="min-w-40 flex-1">
                  <input name="name" defaultValue={t.name || 'Overleaf project'} className="w-full bg-transparent font-medium outline-none focus:underline" aria-label="Template name" />
                  <div className="text-xs text-zinc-500">
                    {t.status === 'ready' ? `${t.bullets} bullets can be tailored · ${t.engine}` : t.status === 'pending' ? 'Importing…' : ''}
                    {t.source === 'git' ? ' · linked with Git' : ' · uploaded ZIP'}
                    {t.status === 'failed' && <span className="text-red-600"> · {t.error}</span>}
                  </div>
                </form>
                {t.is_default && <span className="badge bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" title="Wins ties when two of your resumes match a job equally well">default</span>}
                <div className="flex gap-1">
                  {t.status === 'ready' && !t.is_default && <form action={setDefaultTemplate.bind(null, t.id)}><button className="btn-ghost">Make default</button></form>}
                  {t.source === 'git' && gitToken && t.status !== 'pending' && <form action={refreshTemplate.bind(null, t.id)}><button className="btn-ghost" title="Pull the latest version from Overleaf (read-only)">Refresh</button></form>}
                  <form action={removeTemplate.bind(null, t.id)}><button className="btn-ghost" title="Removes the app's copy. Your Overleaf project stays as it is.">Remove</button></form>
                </div>
              </div>))}
          </div>)}
        <div className="grid gap-3 md:grid-cols-2">
          <form action={uploadTemplates} className="panel space-y-2 p-4">
            <div className="text-sm font-medium">Upload from Overleaf <span className="font-normal text-zinc-500">· any plan</span></div>
            <p className="text-xs text-zinc-500">In Overleaf, open a resume → <b>Menu</b> → <b>Download</b> → <b>Source</b>. Pick as many .zip files as you like.</p>
            <input type="file" name="zips" accept=".zip,application/zip" multiple required className="block w-full text-xs" />
            <button className="btn-primary">Add resumes</button>
          </form>
          <form action={linkOverleafProjects} className="panel space-y-2 p-4">
            <div className="text-sm font-medium">Link with Overleaf Git <span className="font-normal text-zinc-500">· Overleaf premium</span></div>
            <textarea name="links" rows={2} required className="input" placeholder="Project links, one per line: https://www.overleaf.com/project/…" />
            {!gitToken && <input name="token" type="password" className="input" placeholder="Git token (Account Settings → Git integration)" autoComplete="off" />}
            <p className="text-xs text-zinc-500">Read-only: the app clones a copy and never pushes. {gitToken ? 'Using OVERLEAF_GIT_TOKEN from .env.' : 'The token is used once and not saved.'}</p>
            <button className="btn">Link</button>
          </form>
        </div>
      </section>

      <form action={addJobPacket} className="panel space-y-3 p-5">
        <h2 className="section-title">Tailor a resume to a job description</h2>
        <p className="subtle">{def ? <>Uses whichever of your {ready.length} Overleaf resume{ready.length > 1 ? 's matches' : ' matches'} the job best.</> : 'Uses the resume built from your Profile until you add an Overleaf resume above.'} For jobs already in your list, press <b>Tailor resume</b> on the <Link className="underline" href="/jobs">Jobs</Link> page.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <input className="input" name="company" placeholder="Company" required maxLength={200} />
          <input className="input" name="role" placeholder="Job title" required maxLength={200} />
          <input className="input" name="url" type="url" placeholder="Job posting URL" required />
          <input className="input" name="location" placeholder="Location (optional)" maxLength={200} />
        </div>
        <textarea className="input" name="jd" placeholder="Paste the full job description" rows={8} required minLength={40} maxLength={40000} />
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn-primary">Generate resume</button>
          <span className="subtle">Takes about a minute. You also get answers and a cover letter. Nothing is submitted.</span>
        </div>
      </form>

      <section>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="section-title">Your tailored resumes <span className="count ml-1">{list.length}</span></h2>
          {buildsSize > 0 && <span className="text-xs text-zinc-500">{mb(buildsSize)} on disk</span>}
          {unused.n > 0 && <form action={deleteUnusedBuilds} className="ml-auto">
            <button className="btn-ghost text-xs" title="Deletes failed resumes and older versions, keeping the newest resume for each job. Application packets and your Overleaf projects are not touched.">
              Delete unused ({unused.n})</button></form>}
        </div>
        {list.length === 0 ? (
          <div className="panel p-8 text-center subtle">None yet. Press Tailor resume on a job, generate one above, or shortlist a job.</div>
        ) : (
          <div className="panel divide">
            {list.map(({ kind, x }) => kind === 'build' ? (
              <div key={x.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
                <CompanyAvatar name={x.company} size="h-8 w-8 text-xs" />
                <Link href={`/resume?build=${x.id}`} className="min-w-0 flex-1">
                  <div className="truncate font-medium">{x.role}</div>
                  <div className="text-xs text-zinc-500">{x.company} · {x.template_name ?? 'removed template'}{x.pasted_reply ? ' · Claude chat' : ''} · {x.status === 'done' ? ago(x.created_at) : x.status === 'queued' ? 'being built…' : 'failed'}</div>
                </Link>
                <div className="flex gap-1.5">
                  {x.pdf_path && <a className="btn" href={fileUrl(x.pdf_path)} target="_blank" rel="noreferrer">PDF</a>}
                  <Link className="btn-ghost" href={`/resume?build=${x.id}`}>Open →</Link>
                  {x.status !== 'queued' && <form action={deleteBuild.bind(null, x.id)}>
                    <button className="btn-ghost text-zinc-400 hover:text-red-600" title="Delete this resume and its files" aria-label={`Delete ${x.company} resume`}>Delete</button></form>}
                </div>
              </div>
            ) : (
              <div key={x.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
                <CompanyAvatar name={x.company} size="h-8 w-8 text-xs" />
                <Link href={`/review/${x.id}`} className="min-w-0 flex-1">
                  <div className="truncate font-medium">{x.role}</div>
                  <div className="text-xs text-zinc-500">{x.company} · {x.version ? `application packet v${x.version} · ${ago(x.created_at)}` : 'being written…'}</div>
                </Link>
                {!x.packet_only && <span className={`badge ${STATUS_CLS[x.status] ?? 'bg-zinc-100'}`}>{statusLabel(x.status)}</span>}
                <div className="flex gap-1.5">
                  {x.resume_pdf_path && <a className="btn" href={fileUrl(x.resume_pdf_path)} target="_blank" rel="noreferrer">PDF</a>}
                  {x.resume_tex_path && !x.resume_zip_path && <a className="btn" href={fileUrl(x.resume_tex_path)} download="resume.tex" title="LaTeX source you can upload to Overleaf">.tex</a>}
                  <Link className="btn-ghost" href={`/review/${x.id}`}>Open →</Link>
                </div>
              </div>))}
          </div>)}
      </section>
    </div>
  );
}
