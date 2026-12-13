/**
 * Shortlist → packet → dry run (spec 3.3–3.4). If the dry run finds questions the
 * packet didn't answer, the packet is regenerated once with those questions, then
 * dry-run again. Still unanswerable → needs_input for you.
 */
import type { Browser } from 'playwright';
import { db, tx, type Profile } from '@autopilot/core';
import { dryRun, type EngineDeps } from './apply/engine.ts';
import { generatePacket, type PacketModel } from './packet/generate.ts';
import { buildLatexResume, compileTex, loadCompiler, pageCount } from './packet/latex-resume.ts';
import { fitResume } from './packet/onepage.ts';
import { renderResumePdf, resumeHtml } from './packet/resume-render.ts';
import { keywordAudit, packetResume } from './packet/resume-source.ts';
import { putFile } from './storage.ts';
import { chooseTemplate, tailorForJob, tailorNote } from './templates/run.ts';

export interface PipelineDeps extends EngineDeps { model: PacketModel; browser: Browser; compileTex?: (tex: string) => Promise<Buffer> }

export async function buildPacket(appId: string, questions: string[], deps: PipelineDeps): Promise<number> {
  const { rows: [a] } = await db().query(
    `select a.id, j.company, j.role, j.location, j.ats, j.jd_text, j.apply_url, a.packet_only, j.id as job_id
       from applications a join jobs j on j.id = a.job_id where a.id = $1`, [appId]);
  const { rows: [prof] } = await db().query(`select data from profile order by updated_at desc limit 1`);
  if (!prof) throw new Error('Save your profile first (Profile screen)');
  const profile = prof.data as Profile;
  const { rows: saved } = await db().query(`select question, answer from saved_answers`);
  const { rows: resumes } = await db().query(`select label from resumes order by created_at`);

  const p = await generatePacket({
    job: a, questions, profile, savedAnswers: saved, resumes,
    wantsCoverLetter: questions.some((q) => /cover letter/i.test(q)),
  }, deps.model);

  const { rows: [{ v }] } = await db().query(`select coalesce(max(version),0)+1 as v from packets where application_id=$1`, [appId]);
  // Your portfolio's LaTeX resume compiler if it has one, else the plain HTML resume.
  // Both paths also save an Overleaf-ready .tex next to the PDF.
  let resumePath: string, resumeTexPath: string, pdf: Buffer, resumeText: string | undefined;
  let resumeNote: string | null = null;
  let resumeZipPath: string | null = null;
  const extraTerms: string[] = [];
  // 1) The Overleaf resume (Resumes page) that best matches this job, copied and tailored to it
  //    (by the resume AI from Settings: a free model, Claude API, or local reorder and trim).
  const choice = process.env.LATEX_COMPILER === 'off' ? null : await chooseTemplate(a, profile);
  const template = choice?.chosen;
  const fromTemplate = choice && await tailorForJob(choice, a, { profile, rewrites: p.tailored_bullets })
    .catch((e: any) => { p.warnings.push(`Overleaf template "${choice.chosen.name}" failed (${e?.message ?? e}); used the built-in resume instead.`); return null; });
  const compiler = fromTemplate ? null : await loadCompiler(profile.links?.portfolio);
  if (fromTemplate) {
    pdf = fromTemplate.pdf;
    resumeText = fromTemplate.tex;
    resumeTexPath = await putFile(`resumes/${appId}/v${v}.tex`, fromTemplate.tex);
    resumeZipPath = await putFile(`resumes/${appId}/v${v}-overleaf.zip`, fromTemplate.zip);
    p.warnings.push(...fromTemplate.warnings);
    resumeNote = [tailorNote(template!.name, fromTemplate), ...fromTemplate.changes].join('\n');
    if (fromTemplate.ai) p.tailored_bullets = []; // Claude's rewrite replaces the per-bullet rewrites
  } else if (compiler) {
    const r = await buildLatexResume(compiler, a);
    pdf = r.pdf;
    resumeTexPath = await putFile(`resumes/${appId}/v${v}.tex`, r.tex);
    resumeText = r.tex;
    extraTerms.push(...r.matched);
    resumeNote = `LaTeX resume (${r.role} base, ${r.units} sections/lines) matched: ${r.matched.slice(0, 12).join(', ') || 'no keywords'}`;
    p.tailored_bullets = []; // the compiler only uses lines you wrote; no AI rewrites
  } else {
    // Built-in one-page LaTeX resume: ranked to the job, fitted to exactly one full page.
    // If LaTeX can't be reached (offline, no pdflatex), fall back to the plain HTML resume.
    const fitted = process.env.LATEX_COMPILER === 'off' ? null
      : await fitResume({ profile, job: a, rewrites: p.tailored_bullets }, deps.compileTex ?? compileTex)
        .catch((e: any) => { p.warnings.push(`LaTeX resume failed (${e?.message ?? e}); used the plain HTML resume instead.`); return null; });
    if (fitted) {
      pdf = fitted.pdf;
      resumeTexPath = await putFile(`resumes/${appId}/v${v}.tex`, fitted.tex);
      resumeText = fitted.tex;
      p.warnings.push(...fitted.warnings);
      resumeNote = `LaTeX resume (one page, ${fitted.fontSize}pt, ${Math.round(fitted.fill * 100)}% natural fill`
        + `${fitted.dropped.length ? `, left out ${fitted.dropped.length} least-relevant lines` : ''})`;
    } else {
      pdf = await renderResumePdf(deps.browser, resumeHtml(profile, p.tailored_bullets));
      resumeTexPath = await putFile(`resumes/${appId}/v${v}.tex`, packetResume(profile, p.tailored_bullets));
    }
  }
  resumePath = await putFile(`resumes/${appId}/v${v}.pdf`, pdf);
  const audit = keywordAudit(a.jd_text ?? '', profile, p.tailored_bullets, { resumeText, extraTerms });
  const pages = await pageCount(pdf).catch(() => 1);
  if (pages > 1) p.warnings.push(`Resume PDF has ${pages} pages. Shorten the profile bullets and regenerate before sending.`);
  let coverPath: string | null = null;
  if (p.cover_letter) {
    const html = `<!doctype html><html><body style="font:11pt/1.45 Helvetica,Arial,sans-serif;margin:0.8in;white-space:pre-wrap">${p.cover_letter.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!))}</body></html>`;
    coverPath = await putFile(`resumes/${appId}/cover-v${v}.pdf`, await renderResumePdf(deps.browser, html));
  }

  await tx('system', async (c) => {
    await c.query(
      `insert into packets (application_id, version, fit_summary, tailored_bullets, cover_letter, answers, field_values,
         needs_input, resume_pdf_path, cover_letter_pdf_path, contacts, resume_choice, resume_tex_path, resume_zip_path)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [appId, v, p.fit_summary.join('\n'), JSON.stringify(p.tailored_bullets), p.cover_letter, p.answers, p.field_values,
       JSON.stringify([...p.needs_input, ...p.warnings.map((w) => `Warning: ${w}`)]), resumePath, coverPath, { ...p.contacts, keyword_audit: audit }, resumeNote ?? p.resume_choice, resumeTexPath, resumeZipPath]);
    await c.query(`update jobs set fit_score=$2 where id=$1`, [a.job_id, p.fit_score]);
    // A manual-application packet goes straight to review; nothing is filled or submitted for it.
    await c.query(`update applications set status = case when submitted_at is null then $2::app_status else status end,
      packet_requested = false, packet_edited_at = now() where id = $1`, [appId, a.packet_only ? 'ready_for_review' : 'packet_drafted']);
  });
  return v;
}

export async function onShortlisted(appId: string, deps: PipelineDeps) {
  await buildPacket(appId, [], deps);
  let out = await dryRun(appId, deps);
  if (out.newQuestions.length || out.unfilledRequired.length) {
    // Regenerate once with the real form questions, then dry-run again.
    await buildPacket(appId, [...out.newQuestions, ...out.unfilledRequired], deps);
    out = await dryRun(appId, deps);
  }
  return out;
}
