import Link from 'next/link';
import { requireAuth } from '@/lib/auth';
import { addJobPacket } from '@/lib/actions';
import { db } from '@/lib/db';
import { ago, STATUS_CLS, statusLabel } from '@/lib/format';
import { CompanyAvatar, PageHeader } from '../ui';

const fileUrl = (p: string) => `/api/file?path=${encodeURIComponent(p)}`;

/** Resumes: tailor one to any job description, and find every resume the app has made. */
export default async function Resumes() {
  await requireAuth();
  const { rows } = await db().query(
    `select distinct on (a.id) a.id, a.status, a.packet_only, a.packet_requested, j.company, j.role, p.version, p.created_at, p.resume_pdf_path, p.resume_tex_path, p.cover_letter_pdf_path
       from applications a join jobs j on j.id = a.job_id left join packets p on p.application_id = a.id
      where p.id is not null or a.packet_requested
      order by a.id, p.version desc nulls last`);
  rows.sort((x, y) => new Date(y.created_at ?? Date.now()).getTime() - new Date(x.created_at ?? Date.now()).getTime());
  return (
    <div className="space-y-8">
      <PageHeader title="Resumes" subtitle="Paste any job description and get a one-page resume tailored to it, plus answers and a cover letter. Built only from your Profile." />

      <form action={addJobPacket} className="panel space-y-3 p-5">
        <h2 className="section-title">Tailor a resume to a job</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <input className="input" name="company" placeholder="Company" required maxLength={200} />
          <input className="input" name="role" placeholder="Job title" required maxLength={200} />
          <input className="input" name="url" type="url" placeholder="Job posting URL" required />
          <input className="input" name="location" placeholder="Location (optional)" maxLength={200} />
        </div>
        <textarea className="input" name="jd" placeholder="Paste the full job description" rows={8} required minLength={40} maxLength={40000} />
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn-primary">Generate resume</button>
          <span className="subtle">Takes about a minute. You'll land on its page, where you can download the PDF and the Overleaf (.tex) source. Nothing is submitted.</span>
        </div>
      </form>

      <section>
        <h2 className="section-title mb-2">Your tailored resumes <span className="count ml-1">{rows.length}</span></h2>
        {rows.length === 0 ? (
          <div className="panel p-8 text-center subtle">None yet. Generate one above, or shortlist a job: every shortlisted job gets its own tailored resume.</div>
        ) : (
          <div className="panel divide">
            {rows.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
                <CompanyAvatar name={r.company} size="h-8 w-8 text-xs" />
                <Link href={`/review/${r.id}`} className="min-w-0 flex-1">
                  <div className="truncate font-medium">{r.role}</div>
                  <div className="text-xs text-zinc-500">{r.company} · {r.version ? `version ${r.version} · ${ago(r.created_at)}` : 'being written…'}</div>
                </Link>
                {!r.packet_only && <span className={`badge ${STATUS_CLS[r.status] ?? 'bg-zinc-100'}`}>{statusLabel(r.status)}</span>}
                <div className="flex gap-1.5">
                  {r.resume_pdf_path && <a className="btn" href={fileUrl(r.resume_pdf_path)} target="_blank" rel="noreferrer">PDF</a>}
                  {r.resume_tex_path && <a className="btn" href={fileUrl(r.resume_tex_path)} download="resume.tex" title="LaTeX source you can upload to Overleaf">.tex</a>}
                  <Link className="btn-ghost" href={`/review/${r.id}`}>Open →</Link>
                </div>
              </div>))}
          </div>)}
      </section>
    </div>
  );
}
