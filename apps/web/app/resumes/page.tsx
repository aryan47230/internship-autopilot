import Link from 'next/link';
import { requireAuth } from '@/lib/auth';
import { db } from '@/lib/db';
import {
  linkOverleafProjects, refreshTemplate, removeTemplate, renameTemplate, setDefaultTemplate, tailorResume, tailorResumeToJd, uploadTemplates,
} from '@/lib/resume-actions';
import { OpenInOverleaf } from './overleaf';

type SP = Record<string, string | string[] | undefined>;
const fileUrl = (p: string) => `/api/file?path=${encodeURIComponent(p)}`;
const UUID = /^[0-9a-f-]{36}$/i;

/** Your Overleaf resumes as templates, and the resumes tailored from them. */
export default async function Resumes({ searchParams }: { searchParams: Promise<SP> }) {
  await requireAuth();
  const sp = await searchParams;
  const { rows: templates } = await db().query(`select * from resume_templates order by is_default desc, created_at`);
  const ready = templates.filter((t) => t.status === 'ready');
  const { rows: builds } = await db().query(
    `select b.*, j.company, j.role, t.name as template_name, t.engine
       from resume_builds b join jobs j on j.id = b.job_id left join resume_templates t on t.id = b.template_id
      order by b.created_at desc limit 20`);
  const wanted = typeof sp.build === 'string' && UUID.test(sp.build) ? sp.build : null;
  const b = builds.find((x) => x.id === wanted) ?? (wanted ? null : builds[0]);
  const pending = templates.some((t) => t.status === 'pending') || b?.status === 'queued';
  const gitToken = !!process.env.OVERLEAF_GIT_TOKEN;
  const templateSelect = (
    <select name="template" className="input" defaultValue={ready.find((t) => t.is_default)?.id}>
      {ready.map((t) => <option key={t.id} value={t.id}>{t.name}{t.is_default ? ' (default)' : ''}</option>)}
    </select>
  );

  return (
    <div className="space-y-6">
      {pending && <meta httpEquiv="refresh" content="8" />}
      <div>
        <h1 className="text-xl font-semibold">Resumes</h1>
        <p className="text-sm text-zinc-500">Pick one of your Overleaf resumes as a template. For each job, the app makes a copy,
          puts your most relevant bullets first, trims to one page and compiles the PDF. It only uses lines you wrote, and it never changes your Overleaf projects.</p>
      </div>

      {sp.need === 'template' && <div className="card border-amber-300 bg-amber-50 text-sm text-amber-900 dark:bg-amber-900/20 dark:text-amber-200">
        Add a resume from Overleaf below first, then press <b>Tailor resume</b> again.</div>}

      {b && (
        <section className="card space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">{b.company} · {b.role}</h2>
            <span className="text-xs text-zinc-500">from “{b.template_name ?? 'removed template'}”</span>
            {b.status === 'done' && <div className="ml-auto flex flex-wrap gap-2">
              <a className="btn-primary" href={fileUrl(b.pdf_path)} download={`${b.company} resume.pdf`}>Download PDF</a>
              <OpenInOverleaf zipPath={b.zip_path} engine={b.engine} />
              <a className="btn" href={fileUrl(b.zip_path)} download={`${b.company} resume (Overleaf).zip`}>Source .zip</a>
            </div>}
          </div>
          {b.status === 'queued' && <p className="text-sm text-zinc-500">Tailoring and compiling… this page refreshes by itself (usually under a minute).</p>}
          {b.status === 'failed' && <p className="whitespace-pre-wrap text-sm text-red-600">{b.error}</p>}
          {b.status === 'done' && <>
            <p className="text-xs text-zinc-500">{b.note}</p>
            {(b.warnings ?? []).map((w: string) => <p key={w} className="text-xs text-amber-700">{w}</p>)}
            <iframe src={fileUrl(b.pdf_path)} className="h-[44rem] w-full rounded border" />
          </>}
          {ready.length > 1 && b.status !== 'queued' && (
            <form action={tailorResume.bind(null, b.job_id)} className="flex items-center gap-2 text-sm">
              <span className="whitespace-nowrap text-zinc-500">Try another template</span>{templateSelect}<button className="btn">Tailor</button>
            </form>)}
        </section>
      )}

      <section className="card space-y-3">
        <h2 className="font-semibold">Your Overleaf resumes</h2>
        {templates.length === 0 && <p className="text-sm text-zinc-500">None yet. Add one below.</p>}
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {templates.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <form action={renameTemplate.bind(null, t.id)} className="min-w-40 flex-1">
                <input name="name" defaultValue={t.name || 'Overleaf project'} className="w-full bg-transparent font-medium outline-none focus:underline" aria-label="Template name" />
              </form>
              {t.is_default && <span className="badge bg-emerald-100 text-emerald-800">default</span>}
              <span className="text-xs text-zinc-500">
                {t.status === 'ready' ? `${t.main_file} · ${t.bullets} bullets · ${t.engine}` : t.status === 'pending' ? 'Importing…' : ''}
                {t.source === 'git' ? ' · linked with Git' : ' · from ZIP'}
              </span>
              {t.status === 'failed' && <span className="text-xs text-red-600">{t.error}</span>}
              <div className="ml-auto flex gap-1">
                {t.status === 'ready' && !t.is_default && <form action={setDefaultTemplate.bind(null, t.id)}><button className="btn">Make default</button></form>}
                {t.source === 'git' && gitToken && t.status !== 'pending' && <form action={refreshTemplate.bind(null, t.id)}><button className="btn" title="Pull the latest version from Overleaf (read-only)">↻</button></form>}
                <form action={removeTemplate.bind(null, t.id)}><button className="btn" title="Removes the app's copy. Your Overleaf project stays as it is.">Remove</button></form>
              </div>
            </li>))}
        </ul>
        <div className="grid gap-3 md:grid-cols-2">
          <form action={uploadTemplates} className="space-y-2 rounded-lg border border-dashed border-zinc-300 p-3 text-sm dark:border-zinc-700">
            <div className="font-medium">Upload from Overleaf <span className="font-normal text-zinc-500">(any plan)</span></div>
            <p className="text-xs text-zinc-500">In Overleaf, open a resume → <b>Menu</b> → <b>Download</b> → <b>Source</b>. Upload as many .zip files as you like.</p>
            <input type="file" name="zips" accept=".zip,application/zip" multiple required className="block w-full text-xs" />
            <button className="btn-primary">Add</button>
          </form>
          <form action={linkOverleafProjects} className="space-y-2 rounded-lg border border-dashed border-zinc-300 p-3 text-sm dark:border-zinc-700">
            <div className="font-medium">Link with Overleaf Git <span className="font-normal text-zinc-500">(Overleaf premium)</span></div>
            <textarea name="links" rows={2} required className="input" placeholder="Project links, one per line: https://www.overleaf.com/project/…" />
            {!gitToken && <input name="token" type="password" className="input" placeholder="Git token (Account Settings → Git integration)" autoComplete="off" />}
            <p className="text-xs text-zinc-500">Read-only: the app clones a copy and never pushes. The token is used once and not saved{gitToken ? ' (using OVERLEAF_GIT_TOKEN from .env)' : ''}.</p>
            <button className="btn">Link</button>
          </form>
        </div>
      </section>

      {ready.length > 0 && (
        <section className="card space-y-2">
          <h2 className="font-semibold">Tailor to a job description</h2>
          <p className="text-xs text-zinc-500">For jobs in your list, use <b>Tailor resume</b> on the <Link className="underline" href="/jobs">Jobs</Link> page instead.</p>
          <form action={tailorResumeToJd} className="grid gap-2 text-sm md:grid-cols-3">
            <input className="input" name="company" placeholder="Company" required maxLength={200} />
            <input className="input" name="role" placeholder="Job title" required maxLength={200} />
            {templateSelect}
            <textarea className="input md:col-span-3" name="jd" rows={5} placeholder="Paste the job description (recommended)" maxLength={40000} />
            <div><button className="btn-primary">Tailor resume</button></div>
          </form>
        </section>
      )}

      {builds.length > 1 && (
        <section className="card text-sm">
          <h2 className="mb-2 font-semibold">Recent</h2>
          <ul className="space-y-1">{builds.map((x) => (
            <li key={x.id}><Link className={`underline ${x.id === b?.id ? 'font-semibold' : ''}`} href={`/resumes?build=${x.id}`}>{x.company} · {x.role}</Link>
              <span className="text-xs text-zinc-500"> · {x.template_name ?? 'removed template'} · {x.status === 'done' ? new Date(x.created_at).toLocaleDateString() : x.status}</span></li>))}
          </ul>
        </section>
      )}
    </div>
  );
}
