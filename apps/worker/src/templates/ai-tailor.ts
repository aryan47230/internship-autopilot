/**
 * Claude rewrites a resume template for one job, using only facts you already wrote.
 *
 * What Claude gets: the job, the chosen template's LaTeX (with \input files inlined), and a fact
 * bank: your other Overleaf resumes and your Profile. What it may do: pick which experiences and
 * projects to show (also ones that are only in another resume or your Profile), reorder them, reword
 * bullets toward the job, and set a truthful headline. It keeps the template's preamble and macros.
 *
 * Guard rails, checked in code: every number in the result must appear in the fact bank, the body
 * must be balanced LaTeX with no new preamble, and it must compile. Anything that fails falls back to
 * the local tailoring (reorder + trim) with a warning. Then the usual one-page fitter runs.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import type { Profile } from '@autopilot/core';
import { score, termsOf } from '../packet/onepage.ts';
import type { Files } from './project.ts';
import { skillsProblems } from './resume-bank.ts';
import { withSkill } from './resume-skill.ts';
import { bodyStart, plainText } from './tailor.ts';
import type { TailorJob } from './tailor.ts';

export const RESUME_MODEL = () => process.env.RESUME_MODEL || 'claude-opus-5-5';

export const AiResumeSchema = z.object({
  /** What goes between \begin{document} and \end{document}. */
  body: z.string(),
  /** One line on what you chose and why, per change. Shown on the Resumes page. */
  changes: z.array(z.string()),
});
export type AiResume = z.infer<typeof AiResumeSchema>;
export type ResumeModel = (system: string, user: string) => Promise<AiResume>;

/** Real model call (Claude API). Set RESUME_MODEL to use another Claude model. */
export function claudeResumeModel(client = new Anthropic()): ResumeModel {
  return async (system, user) => {
    const res = await client.beta.messages.parse({
      model: RESUME_MODEL(),
      max_tokens: 32000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high', format: betaZodOutputFormat(AiResumeSchema) },
      // If the model declines, the API reruns the request on a fallback model in the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system,
      messages: [{ role: 'user', content: user }],
    });
    if (res.stop_reason === 'refusal') throw new Error('Claude declined to rewrite this resume');
    if (res.stop_reason === 'max_tokens') throw new Error('Resume rewrite was cut off (max_tokens)');
    if (!res.parsed_output) throw new Error('Resume rewrite did not match the expected format');
    return res.parsed_output;
  };
}

export const resumeModelFromEnv = (): ResumeModel | null => (process.env.ANTHROPIC_API_KEY ? claudeResumeModel() : null);

export const RESUME_SYSTEM = `You tailor a student's LaTeX resume to one internship posting, the way a sharp career coach would.

Truth rules (these override everything else):
- Use only facts found in the FACT BANK (the template itself, the student's other resumes and profile). Never invent employers, titles, dates, projects, awards, tools, metrics or numbers.
- You may reword a bullet, merge two bullets about the same work, or shorten one, but every claim and every number must come from the fact bank. Keep numbers exactly as written.
- The headline or title line under the name (if the template has one) must describe the student truthfully, e.g. their major and focus areas that the facts support. Never give them a job title they don't hold.
- Keep the header (name, contact links) and education facts as they are.
- The fact bank may include a MASTER RESUME BANK: every claim from all of the student's past resumes, grouped by role or project, with the most detailed wording kept. Use it for technical depth on the entries you show (part numbers, libraries, protocols, instruments, counts, metrics). A role or project found only there may be shown if it proves fit better. Follow its "Note:" lines about conflicting numbers.

What to optimize:
- Read the posting: what discipline is it (hardware/EE, embedded, software, ML, robotics, QA, ...), which skills and responsibilities matter, what kind of work (lab, debugging, systems).
- Choose the experiences and projects that best prove fit for THIS role, including ones that appear only in another resume or the profile. Drop or shrink ones that don't help. Put the strongest evidence first. Awards and wins that the facts mention are strong evidence.
- Rewrite bullets to lead with the work most relevant to the posting and use the posting's vocabulary where the facts support it. Action verb first, concrete result, no filler.
- Use the posting's exact phrases in bullets wherever the facts support them (e.g. "time-series data", "digital buses (SPI, I2C)", "test procedures", "lab equipment"), and say where each was done.
- Skills section: only concrete technologies (languages, platforms and boards, buses and protocols, lab instruments, software and tools). Never list concepts or activities there (test procedures, test plans, debugging, characterization, calibration, data analysis); those belong in bullets. Every Skills item must also appear in a bullet or project line of this resume; drop any that don't. Posting's technologies first.
- Stay about the same length as the template so it still fits on one page: roughly the same number of entries and bullets, bullets one to two lines each. In each list, most relevant bullet first.

LaTeX rules:
- Return only the document body: everything between \\begin{document} and \\end{document}, exclusive. Do not include \\documentclass, \\usepackage, \\newcommand, or \\begin{document}.
- Use only the commands and environments the template already uses or defines in its preamble. Keep the same section and entry structure and formatting style.
- Escape LaTeX special characters in text (&, %, $, #, _).
- In "changes", list each meaningful choice in one short line (e.g. "Swapped CS 124 Honors for Illini EV Concept: embedded hardware matches the posting").`;

