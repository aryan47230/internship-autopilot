'use server';
/**
 * Resumes page: import your Overleaf resumes as templates and tailor one to a job.
 * The web app only records requests; the worker reads the ZIPs / clones the projects and compiles.
 * Removing a template deletes only the app's copy. Your Overleaf projects are never changed.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { upsertJob } from '@autopilot/core';
import { requireAuth } from './auth';
import { db, tx } from './db';

const storageRoot = () => resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR || './storage');
const OVERLEAF_ID = /(?:overleaf\.com\/(?:project|read)\/|git\.overleaf\.com\/|^)([0-9a-f]{24})\b/i;

/** Overleaf → Menu → Download → Source gives a .zip per project. Several can be uploaded at once. */
export async function uploadTemplates(fd: FormData) {
  await requireAuth();
  let n = 0;
  for (const f of fd.getAll('zips')) {
    if (!(f instanceof File) || !f.size) continue;
    if (!/\.zip$/i.test(f.name)) throw new Error(`${f.name} is not a .zip. In Overleaf use Menu → Download → Source.`);
    const rel = `templates/uploads/${randomUUID()}.zip`;
    const abs = join(storageRoot(), rel);
    await mkdir(join(storageRoot(), 'templates/uploads'), { recursive: true });
    await writeFile(abs, Buffer.from(await f.arrayBuffer()));
    await db().query(`insert into resume_templates (name, source, upload_path) values ($1, 'zip', $2)`,
      [f.name.replace(/\.zip$/i, '').slice(0, 120), rel]);
    n++;
  }
  if (!n) throw new Error('Choose one or more .zip files downloaded from Overleaf');
  revalidatePath('/resumes');
  redirect('/resumes');
}

/** Overleaf Git integration (premium plans): project links, one per line, cloned read-only. */
export async function linkOverleafProjects(fd: FormData) {
  await requireAuth();
  const token = String(fd.get('token') ?? '').trim();
  const ids = [...new Set(String(fd.get('links') ?? '').split(/[\s,]+/).map((l) => OVERLEAF_ID.exec(l)?.[1]?.toLowerCase()).filter(Boolean))];
  if (!ids.length) throw new Error('Paste Overleaf project links like https://www.overleaf.com/project/<id>');
  if (!token && !process.env.OVERLEAF_GIT_TOKEN) throw new Error('Paste your Overleaf Git token (Overleaf → Account Settings → Git integration)');
  for (const id of ids) {
    await db().query(
      `insert into resume_templates (name, source, overleaf_project_id, git_token) values ('', 'git', $1, $2)`, [id, token || null]);
  }
  revalidatePath('/resumes');
  redirect('/resumes');
}

export async function refreshTemplate(id: string) {
  await requireAuth();
  await db().query(`update resume_templates set status = 'pending', error = null, updated_at = now() where id = $1 and source = 'git'`, [id]);
  revalidatePath('/resumes');
}

export async function setDefaultTemplate(id: string) {
  await requireAuth();
  await tx('user', async (c) => {
    await c.query(`update resume_templates set is_default = false where is_default`);
    await c.query(`update resume_templates set is_default = true where id = $1`, [id]);
  });
  revalidatePath('/resumes');
}

export async function renameTemplate(id: string, fd: FormData) {
  await requireAuth();
  const name = String(fd.get('name') ?? '').trim().slice(0, 120);
  if (name) await db().query(`update resume_templates set name = $2 where id = $1`, [id, name]);
  revalidatePath('/resumes');
}

/** Removes the app's copy only. */
export async function removeTemplate(id: string) {
  await requireAuth();
  const { rows: [t] } = await db().query(`delete from resume_templates where id = $1 returning dir, upload_path`, [id]);
  for (const rel of [t?.dir, t?.upload_path].filter(Boolean)) {
    const abs = resolve(join(storageRoot(), rel));
    if (abs.startsWith(storageRoot() + sep + 'templates' + sep)) await rm(abs, { recursive: true, force: true });
  }
  revalidatePath('/resumes');
}

async function queueBuild(jobId: string, templateId: string | null) {
  const { rows: [t] } = templateId
    ? await db().query(`select id from resume_templates where id = $1 and status = 'ready'`, [templateId])
    : await db().query(`select id from resume_templates where status = 'ready' order by is_default desc, created_at limit 1`);
  if (!t) redirect('/resumes?need=template');
  const { rows: [b] } = await db().query(`insert into resume_builds (job_id, template_id) values ($1, $2) returning id`, [jobId, t.id]);
  return b.id as string;
}

/** "Tailor resume" on a job card (default template), or on the Resumes page with a template picked. */
export async function tailorResume(jobId: string, fd?: FormData) {
  await requireAuth();
  const id = await queueBuild(jobId, (fd?.get('template') as string) || null);
  revalidatePath('/resumes');
  redirect(`/resumes?build=${id}`);
}

/** Tailor to a job description that isn't in the job list. */
export async function tailorResumeToJd(fd: FormData) {
  await requireAuth();
  const company = String(fd.get('company') ?? '').trim().slice(0, 200);
  const role = String(fd.get('role') ?? '').trim().slice(0, 200);
  const jd = String(fd.get('jd') ?? '').trim().slice(0, 40000);
  if (!company || !role) throw new Error('Enter the company and job title');
  const jobId = await tx('user', async (c) => {
    const { id } = await upsertJob(c, { company, role, location: null, jd_text: jd || null, apply_url: null, source: 'manual' });
    if (jd) await c.query('update jobs set jd_text = $2 where id = $1', [id, jd]);
    return id as string;
  });
  const id = await queueBuild(jobId, (fd.get('template') as string) || null);
  revalidatePath('/resumes');
  redirect(`/resumes?build=${id}`);
}
