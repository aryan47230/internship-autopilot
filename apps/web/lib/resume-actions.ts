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
import { overleafIds } from '@autopilot/core/overleaf';
import { requireAuth } from './auth';
import { db, tx } from './db';

const storageRoot = () => resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR || './storage');
/**
 * Runs a form action and sends you back to the Resumes page. A problem shows there as a message
 * (a thrown error would replace the whole page with Next's generic "server error" screen).
 */
async function onResumes(work: () => Promise<void>) {
  let error: string | null = null;
  try { await work(); } catch (e: any) {
    console.error('Resumes page:', e);
    error = String(e?.message ?? e).slice(0, 300);
  }
  revalidatePath('/resume');
  redirect(error ? `/resume?error=${encodeURIComponent(error)}` : '/resume');
}


/** Overleaf → Menu → Download → Source gives a .zip per project. Several can be uploaded at once. */
export async function uploadTemplates(fd: FormData) {
  await requireAuth();
  await onResumes(async () => {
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
  });
}

/** Overleaf Git integration (premium plans): project links, one per line, cloned read-only. */
export async function linkOverleafProjects(fd: FormData) {
  await requireAuth();
  await onResumes(async () => {
    const token = String(fd.get('token') ?? '').trim();
    const { ids, rest } = overleafIds(String(fd.get('links') ?? ''));
    if (!ids.length) throw new Error(`No Overleaf project id found in what you pasted${rest[0] ? ` (${rest[0].replace(/^(https?:\/\/[^/]+\/[^/]{0,12}).*/, '$1…')})` : ''}. `
      + 'Open each resume in Overleaf and copy the address bar: https://www.overleaf.com/project/ followed by a 24-character id. '
      + 'Share links (overleaf.com/read/… or a link sent by email) don\'t contain the id.');
    if (!token && !process.env.OVERLEAF_GIT_TOKEN) throw new Error('Paste your Overleaf Git token (Overleaf → Account Settings → Git integration)');
    for (const id of ids) {
      await db().query(
        `insert into resume_templates (name, source, overleaf_project_id, git_token) values ('', 'git', $1, $2)`, [id, token || null]);
    }
  });
}

export async function refreshTemplate(id: string) {
  await requireAuth();
  await db().query(`update resume_templates set status = 'pending', error = null, updated_at = now() where id = $1 and source = 'git'`, [id]);
  revalidatePath('/resume');
}

export async function setDefaultTemplate(id: string) {
  await requireAuth();
  await tx('user', async (c) => {
    await c.query(`update resume_templates set is_default = false where is_default`);
    await c.query(`update resume_templates set is_default = true where id = $1`, [id]);
  });
  revalidatePath('/resume');
}

export async function renameTemplate(id: string, fd: FormData) {
  await requireAuth();
  const name = String(fd.get('name') ?? '').trim().slice(0, 120);
  if (name) await db().query(`update resume_templates set name = $2 where id = $1`, [id, name]);
  revalidatePath('/resume');
}

/** Removes the app's copy only. */
export async function removeTemplate(id: string) {
  await requireAuth();
  const { rows: [t] } = await db().query(`delete from resume_templates where id = $1 returning dir, upload_path`, [id]);
  for (const rel of [t?.dir, t?.upload_path].filter(Boolean)) {
    const abs = resolve(join(storageRoot(), rel));
    if (abs.startsWith(storageRoot() + sep + 'templates' + sep)) await rm(abs, { recursive: true, force: true });
  }
  revalidatePath('/resume');
}

async function queueBuild(jobId: string, templateId: string | null) {
  const { rows: [t] } = templateId
    ? await db().query(`select id from resume_templates where id = $1 and status = 'ready'`, [templateId])
    : await db().query(`select id from resume_templates where status = 'ready' order by is_default desc, created_at limit 1`);
  if (!t) redirect('/resume?need=template');
  // No template picked: the worker picks the one of your resumes that best matches the job.
  const { rows: [b] } = await db().query(`insert into resume_builds (job_id, template_id, auto_template) values ($1, $2, $3) returning id`,
    [jobId, templateId ? t.id : null, !templateId]);
  return b.id as string;
}

/** "Tailor resume" on a job card (best-matching template), or on the Resumes page with a template picked. */
export async function tailorResume(jobId: string, fd?: FormData) {
  await requireAuth();
  const id = await queueBuild(jobId, (fd?.get('template') as string) || null);
  revalidatePath('/resume');
  redirect(`/resume?build=${id}`);
}

/**
 * $0 mode: you pasted Claude chat's answer for a build. Queues a new build from the same template;
 * the worker checks it (no invented numbers, valid LaTeX) and compiles it.
 */
export async function usePastedReply(buildId: string, fd: FormData) {
  await requireAuth();
  const reply = String(fd.get('reply') ?? '').trim();
  if (!reply) redirect(`/resume?build=${buildId}&error=${encodeURIComponent("Paste Claude's whole answer first")}`);
  const { rows: [b] } = await db().query(
    `insert into resume_builds (job_id, template_id, auto_template, pasted_reply, prompt_path)
       select job_id, template_id, false, $2, prompt_path from resume_builds where id = $1 and template_id is not null returning id`,
    [buildId, reply.slice(0, 200000)]);
  if (!b) redirect(`/resume?error=${encodeURIComponent('That resume or its template was removed. Press Tailor resume on the job again.')}`);
  revalidatePath('/resume');
  redirect(`/resume?build=${b.id}`);
}

/** Deletes tailored resumes (rows and their files under storage/resumes/builds/<id>/). */
async function deleteBuilds(ids: string[]) {
  if (!ids.length) return;
  const root = resolve(join(storageRoot(), 'resumes', 'builds'));
  await db().query(`delete from resume_builds where id = any($1::uuid[])`, [ids]);
  for (const id of ids) {
    const dir = resolve(join(root, id));
    if (dir.startsWith(root + sep) && /^[0-9a-f-]{36}$/i.test(id)) await rm(dir, { recursive: true, force: true });
    // A retry pasted from Claude chat reuses its parent's prompt file: forget it (the page offers to make a new one).
    await db().query(`update resume_builds set prompt_path = null where prompt_path like $1`, [`resumes/builds/${id}/%`]);
  }
}

/** Trash button on one tailored resume. Your Overleaf projects and application packets are not touched. */
export async function deleteBuild(id: string) {
  await requireAuth();
  await onResumes(() => deleteBuilds([id]));
}

/**
 * "Delete unused": failed builds, and every build that isn't the newest finished one for its job.
 * Keeps one finished resume per job. Application packets keep their own copies.
 */
export async function deleteUnusedBuilds() {
  await requireAuth();
  await onResumes(async () => {
    const { rows } = await db().query(`
      select id from resume_builds b
       where b.status = 'failed'
          or (b.status = 'done' and exists (select 1 from resume_builds n
                where n.job_id = b.job_id and n.status = 'done' and n.created_at > b.created_at))`);
    await deleteBuilds(rows.map((r) => r.id));
  });
}