/** Inlines \input{x} / \include{x} of project .tex files, so Claude sees one document. */
export function flattenMain(files: Files, main: string): string {
  const dir = main.includes('/') ? main.slice(0, main.lastIndexOf('/') + 1) : '';
  const seen = new Set<string>([main]);
  const inline = (src: string, depth: number): string => src.replace(/^([^%\n]*?)\\(?:input|include)\s*\{([^}]+)\}/gm, (all, before, name) => {
    const n = String(name).trim().replace(/^\.\//, '');
    const hit = [n, `${n}.tex`, `${dir}${n}`, `${dir}${n}.tex`].find((c) => files.has(c));
    if (!hit || seen.has(hit) || depth > 3 || !/\.tex$/i.test(hit)) return all;
    seen.add(hit);
    return before + inline(files.get(hit)!.toString('utf8'), depth + 1);
  });
  return inline(files.get(main)!.toString('utf8'), 0);
}

export function splitDocument(src: string) {
  const b = bodyStart(src);
  const e = src.search(/\\end\s*\{document\}/);
  if (!b || e < b) throw new Error('Template has no \\begin{document} ... \\end{document}');
  return { preamble: src.slice(0, b), body: src.slice(b, e), tail: src.slice(e) };
}

/** Numbers in TeX or plain text, normalized (3,084 → 3084; 20.1% → 20.1). Years and small counts count too. */
export function numbersIn(text: string): Set<string> {
  const noDims = text.replace(/-?\d*\.?\d+\s*(?:pt|em|ex|in|cm|mm|px|bp|sp|\\(?:text|line|column|paper)width|\\baselineskip)\b/g, ' ');
  // Not plainText(): it treats % as a comment, and plain facts say "35%".
  const words = noDims.replace(/\\[a-zA-Z@]+\*?/g, ' ');
  return new Set((words.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, '').replace(/\.0+$/, '')));
}

/** Problems with Claude's body: invented numbers, unbalanced braces, preamble commands. */
export function checkBody(body: string, facts: string): string[] {
  const problems: string[] = [];
  const known = numbersIn(facts);
  const bad = [...numbersIn(body)].filter((n) => !known.has(n));
  if (bad.length) problems.push(`numbers not in your resumes or profile: ${bad.slice(0, 8).join(', ')}`);
  let d = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\') { i++; continue; }
    if (c === '%') { const nl = body.indexOf('\n', i); if (nl < 0) break; i = nl; continue; }
    if (c === '{') d++; else if (c === '}' && --d < 0) break;
  }
  if (d !== 0) problems.push('unbalanced braces');
  if (/\\(documentclass|usepackage|begin\s*\{document\}|end\s*\{document\})/.test(body)) problems.push('preamble commands in the body');
  if (plainText(body).length < 200) problems.push('body is nearly empty');
  return problems;
}

