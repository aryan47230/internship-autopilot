/**
 * Resume templates from Overleaf (Resumes page).
 *  - runPendingTemplates: reads uploaded Overleaf ZIPs and clones Git-linked projects (read-only)
 *    into STORAGE_DIR/templates/<id>/.
 *  - runPendingBuilds: "Tailor resume" on a job → duplicate the template, tailor it, compile the PDF,
 *    and save an Overleaf ZIP you can open as a NEW Overleaf project.
 * Your Overleaf projects themselves are never changed.
 */
import { rm } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { db, type Profile } from '@autopilot/core';
import { absPath, putFile } from '../storage.ts';
import {
  cloneOverleaf, compileWithPages, findMainFile, pickEngine, readDir, readProjectZip, writeDir, zipFiles, type Files,
} from './project.ts';
import {
  aiTailor, applyAiBody, chatPrompt, flattenMain, parseChatReply, pickTemplate, resumeAiMode, resumeModelFromEnv, resumePrompt, type ResumeModel,
} from './ai-tailor.ts';
import { freeTailor } from './free-tailor.ts';
import { aiConfig, FREE_PROVIDERS, jsonModelFor, providerName, providerProblem, type AiConfig, type JsonModel } from './llm.ts';
import { addToBank, bankFactsFor, loadResumeBank } from './resume-bank.ts';
import { loadResumeSkill } from './resume-skill.ts';
import { fitOnePage, planTailoring, renderTailored, type TailorJob, type TailorPlan } from './tailor.ts';

const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

/** .tex files the main file pulls in with \input / \include / \subfile (one level deep is enough for resumes). */
function includedTex(files: Files, main: string): string[] {
  const src = files.get(main)!.toString('utf8');
  const dir = main.includes('/') ? main.slice(0, main.lastIndexOf('/') + 1) : '';
  const out = new Set<string>([main]);
  for (const m of src.matchAll(/^[^%\n]*?\\(?:input|include|subfile)\s*\{([^}]+)\}/gm)) {
    const name = m[1].trim().replace(/^\.\//, '');
    for (const cand of [name, `${name}.tex`, `${dir}${name}`, `${dir}${name}.tex`]) if (files.has(cand)) { out.add(cand); break; }
  }
  return [...out].filter((f) => /\.tex$/i.test(f));
}

export interface TailoredProject {
  files: Files; main: string; pdf: Buffer; zip: Buffer; tex: string;
  bullets: number; reordered: number; rewritten: number; dropped: number; compiles: number; warnings: string[];
}

/**
 * Duplicates the template's files, tailors every included .tex to the job and fits one page.
 * `compile` is injectable for tests.
 */
