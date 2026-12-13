/**
 * Master resume bank: every role and project from all of your past resumes, merged into one JSON
 * file (STORAGE_DIR/resume-bank/master_resume_bank.json, or RESUME_BANK_PATH). Each entry is one
 * real role or project; each claim is one accomplishment, merged across resume versions.
 *
 * Claude's resume rewrite gets the claims that best match the posting as extra facts, so it can add
 * technical depth (part numbers, tools, protocols, metrics) that newer resumes dropped. Numbers in
 * those claims count as known facts for the "no invented numbers" check, like any other resume.
 * No bank file means no change: the rewrite works from your templates and Profile as before.
 */
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { absPath } from '../storage.ts';
import { plainText, type TailorJob } from './tailor.ts';

export interface BankClaim { best: string; most_detailed?: string | null; n_resumes?: number; tools?: string[] }
export interface BankEntry { id: string; name: string; kind?: string; portfolio?: string | null; notes?: string[]; claims: BankClaim[] }
export interface ResumeBank { entries: BankEntry[] }

export const resumeBankPath = () => process.env.RESUME_BANK_PATH || absPath('resume-bank/master_resume_bank.json');

/** The bank, or null when there is no file or it isn't a bank. */
export function loadResumeBank(path = resumeBankPath()): ResumeBank | null {
  if (!existsSync(path)) return null;
  try {
    const bank = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(bank?.entries) ? bank : null;
  } catch { return null; }
}

const STOP = new Set(('a an and are as at be by for from has have in into is it its of on or our that the their this to '
  + 'we will with you your who what work working team teams ability experience strong using use used').split(' '));