/** Your Profile as plain facts for the fact bank. */
export function profileFacts(p: Profile | null | undefined): string {
  if (!p) return '';
  const L: string[] = [];
  for (const e of p.education ?? []) L.push(`Education: ${e.school}, ${e.degree} ${e.major}${e.minor ? `, minor ${e.minor}` : ''}, ${e.grad_month} ${e.grad_year}${e.gpa ? `, GPA ${e.gpa}` : ''}${e.coursework?.length ? `. Coursework: ${e.coursework.join(', ')}` : ''}`);
  for (const x of p.experience ?? []) L.push(`Experience: ${x.title}, ${x.org}${x.location ? `, ${x.location}` : ''} (${x.start} - ${x.end})`, ...x.bullets.map((b) => `  - ${b}`));
  for (const x of p.projects ?? []) L.push(`Project: ${x.name}${x.tech?.length ? ` (${x.tech.join(', ')})` : ''}`, ...x.bullets.map((b) => `  - ${b}`));
  const s = p.skills;
  if (s) L.push(`Skills: ${[...(s.languages ?? []), ...(s.frameworks ?? []), ...(s.tools ?? []), ...(s.groups ?? []).flatMap((g) => g.items)].join(', ')}`);
  return L.join('\n');
}

export interface TemplateText { id: string; name: string; text: string; isDefault?: boolean }

/**
 * Picks the template that best matches the job: shared skills and words between the posting and
 * each resume's text (title counted twice). Ties go to your default template.
 */
export function pickTemplate<T extends TemplateText>(templates: T[], job: TailorJob, vocab: string[] = []): T | null {
  if (!templates.length) return null;
  const jobTerms = termsOf(`${job.role} ${job.role} ${job.jd_text ?? ''}`, vocab);
  const scored = templates.map((t) => ({ t, s: score(plainText(t.text), jobTerms, vocab) / Math.sqrt(Math.max(50, plainText(t.text).split(' ').length)) + (t.isDefault ? 0.01 : 0) }));
  return scored.sort((a, b) => b.s - a.s)[0].t;
}

export interface AiTailored { files: Files; main: string; changes: string[] }

export interface ResumePrompt { user: string; facts: string; preamble: string; tail: string }

/** The request Claude gets (API or chat) and the fact bank its answer is checked against. */
export function resumePrompt(template: Files, main: string, job: TailorJob, opts: {
  otherResumes?: { name: string; text: string }[]; profile?: Profile | null;
  /** Matching claims from the master resume bank (bankFacts), if you have one. */
  bank?: string;
} = {}): ResumePrompt {
  const flat = flattenMain(template, main);
  const { preamble, body, tail } = splitDocument(flat);
  const others = (opts.otherResumes ?? []).filter((o) => o.text.trim());
  const facts = [body, ...others.map((o) => o.text), profileFacts(opts.profile), opts.bank ?? ''].join('\n');
  const user = [
    `POSTING\nCompany: ${job.company}\nRole: ${job.role}\n\n${(job.jd_text ?? '(no description: use the title)').slice(0, 20000)}`,
    `TEMPLATE PREAMBLE (for reference: the commands you may use)\n${preamble.slice(0, 15000)}`,
    `TEMPLATE BODY (rewrite this)\n${body}`,
    'FACT BANK',
    ...others.map((o) => `--- Another resume of theirs: ${o.name} ---\n${o.text.slice(0, 15000)}`),
    `--- Profile ---\n${profileFacts(opts.profile) || '(empty)'}`,
    ...(opts.bank?.trim() ? [`--- MASTER RESUME BANK (claims from all past resumes that match this posting) ---\n${opts.bank}`] : []),
  ].join('\n\n');
  return { user, facts, preamble, tail };
}

/** Checks Claude's answer and puts it into a copy of the template. Throws when it can't be trusted. */
export function applyAiBody(template: Files, main: string, prompt: ResumePrompt, out: AiResume): AiTailored {
  const problems = checkBody(out.body, prompt.facts);
  if (problems.length) throw new Error(`Claude's rewrite was not used (${problems.join('; ')})`);
  const files: Files = new Map(template);
  files.set(main, Buffer.from(`${prompt.preamble}\n${out.body.trim()}\n${prompt.tail}`, 'utf8'));
  return { files, main, changes: out.changes.slice(0, 12) };
}

/**
 * Asks Claude for a tailored body, checks it, and returns the template's files with the new main
 * file (\input files inlined). Throws when the result can't be trusted; the caller falls back.
 */