export async function tailorProject(template: Files, main: string, job: TailorJob,
  opts: { profile?: Profile | null; rewrites?: { original: string; tailored: string }[]; keepOrder?: boolean;
    compile?: (files: Files, main: string) => Promise<{ pdf: Buffer; pages: number }> } = {}): Promise<TailoredProject> {
  const p = opts.profile;
  const vocab = p ? [...(p.skills?.languages ?? []), ...(p.skills?.frameworks ?? []), ...(p.skills?.tools ?? []),
    ...(p.skills?.groups ?? []).flatMap((g) => g.items)] : [];
  const plans: { file: string; src: string; plan: TailorPlan }[] = includedTex(template, main).map((file) => {
    const src = template.get(file)!.toString('utf8');
    return { file, src, plan: planTailoring(src, job, { file, vocab, rewrites: opts.rewrites, keepOrder: opts.keepOrder }) };
  });
  const ranks = new Map(plans.flatMap((x) => [...x.plan.ranks]));
  const optional = [...ranks.keys()].sort((a, b) => ranks.get(a)! - ranks.get(b)!);
  const header = `% Tailored to ${job.company.replace(/[\r\n]/g, ' ')}: ${job.role.replace(/[\r\n]/g, ' ')} by Internship Autopilot.\n`
    + '% A copy of your template; your original Overleaf project was not changed.\n';
  const render = (drop: Set<string>): Files => {
    const files: Files = new Map(template); // the duplicate
    for (const x of plans) {
      let out = renderTailored(x.src, x.plan, drop);
      if (x.file === main) out = header + out;
      files.set(x.file, Buffer.from(out, 'utf8'));
    }
    return files;
  };
  const compile = opts.compile ?? compileWithPages;
  const fit = await fitOnePage(optional, render, (files) => compile(files, main));
  const bullets = plans.reduce((a, x) => a + x.plan.groups.reduce((b, g) => b + g.bullets.filter((u) => u.tailorable).length, 0), 0);
  const reordered = plans.reduce((a, x) => a + x.plan.order.filter((o, i) => o.some((b, k) => b !== x.plan.groups[i].bullets[k])).length, 0);
  const rewritten = plans.reduce((a, x) => a + x.plan.rewrite.size, 0);
  const warnings = [...fit.warnings];
  if (!bullets) warnings.push('No bullets under Experience or Projects headings were found, so the template was compiled as it is.');
  return {
    files: fit.out, main, pdf: fit.pdf, zip: zipFiles(fit.out), tex: fit.out.get(main)!.toString('utf8'),
    bullets, reordered, rewritten, dropped: fit.dropped.length, compiles: fit.compiles, warnings,
  };
}

export function tailorNote(name: string, t: TailoredProject & { ai?: boolean; chat?: boolean; provider?: string }) {
  const fit = t.dropped ? `, left out ${t.dropped} bullet(s) to fit one page` : '';
  if (t.chat) return `Claude chat's rewrite of your Overleaf resume "${name}", checked against your own resumes and profile${fit}`;
  if (t.ai && t.provider && t.provider !== 'Claude') return `${t.provider} tailored your Overleaf resume "${name}" to this job (free); every bullet was checked against your own resumes and master resume bank${fit}`;
  if (t.ai) return `Claude tailored your Overleaf resume "${name}" to this job using only your own resumes and profile${fit}`;
  return `Your Overleaf resume "${name}": ${t.reordered} list(s) reordered for the job`
    + `${t.rewritten ? `, ${t.rewritten} bullet(s) rewritten` : ''}`
    + `${t.dropped ? `, left out ${t.dropped} least-relevant bullet(s) to fit one page` : ', nothing left out'}`;
}

export async function loadTemplate(t: { dir: string }): Promise<Files> {
  return readDir(absPath(t.dir));
}

export interface ReadyTemplate { id: string; name: string; main_file: string; dir: string; files: Files; text: string; isDefault: boolean }

/** Every ready template with its text (\input files inlined), for picking one and as facts for Claude. */
export async function readyTemplates() {
  const { rows } = await db().query(`select * from resume_templates where status = 'ready' order by is_default desc, created_at`);
  const out: ReadyTemplate[] = [];
  for (const t of rows) {
    try {
      const files = await loadTemplate(t);
      out.push({ id: t.id, name: t.name, main_file: t.main_file, dir: t.dir, files, text: flattenMain(files, t.main_file), isDefault: !!t.is_default });
    } catch (e: any) { log('template unreadable', t.id, e?.message); }
  }
  return out;
}

/** The template that best matches the job (or the one you picked), or null with no templates. */
export async function chooseTemplate(job: TailorJob, profile?: Profile | null, templateId?: string | null) {
  const all = await readyTemplates();
  const vocab = profile ? [...(profile.skills?.languages ?? []), ...(profile.skills?.frameworks ?? []), ...(profile.skills?.tools ?? []),
    ...(profile.skills?.groups ?? []).flatMap((g) => g.items)] : [];
  const chosen = (templateId && all.find((t) => t.id === templateId)) || pickTemplate(all, job, vocab);
  return chosen ? { chosen, others: all.filter((t) => t !== chosen) } : null;
}

