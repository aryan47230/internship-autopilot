/**
 * Your tailored-resume skill (the SKILL.md you use with Claude) as extra rules for the resume AI.
 *
 * Save a copy at STORAGE_DIR/resume-bank/tailored-resume-SKILL.md (or point RESUME_SKILL_PATH at it).
 * The app reads it on every resume, so editing the skill changes how resumes are written. Only the
 * parts about writing go to the model: "Golden rules", your "standing facts" (real titles, dates,
 * what never to use) and "Write the content" (bullet formula, verbs, numbers, Skills). The LaTeX
 * template and the workflow steps stay out, to keep the prompt short enough for small local models.
 * No file means no change.
 */
import { existsSync, readFileSync } from 'node:fs';
import { absPath } from '../storage.ts';

export const resumeSkillPath = () => process.env.RESUME_SKILL_PATH || absPath('resume-bank/tailored-resume-SKILL.md');

const KEEP = /golden rules|standing facts|write the content|bullet|numbers|metrics|skills|titles?\b|verb/i;

/** The writing rules from a SKILL.md, at most maxChars. */
export function skillRules(md: string, maxChars = 14000): string {
  const text = md.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/```[\s\S]*?```/g, '').replace(/\r\n/g, '\n');
  const sections: { head: string; body: string[] }[] = [];
  for (const line of text.split('\n')) {
    if (/^#{1,4}\s/.test(line)) sections.push({ head: line, body: [] });
    else if (sections.length) sections[sections.length - 1].body.push(line);
  }
  const kept = sections.filter((s) => /^#{2,4}\s/.test(s.head) && KEEP.test(s.head))
    .map((s) => `${s.head.replace(/^#+\s*/, '').toUpperCase()}\n${s.body.join('\n').replace(/\n{3,}/g, '\n\n').trim()}`);
  let out = '';
  for (const k of kept) { if (out.length + k.length + 2 > maxChars) break; out += `${out ? '\n\n' : ''}${k}`; }
  return out;
}

/** The skill's writing rules from the file, or '' when there is none. */
export function loadResumeSkill(path = resumeSkillPath()): string {
  try { return existsSync(path) ? skillRules(readFileSync(path, 'utf8')) : ''; } catch { return ''; }
}

/** A system prompt with the skill's rules appended. */
export function withSkill(system: string, rules?: string | null): string {
  if (!rules?.trim()) return system;
  return `${system}\n\nTHE STUDENT'S OWN RESUME RULES AND STANDING FACTS (from their tailored-resume skill). Follow them when you choose and write bullets. The truth rules above still win: a bullet may only state what its cited evidence says.\n${rules}`;
}