const words = (s: string) => (s.toLowerCase().match(/[a-z0-9][a-z0-9+#.\-]*/g) ?? [])
  .map((w) => w.replace(/[.\-]+$/, '')).filter((w) => w.length > 1 && !STOP.has(w));

/** The posting without its benefits, pay and EEO boilerplate, which would match unrelated claims. */
export function jobText(jd: string): string {
  const cut = /^\s*(?:compensation|benefits|hourly pay|salary|pay range|perks|equal (?:employment )?opportunity|eeo\b|why (?:work|join)|why [a-z0-9 ]{2,30}\?|our benefits)/im.exec(jd);
  return cut ? jd.slice(0, cut.index) : jd;
}

/** Old LaTeX exports leave macro names behind ("... 30% resumeItems 2pt"); drop them. */
const clean = (s: string) => s.replace(/\s*\bresumeItems?\b.*$/, '').replace(/\s+/g, ' ').trim();
const claimText = (c: BankClaim) => clean(c.most_detailed || c.best);

/**
 * The bank's claims that best match the job, grouped by role or project, as plain text of at most
 * maxChars. Ranking: posting words found in the claim (rarer words count more), plus a small bonus
 * for claims you reused across many resumes.
 */
export function bankFacts(bank: ResumeBank | null, job: TailorJob, maxChars = 18000): string {
  if (!bank) return '';
  const jd = jobText(job.jd_text ?? '');
  const jobWords = new Set(words(`${job.role} ${jd}`));
  const jdLower = ` ${job.role} ${jd} `.toLowerCase();
  const all = bank.entries.filter((e) => e.id !== 'unassigned')
    .flatMap((e) => e.claims.map((c) => ({ e, c, text: claimText(c), w: new Set(words(`${claimText(c)} ${(c.tools ?? []).join(' ')}`)) })))
    .filter((x) => x.text.length > 20);
  if (!all.length) return '';
  const df = new Map<string, number>();
  for (const x of all) for (const w of x.w) df.set(w, (df.get(w) ?? 0) + 1);
  const avgLen = all.reduce((n, x) => n + x.w.size, 0) / all.length;
  const own = all.map((x) => {
    let s = 0;
    for (const w of x.w) if (jobWords.has(w)) s += Math.log(1 + all.length / df.get(w)!);
    // Tools named in the posting are the strongest signal (STM32, Python, oscilloscope, I2C, ...).
    for (const t of x.c.tools ?? []) if (t.length > 1 && jdLower.includes(t.toLowerCase())) s += 3;
    if (x.e.kind === 'other') s *= 0.5;
    // Long, wordy claims match many generic words; scale like BM25 length normalization.
    s /= Math.sqrt(Math.max(1, x.w.size / avgLen));
    return { ...x, s };
  });
  // A relevant role lends weight to all of its claims, so its technical details come along
  // even when they share no words with the posting (e.g. "Codec2 with CMake" for an audio job).
  // A role's relevance is the mean of its 3 best-matching claims, so long lists don't win by size.
  const entryScore = new Map<BankEntry, number>();
  for (const e of new Set(own.map((x) => x.e))) {
    const top = own.filter((x) => x.e === e).map((x) => x.s).sort((a, b) => b - a).slice(0, 3);
    entryScore.set(e, top.reduce((a, b) => a + b, 0) / 3);
  }
  const best = Math.max(...entryScore.values());
  if (best <= 0) return '';
  const scored = own
    .filter((x) => x.s > 0 || entryScore.get(x.e)! >= 0.5 * best)
    .map((x) => ({ ...x, s: x.s + 0.5 * entryScore.get(x.e)! + 0.3 * Math.log(1 + (x.c.n_resumes ?? 1)) }))
    .sort((a, b) => b.s - a.s);

  const picked = new Map<BankEntry, { lines: string[]; s: number }>();
  let used = 0;
  for (const x of scored) {
    const line = `  - ${x.text}`;
    const head = picked.has(x.e) ? 0 : x.e.name.length + 60 + (x.e.notes ?? []).join(' ').length;
    if (used + line.length + head > maxChars) continue;
    const g = picked.get(x.e) ?? { lines: [], s: 0 };
    g.lines.push(line); g.s += x.s; picked.set(x.e, g); used += line.length + head;
  }
  return [...picked.entries()].sort((a, b) => entryScore.get(b[0])! - entryScore.get(a[0])!).map(([e, g]) => [
    `${e.name}${e.portfolio ? ` (portfolio: ${e.portfolio})` : ''}`,
    ...(e.notes ?? []).map((n) => `  Note: ${n}`),
    ...g.lines,
  ].join('\n')).join('\n\n');
}

/** Bank facts for a job, read from the bank file (empty when there is none). */
export const bankFactsFor = (job: TailorJob, maxChars?: number) => bankFacts(loadResumeBank(), job, maxChars);

/** Removes each \begin{env} together with the {...} and [...] arguments right after it (nested braces ok). */
function dropEnvArgs(s: string): string {
  let out = '';
  let i = 0;
  for (let m: RegExpExecArray | null; (m = /\\begin\s*\{[^}]*\}/g.exec(s.slice(i))); ) {
    out += `${s.slice(i, i + m.index)} , `;
    let j = i + m.index + m[0].length;
    while (j < s.length) {
      while (s[j] === ' ') j++;
      const open = s[j];
      if (open !== '{' && open !== '[') break;
      const close = open === '{' ? '}' : ']';
      let depth = 0;
      for (; j < s.length; j++) {
        if (s[j] === '\\') { j++; continue; }
        if (s[j] === open) depth++;
        else if (s[j] === close && --depth === 0) { j++; break; }
      }
    }
    i = j;
  }
  return out + s.slice(i);
}

const CONCEPTS =/\b(test (?:procedures|plans|automation|scripts?)|automated test(?:ing| scripts?)?|debugging|characteri[sz]ation|calibration|data analysis|problem[- ]solving|communication|teamwork|leadership|time[- ]series data|visualization)\b/gi;

/**
 * Problems with a resume's Skills section: concepts or activities instead of technologies, and
 * items that no bullet or project line mentions. Used to ask Claude for one more try.
 */
export function skillsProblems(body: string): string[] {
  const m = /\\section\*?\s*\{[^}]*skills[^}]*\}([\s\S]*?)(?=\\section|$)/i.exec(body);
  if (!m) return [];
  // Row labels ("\textbf{Languages}" or "Languages:") are not skills.
  // Table plumbing (\begin{tabularx}{\linewidth}{@{}l X@{}}, \end{...}) is not skills either.
  const raw = dropEnvArgs(m[1]).replace(/\\end\s*\{[^}]*\}/g, ' , ')
    .replace(/\\textbf\s*\{[^{}]*\}\s*:?/g, ' , ');
  const skills = plainText(raw);
  const rest = plainText(body.slice(0, m.index) + body.slice(m.index + m[0].length)).toLowerCase();
  const problems: string[] = [];
  const concepts = [...new Set((skills.match(CONCEPTS) ?? []).map((s) => s.toLowerCase()))];
  if (concepts.length) problems.push(`Skills must list only technologies, not concepts or activities: ${concepts.join(', ')}`);
  const isConcept = new RegExp(CONCEPTS.source, 'i');
  const items = skills.split(/[,;|&]|\\\\/).map((s) => s.replace(/^[^:]*:\s*/, '').replace(/\(.*?\)/g, '').trim())
    .filter((s) => s.length > 1 && s.length < 40 && !isConcept.test(s));
  const missing = items.filter((s) => !rest.includes(s.toLowerCase()));
  if (missing.length) problems.push(`Skills items that no bullet mentions (add them to a bullet or drop them): ${missing.slice(0, 8).join(', ')}`);
  return problems;
}