/** The resume AI picked in Settings (settings.resume_ai), else .env. */
export async function loadAiConfig(): Promise<AiConfig> {
  const row = await db().query(`select resume_ai from settings limit 1`).then((r) => r.rows[0]).catch(() => null);
  return aiConfig(row?.resume_ai ?? null);
}

/**
 * Tailors a template to a job. With a free model (Ollama, Groq, Gemini picked in Settings), the
 * structured pipeline in free-tailor.ts rewrites the bullets from your evidence. With ANTHROPIC_API_KEY, Claude rewrites it from your own resumes and
 * profile (checked, then fitted to one page); without a key, or if that fails, the local tailoring
 * reorders and trims your bullets.
 */
export async function tailorForJob(c: NonNullable<Awaited<ReturnType<typeof chooseTemplate>>>, job: TailorJob, opts: {
  profile?: Profile | null; rewrites?: { original: string; tailored: string }[];
  compile?: (files: Files, main: string) => Promise<{ pdf: Buffer; pages: number }>; model?: ResumeModel | null;
  /** A free JSON model (tests); otherwise from the config. */
  json?: JsonModel | null; ai?: AiConfig;
}): Promise<TailoredProject & { ai: boolean; changes: string[]; provider?: string }> {
  const { chosen, others } = c;
  const explicit = opts.model !== undefined || opts.json !== undefined;
  const cfg = opts.ai ?? (explicit ? null : await loadAiConfig());
  const json = opts.json !== undefined ? opts.json : cfg ? jsonModelFor(cfg) : null;
  const model = opts.model !== undefined ? opts.model : (cfg?.provider === 'claude' ? resumeModelFromEnv() : null);
  const fallbackWarnings: string[] = [];
  const free = cfg && FREE_PROVIDERS.includes(cfg.provider) ? providerName(cfg) : opts.json ? 'Free model' : null;
  if (json) {
    try {
      const t0 = Date.now();
      const ai = await freeTailor(chosen.files, chosen.main_file, job,
        { json, bank: loadResumeBank(), skill: loadResumeSkill(), profile: opts.profile, otherResumes: others.map((o) => ({ name: o.name, text: o.text })) });
      const t1 = Date.now();
      const t = await tailorProject(ai.files, chosen.main_file, job, { profile: opts.profile, keepOrder: true, compile: opts.compile });
      // The checked rewrites go back into the master resume bank as new wordings of their claims.
      if (opts.json === undefined) {
        try {
          const n = addToBank(ai.bankUpdates, `Internship Autopilot: ${job.company} - ${job.role} (${new Date().toISOString().slice(0, 10)})`);
          if (n) ai.changes.push(`Added ${n} new bullet wording${n === 1 ? '' : 's'} to your master resume bank`);
        } catch (e: any) { log('resume bank update failed', e?.message); }
      }
      log(`resume: ${free} ${((t1 - t0) / 1000).toFixed(1)} s, fit and compile ${((Date.now() - t1) / 1000).toFixed(1)} s (${t.compiles} compile${t.compiles === 1 ? '' : 's'})`);
      return { ...t, ai: true, changes: ai.changes, provider: free ?? 'Free model' };
    } catch (e: any) {
      log('free resume model failed, using local tailoring', e?.message);
      fallbackWarnings.push(`${free ?? 'The free model'}'s version wasn't used (${String(e?.message ?? e).slice(0, 240)}). This one only reorders and trims your template.`);
    }
  } else if (cfg && FREE_PROVIDERS.includes(cfg.provider)) {
    fallbackWarnings.push(`${providerProblem(cfg) ?? `${providerName(cfg)} isn't set up`}. This one only reorders and trims your template.`);
  }
  if (model && !json) {
    try {
      const ai = await aiTailor(chosen.files, chosen.main_file, job,
        { model, profile: opts.profile, otherResumes: others.map((o) => ({ name: o.name, text: o.text })), bank: bankFactsFor(job), skill: loadResumeSkill() });
      const t = await tailorProject(ai.files, chosen.main_file, job, { profile: opts.profile, keepOrder: true, compile: opts.compile });
      return { ...t, ai: true, changes: ai.changes };
    } catch (e: any) {
      log('AI resume failed, using local tailoring', e?.message);
      fallbackWarnings.push(`Claude's version wasn't used (${String(e?.message ?? e).slice(0, 200)}). This one only reorders and trims your template.`);
    }
  } else if (!json && (cfg ? cfg.provider === 'off' : resumeAiMode() === 'off')) fallbackWarnings.push('Claude is off (RESUME_AI=off), so the app only reorders and trims your template.');
  const t = await tailorProject(chosen.files, chosen.main_file, job, { profile: opts.profile, rewrites: opts.rewrites, compile: opts.compile });
  return { ...t, warnings: [...fallbackWarnings, ...t.warnings], ai: false, changes: [] };
}

export async function runPendingTemplates(): Promise<number> {
  const { rows } = await db().query(`select * from resume_templates where status = 'pending' order by created_at limit 5`);
  for (const t of rows) {
    try {
      let files: Files;
      if (t.source === 'zip') files = readProjectZip(await readFile(absPath(t.upload_path)));
      else {
        const token = t.git_token || process.env.OVERLEAF_GIT_TOKEN;
        if (!token) throw new Error('Add an Overleaf Git token (Resumes page, or OVERLEAF_GIT_TOKEN in .env)');
        files = await cloneOverleaf(t.overleaf_project_id, token);
      }
      const main = findMainFile(files);
      const src = files.get(main)!.toString('utf8');
      const dir = `templates/${t.id}`;
      await rm(absPath(dir), { recursive: true, force: true });
      await writeDir(absPath(dir), files);
      const bullets = includedTex(files, main).reduce((a, f) => a + planTailoring(files.get(f)!.toString('utf8'), { company: '', role: '' }, { file: f })
        .groups.reduce((b, g) => b + g.bullets.filter((u) => u.tailorable).length, 0), 0);
      const title = /\\(?:name|author)\s*\{([^}]{2,80})\}/.exec(src)?.[1];
      await db().query(
        `update resume_templates set status = 'ready', error = null, dir = $2, main_file = $3, engine = $4, bullets = $5,
           git_token = null, upload_path = null, name = case when name = '' then $6 else name end,
           is_default = not exists (select 1 from resume_templates where is_default and id <> $1), updated_at = now()
         where id = $1`, [t.id, dir, main, pickEngine(src), bullets, title ?? main]);
      if (t.upload_path) await rm(absPath(t.upload_path), { force: true });
      log('template ready', t.id, main, `${files.size} files`, `${bullets} bullets`);
    } catch (e: any) {
      await db().query(`update resume_templates set status = 'failed', error = $2, git_token = null, updated_at = now() where id = $1`,
        [t.id, String(e?.message ?? e).slice(0, 500)]);
    }
  }
  return rows.length;
}