export async function aiTailor(template: Files, main: string, job: TailorJob, opts: {
  model: ResumeModel; otherResumes?: { name: string; text: string }[]; profile?: Profile | null; bank?: string;
  /** Writing rules from your tailored-resume skill (resume-skill.ts). */
  skill?: string;
}): Promise<AiTailored> {
  const prompt = resumePrompt(template, main, job, opts);
  const system = withSkill(RESUME_SYSTEM, opts.skill);
  let out = await opts.model(system, prompt.user);
  // Skills problems only ask for one more try; the number and LaTeX checks are the hard gate.
  const problems = [...checkBody(out.body, prompt.facts), ...skillsProblems(out.body)];
  if (problems.length) {
    out = await opts.model(system, `${prompt.user}\n\nYOUR PREVIOUS ANSWER HAD PROBLEMS: ${problems.join('; ')}. `
      + 'Fix them: use only facts and numbers from the fact bank, list only technologies used in your bullets under Skills, and return only a balanced document body.');
  }
  return applyAiBody(template, main, prompt, out);
}

// ---------------------------------------------------------------------------------------------
// $0 mode: you paste a prompt into Claude chat (claude.ai, free or Pro) and paste the reply back.

/**
 * How Claude is used for resumes. RESUME_AI=api (Claude API, costs money), chat (copy a prompt into
 * claude.ai and paste the reply back: $0), off (local reorder and trim only).
 * Default: api when ANTHROPIC_API_KEY is set, chat otherwise.
 */
export function resumeAiMode(): 'api' | 'chat' | 'off' {
  const m = (process.env.RESUME_AI ?? '').trim().toLowerCase();
  if (m === 'api' || m === 'chat' || m === 'off') return m === 'api' && !process.env.ANTHROPIC_API_KEY ? 'chat' : m;
  return process.env.ANTHROPIC_API_KEY ? 'api' : 'chat';
}

const CHAT_FORMAT = `HOW TO ANSWER (this is pasted back into an app that checks it, so follow it exactly)
1. One code block that starts with \`\`\`latex and contains ONLY the new document body (what goes between \\begin{document} and \\end{document}).
2. After the code block, a line "Changes:" followed by one "- " line per meaningful choice.
Nothing else: no full document, no explanations before the code block.`;

/** The whole text to paste into a Claude chat. */
export function chatPrompt(p: ResumePrompt, skill?: string): string {
  return `${withSkill(RESUME_SYSTEM, skill)}\n\n${CHAT_FORMAT}\n\n==========\n\n${p.user}\n\n==========\n\n${CHAT_FORMAT}\n`;
}

/**
 * Reads what you pasted back from Claude chat: a \`\`\`latex block (or a whole document, or JSON
 * {body, changes}) plus "Changes:" lines.
 */
export function parseChatReply(reply: string): AiResume {
  const text = reply.replace(/\r\n/g, '\n').trim();
  if (!text) throw new Error('The pasted reply is empty');
  if (text.startsWith('{')) {
    try { const j = AiResumeSchema.parse(JSON.parse(text)); return { body: bodyOnly(j.body), changes: j.changes }; } catch { /* not JSON */ }
  }
  const blocks = [...text.matchAll(/```[ \t]*([a-zA-Z]*)[^\n]*\n([\s\S]*?)\n?```/g)];
  const block = blocks.find((m) => /^(latex|tex)$/i.test(m[1])) ?? blocks.sort((a, b) => b[2].length - a[2].length)[0];
  let body = block ? block[2] : text;
  if (!block && !/\\(section|begin|item|textbf|resume)/.test(body)) throw new Error('No LaTeX found in the pasted reply. Copy Claude\'s whole answer, including the code block.');
  body = bodyOnly(body);
  const after = block ? text.slice(text.indexOf(block[0]) + block[0].length) : '';
  const changes = (/changes\s*:?\s*\n([\s\S]*)/i.exec(after)?.[1] ?? after)
    .split('\n').map((l) => /^\s*(?:[-*•]|\d+[.)])\s+(.+)/.exec(l)?.[1]?.replace(/\*\*/g, '').trim()).filter((l): l is string => !!l);
  return { body, changes };
}

/** If Claude sent a whole document anyway, keep only the body. */
function bodyOnly(src: string): string {
  const b = /\\begin\s*\{document\}/.exec(src);
  if (!b) return src;
  const e = src.search(/\\end\s*\{document\}/);
  return src.slice(b.index + b[0].length, e > b.index ? e : undefined);
}