// ------------------------------------------------------------------------------------------------
// Writing back: every checked rewrite becomes a new wording ("variant") of the claim it came from.

export interface BankWrite { entryId: string; claimBest?: string; original?: string; text: string }

const normText = (s: string) => s.toLowerCase().replace(/[^a-z0-9%+#]+/g, ' ').trim();
const wordSet = (s: string) => new Set(normText(s).split(' ').filter((w) => w.length > 2));
const overlap = (a: string, b: string) => {
  const A = wordSet(a), B = wordSet(b);
  let n = 0; for (const x of A) if (B.has(x)) n++;
  return n / Math.max(1, A.size + B.size - n);
};

/**
 * Adds checked rewrites to the bank file, so the bank (and your tailored-resume skill, if it reads the
 * same file) grows with every resume. A rewrite of a bank claim is added to that claim's variants; a
 * rewrite of a template bullet that the bank doesn't have yet adds the bullet as a new claim, with
 * the rewrite as its variant. `best` and `most_detailed` never change, nothing is deleted, and the
 * file is backed up once a day (master_resume_bank.backup-YYYY-MM-DD.json) before the first write.
 * Returns how many wordings were added. RESUME_BANK_WRITE=off turns it off.
 */
export function addToBank(writes: BankWrite[], source: string, path = resumeBankPath(), now = new Date()): number {
  if (!writes.length || process.env.RESUME_BANK_WRITE === 'off' || !existsSync(path)) return 0;
  let bank: any;
  try { bank = JSON.parse(readFileSync(path, 'utf8')); } catch { return 0; }
  if (!Array.isArray(bank?.entries)) return 0;
  const day = now.toISOString().slice(0, 10);
  let added = 0;
  for (const w of writes) {
    const e = bank.entries.find((x: any) => x?.id === w.entryId);
    if (!e || !Array.isArray(e.claims)) continue;
    let c = w.claimBest ? e.claims.find((x: any) => x?.best === w.claimBest) : null;
    if (!c && w.original) {
      c = e.claims.find((x: any) => [x?.best, x?.most_detailed, ...(x?.variants ?? [])].some((t: any) => t && overlap(String(t), w.original!) > 0.6));
      if (!c) {
        c = { best: w.original, most_detailed: null, variants: [], n_resumes: 1, first_seen: day, last_seen: day, metrics: [], tools: [], sources: ['Overleaf template (Internship Autopilot)'] };
        e.claims.push(c);
        e.n_claims = e.claims.length;
      }
    }
    if (!c) continue;
    c.variants = Array.isArray(c.variants) ? c.variants : [];
    const known = [c.best, c.most_detailed, ...c.variants].filter(Boolean).map((t: string) => normText(t));
    if (known.includes(normText(w.text)) || c.variants.length >= 20) continue;
    c.variants.push(w.text);
    c.sources = [...new Set([...(Array.isArray(c.sources) ? c.sources : []), source])];
    added++;
  }
  if (!added) return 0;
  bank.autopilot_updated = now.toISOString();
  const dir = dirname(path);
  const backup = join(dir, `master_resume_bank.backup-${day}.json`);
  if (!existsSync(backup)) copyFileSync(path, backup);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(bank, null, 1));
  renameSync(tmp, path);
  return added;
}