export async function runPendingBuilds(compile?: (files: Files, main: string) => Promise<{ pdf: Buffer; pages: number }>,
  model?: ResumeModel | null): Promise<number> {
  const { rows } = await db().query(
    `select b.id, b.job_id, b.template_id, b.auto_template, b.pasted_reply, b.prompt_path, j.company, j.role, j.jd_text
       from resume_builds b join jobs j on j.id = b.job_id
      where b.status = 'queued' order by b.created_at limit 3`);
  if (!rows.length) return 0;
  const { rows: [prof] } = await db().query(`select data from profile order by updated_at desc limit 1`);
  const cfg = model === undefined ? await loadAiConfig() : null;
  for (const b of rows) {
    try {
      if (!b.auto_template && !b.template_id) throw new Error('Template is missing or was removed');
      const c = await chooseTemplate(b, prof?.data, b.auto_template ? null : b.template_id);
      if (!c || (!b.auto_template && c.chosen.id !== b.template_id)) throw new Error('Template is missing or not ready');
      // AI rewrites of your Profile bullets from this job's latest packet, if there is one (local tailoring only).
      const { rows: [pk] } = await db().query(
        `select p.tailored_bullets from packets p join applications a on a.id = p.application_id
          where a.job_id = $1 order by p.created_at desc limit 1`, [b.job_id]).catch(() => ({ rows: [] as any[] }));
      const others = c.others.map((o) => ({ name: o.name, text: o.text }));
      const base = `resumes/builds/${b.id}`;
      let t: TailoredProject & { ai: boolean; chat?: boolean; changes: string[]; provider?: string };
      let promptPath: string | null = b.prompt_path ?? null;
      if (b.pasted_reply) {
        // You pasted Claude chat's answer: same checks as the API path, no fallback (you see what was wrong).
        const prompt = resumePrompt(c.chosen.files, c.chosen.main_file, b, { profile: prof?.data, otherResumes: others, bank: bankFactsFor(b) });
        let ai;
        try { ai = applyAiBody(c.chosen.files, c.chosen.main_file, prompt, parseChatReply(b.pasted_reply)); } catch (e: any) {
          throw new Error(`${String(e?.message ?? e).replace(/^Claude's rewrite was not used/, "Claude's reply wasn't used")}. `
            + 'Tell Claude what was wrong in the same chat ("only use numbers from the fact bank"), then paste its new answer.');
        }
        t = { ...await tailorProject(ai.files, c.chosen.main_file, b, { profile: prof?.data ?? null, keepOrder: true, compile }), ai: true, chat: true, changes: ai.changes };
      } else {
        // AI rewrites of your Profile bullets from this job's latest packet, if there is one (local tailoring only).
        const { rows: [pk] } = await db().query(
          `select p.tailored_bullets from packets p join applications a on a.id = p.application_id
            where a.job_id = $1 order by p.created_at desc limit 1`, [b.job_id]).catch(() => ({ rows: [] as any[] }));
        t = await tailorForJob(c, b, { profile: prof?.data ?? null, rewrites: pk?.tailored_bullets ?? [], compile,
          ...(model === undefined ? { ai: cfg! } : { model }) });
        // $0 mode: a prompt you can paste into Claude chat for the smart version.
        if (!t.ai && (cfg ? cfg.provider === 'chat' : resumeAiMode() === 'chat')) {
          const prompt = resumePrompt(c.chosen.files, c.chosen.main_file, b, { profile: prof?.data, otherResumes: others, bank: bankFactsFor(b) });
          promptPath = await putFile(`${base}/claude-prompt.txt`, Buffer.from(chatPrompt(prompt, loadResumeSkill()), 'utf8'));
        }
      }
      await db().query(
        `update resume_builds set status = 'done', template_id = $7, pdf_path = $2, tex_path = $3, zip_path = $4, note = $5, warnings = $6,
           changes = $8, prompt_path = $9, finished_at = now() where id = $1`,
        [b.id, await putFile(`${base}/resume.pdf`, t.pdf), await putFile(`${base}/${c.chosen.main_file.split('/').pop()}`, t.tex),
         await putFile(`${base}/overleaf.zip`, t.zip), tailorNote(c.chosen.name, t), JSON.stringify(t.warnings), c.chosen.id,
         JSON.stringify(t.changes), promptPath]);
      log('resume built', b.id, b.company, b.role, c.chosen.name, t.chat ? '(Claude chat)' : t.ai ? `(${t.provider ?? 'Claude'})` : '(local)');
    } catch (e: any) {
      await db().query(`update resume_builds set status = 'failed', error = $2, finished_at = now() where id = $1`, [b.id, String(e?.message ?? e).slice(0, 800)]);
    }
  }
  return rows.length;
}
