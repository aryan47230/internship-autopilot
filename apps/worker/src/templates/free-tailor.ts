/**
 * Free resume tailoring with a small or free model (Ollama, Groq, Gemini).
 *
 * Small models are good at rewording and bad at keeping long LaTeX intact or at not making things
 * up, so this pipeline gives them a narrow job and checks everything in code:
 *  1. Your template stays the layout. Each Experience/Projects entry's bullets are found in it.
 *  2. Retrieval: each entry is matched to its role or project in your master resume bank, and only
 *     that entry's evidence goes to the model: the template's bullets plus the bank claims that best
 *     match the posting (numbered E1.1, E1.2, ...).
 *  3. One call (JSON schema) returns the posting's ATS keywords, Required and Preferred, in its exact
 *     words (terms that aren't in the posting are dropped), and
 *  4. 2-4 bullets per entry. Each bullet cites the evidence ids it rewrites.
 *     The rules come from the tailored-resume skill: never invent, XYZ bullets, posting's wording,
 *     universal metrics only, about half the bullets with a number, strong verbs.
 *  5. Every bullet is checked: it must cite this entry's evidence, use only numbers and technical
 *     terms found in what it cites, and add no new content beyond the posting's wording. Failing
 *     bullets get one retry with the reasons; then the cited evidence is used word for word.
 *  6. The new bullets go back into the template in its own bullet macro, and "What changed" gets the
 *     ATS match score before and after, the Required keywords still missing (gaps), and skills the
 *     evidence implies but never states, as questions for you.
 */
import type { Profile } from '@autopilot/core';
import { tex as escapeTex } from '../packet/onepage.ts';
import { checkBody, flattenMain, numbersIn, profileFacts, splitDocument, type AiTailored } from './ai-tailor.ts';
import type { JsonModel } from './llm.ts';
import type { Files } from './project.ts';
import { jobText, skillsProblems, type BankClaim, type BankEntry, type ResumeBank } from './resume-bank.ts';
import { withSkill } from './resume-skill.ts';
import { findBullets, plainText, type Bullet, type Group, type TailorJob } from './tailor.ts';

// ------------------------------------------------------------------------------------------------
// Words

const STOP = new Set(('a an and are as at be by for from has have in into is it its of on or our that the their this to was were '
  + 'we will with you your who what which while when where than then them they these those over under via per using use used '
  + 'also across within including such other more most less each all any both can could should would may must not no').split(' '));
const MONTHS = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?$/;

const tokens = (s: string) => (s.toLowerCase().match(/[a-z0-9][a-z0-9+#]*(?:[./-][a-z0-9+#]+)*/g) ?? []);
/** A rough stem, so "validated" matches "validation" and "boards" matches "board". */
export const stem = (w: string) => w.length <= 4 ? w : w.replace(/(ations?|ings?|ers?|ed|es|ly|ion|ions|ment|ments|s)$/, '') || w;
const content = (s: string) => tokens(s).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d/.test(w));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').trim();

/** Strong, precise lead verbs from the skill's verb bank. Rewording with these is always fine. */
const VERBS = ('engineered prototyped integrated assembled brought instrumented fabricated wired validated verified characterized calibrated '
  + 'qualified benchmarked stress-tested diagnosed isolated automated implemented architected scripted refactored deployed containerized '
  + 'quantified modeled profiled analyzed correlated evaluated reduced cut accelerated raised streamlined hardened eliminated led coordinated '
  + 'documented presented mentored standardized built designed developed created wrote tested debugged improved delivered processed visualized '
  + 'enabled achieved increased decreased ran used applied produced maintained managed supported tuned optimized measured logged tracked').split(' ');
const GLUE = new Set(['real', 'time', 'end', 'based', 'driven', 'using', 'through', 'end-to-end', 'new', 'custom', 'multiple', 'key',
  'resulting', 'result', 'results', 'ensuring', 'enabling', 'improving', 'reducing', 'cutting', 'making', 'supporting', 'allowing', 'helping']);
const ALLOWED = new Set([...VERBS, ...GLUE].map(stem));

const BANNED = /\b(leverag\w*|utiliz\w*|spearhead\w*|synerg\w*|passionate|passion|various|responsible for|helped|thrilled|delve\w*)\b/i;

/** Technical-looking terms: acronyms, mixed case, part numbers (STM32F446RE, I2C, PyTorch, CAN). */
const TECH = /(?<![A-Za-z0-9])(?=[A-Za-z0-9+#./-]*[A-Z][A-Za-z0-9+#./-]*[A-Z0-9])[A-Za-z][A-Za-z0-9+#./-]*[A-Za-z0-9+#](?![A-Za-z0-9])/g;
export function techTerms(text: string, vocab: Set<string>): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(TECH)) out.add(m[0].replace(/[./-]+$/, ''));
  // Capitalized words mid-sentence are names: tools, companies, languages (Python, Kubernetes, Modbus).
  for (const m of text.matchAll(/(?<=[a-z0-9,;:)] )[A-Z][a-z][A-Za-z]+/g)) out.add(m[0]);
  const low = ` ${norm(text)} `;
  for (const v of vocab) if (v.length > 1 && low.includes(` ${norm(v)} `)) out.add(v);
  return [...out];
}

/**
 * Lab gear and skills written in lower case that recruiters screen for and that are easy to invent
 * ("oscilloscope", "soldering", "CAD"). A bullet may only name them when the cited evidence does.
 */
const GEAR = /\b(oscilloscopes?|scopes?|multimeters?|dmms?|logic analy[sz]ers?|spectrum analy[sz]ers?|network analy[sz]ers?|waveform generators?|function generators?|signal generators?|power suppl(?:y|ies)|electronic loads?|solder(?:ing|ed)?|3d[- ]print(?:ing|ed)?|cad|pcb layout|schematic capture|reflow|rework)\b/gi;
export const gearTerms = (text: string) => [...new Set((text.match(GEAR) ?? []).map((g) => g.toLowerCase()))];
const gearIn = (src: string, g: string) => new RegExp(`\\b${g.replace(/(ies|ers?|s|ing|ed)$/, '').replace(/[- ]/g, '[- ]?')}`, 'i').test(src);

const has = (hay: string, needle: string) => {
  const n = norm(needle);
  return !!n && ` ${norm(hay)} `.includes(` ${n} `);
};

// ------------------------------------------------------------------------------------------------
// Entries and evidence

export interface Evidence { id: string; text: string; from: 'resume' | 'bank'; bullet?: Bullet; claim?: BankClaim }
export interface Entry {
  key: string; label: string;
  /** The entry's own name from its heading macro ("SLC-3.2: Multicycle FPGA Processor"). */
  name: string;
  group: Group; evidence: Evidence[]; notes: string[]; bank: BankEntry | null;
  /** How many bullets to ask for (the page fitter trims the least relevant ones). */
  target: number;
}

type BankEntryX = BankEntry & { header_variants?: string[]; top_tools?: string[] };
type BankClaimX = BankClaim & { metrics?: string[] };

const cleanClaim = (c: BankClaim) => (c.most_detailed || c.best).replace(/\s*\bresumeItems?\b.*$/, '').replace(/\s+/g, ' ').trim();

/** First argument of the last heading macro before a list (\resumeSubheading{Company}..., \resumeProjectHeading{Name}...). */
function headingName(src: string, from: number, to: number): string {
  const seg = src.slice(from, to);
  const all = [...seg.matchAll(/\\[a-zA-Z]*(?:[Hh]eading|[Ee]ntry)\*?\s*\{/g)];
  const m = all[all.length - 1];
  if (!m) return '';
  let d = 0, k = m.index! + m[0].length - 1;
  for (; k < seg.length; k++) { if (seg[k] === '\\') { k++; continue; } if (seg[k] === '{') d++; else if (seg[k] === '}' && --d === 0) break; }
  return plainText(seg.slice(m.index! + m[0].length, k)).replace(/\s*\|\s*$/, '').trim();
}

/** Heading text just above a bullet list ("Software Intern May 2025 - Aug 2025 Acme Corp Chicago, IL"). */
function headingOf(src: string, from: number, to: number): string {
  let seg = src.slice(from, to).replace(/\\(?:begin|end)\s*\{[^}]*\}(?:\s*\[[^\]]*\])?/g, ' ');
  let section = '';
  const sec = seg.search(/\\section\*?\s*\{[^}]*\}(?![\s\S]*\\section)/);
  if (sec >= 0) {
    section = plainText(/\{([^}]*)\}/.exec(seg.slice(sec))?.[1] ?? '');
    seg = seg.slice(sec).replace(/^\\section\*?\s*\{[^}]*\}/, '');
  }
  return plainText(seg).slice(-160).trim() || section;
}

const LABEL_STOP = new Set(['intern', 'internship', 'engineer', 'engineering', 'present', 'university', 'team', 'member', 'lead', 'project',
  'projects', 'research', 'assistant', 'student', 'undergraduate', 'software', 'hardware', 'systems', 'system', 'experience', 'work']);
const labelWords = (s: string) => new Set(content(s).filter((w) => w.length > 2 && !MONTHS.test(w) && !LABEL_STOP.has(w) && !/^\d+$/.test(w)));

/** The bank role or project that an entry heading names, by shared rare words; null when unsure. */
export function matchBankEntry(label: string, bank: ResumeBank | null): BankEntry | null {
  const entries = (bank?.entries ?? []).filter((e) => e.id !== 'unassigned') as BankEntryX[];
  if (!entries.length) return null;
  const wordsOf = (e: BankEntryX) => labelWords(`${e.name} ${e.id.replace(/_/g, ' ')} ${(e.header_variants ?? []).slice(0, 2).join(' ')}`);
  const sets = entries.map(wordsOf);
  const df = new Map<string, number>();
  for (const s of sets) for (const w of s) df.set(w, (df.get(w) ?? 0) + 1);
  const lw = labelWords(label);
  let best: BankEntry | null = null, bestS = 0;
  sets.forEach((s, i) => {
    let sc = 0;
    for (const w of lw) if (s.has(w)) sc += Math.log(1 + entries.length / df.get(w)!);
    if (sc > bestS) { bestS = sc; best = entries[i]; }
  });
  return bestS >= Math.min(1, Math.log(1 + entries.length)) ? best : null;
}

/** Bank claims of one entry, most relevant to the posting first. */
export function rankClaims(e: BankEntry, job: TailorJob): BankClaim[] {
  const jd = ` ${norm(`${job.role} ${jobText(job.jd_text ?? '')}`)} `;
  const jdWords = new Set(content(jd).map(stem));
  return e.claims.map((c) => {
    const w = new Set(content(cleanClaim(c)).map(stem));
    let s = 0;
    for (const x of w) if (jdWords.has(x)) s += 1;
    for (const t of c.tools ?? []) if (jd.includes(` ${norm(t)} `)) s += 3;
    s = s / Math.sqrt(Math.max(8, w.size) / 8) + 0.4 * Math.log(1 + (c.n_resumes ?? 1));
    return { c, s };
  }).filter((x) => cleanClaim(x.c).length > 25).sort((a, b) => b.s - a.s).map((x) => x.c);
}

const jaccard = (a: string, b: string) => {
  const A = new Set(content(a).map(stem)), B = new Set(content(b).map(stem));
  let n = 0; for (const x of A) if (B.has(x)) n++;
  return n / Math.max(1, A.size + B.size - n);
};

/** Tailorable bullet lists of the (flattened) resume, each with its evidence. */
export function buildEntries(flat: string, job: TailorJob, bank: ResumeBank | null, perEntry = 8): Entry[] {
  const groups = findBullets(flat).filter((g) => g.bullets[0].tailorable);
  let prevEnd = 0;
  const base = groups.map((g, i) => {
    const label = headingOf(flat, prevEnd, g.bullets[0].start);
    const name = headingName(flat, prevEnd, g.bullets[0].start) || label.slice(0, 60);
    prevEnd = g.bullets[g.bullets.length - 1].end;
    return { g, i, label, name, be: matchBankEntry(`${name} ${label}`, bank) };
  });
  // Two template entries can match one bank entry (two ECE 385 labs). Each bank claim then goes only to
  // the entry it is most about, so the same claim never turns into a bullet on both.
  const owner = new Map<BankClaim, number>();
  for (const x of base) {
    if (!x.be || owner.size && [...owner.keys()].some((c) => x.be!.claims.includes(c))) continue;
    const sharing = base.filter((y) => y.be === x.be);
    for (const c of x.be.claims) {
      const t = cleanClaim(c);
      let best = sharing[0], bestS = -1;
      for (const y of sharing) {
        const sc = jaccard(t, `${y.name} ${y.label} ${y.g.bullets.map((b) => b.plain).join(' ')}`);
        if (sc > bestS) { bestS = sc; best = y; }
      }
      owner.set(c, best.i);
    }
  }
  return base.map(({ g, i, label, name, be }) => {
    const key = `E${i + 1}`;
    const evidence: Evidence[] = g.bullets.map((b, j) => ({ id: `${key}.${j + 1}`, text: b.plain, from: 'resume', bullet: b }));
    if (be) {
      for (const c of rankClaims(be, job)) {
        if (evidence.length >= g.bullets.length + perEntry) break;
        if (owner.has(c) && owner.get(c) !== i) continue;
        const text = cleanClaim(c).replace(/[,;:]$/, '');
        // Cut-off wording from old PDFs ("... debugging SPI, I2C, and") and near-duplicates add nothing.
        if (/\b(and|or|the|of|to|with|for|in|a|an)$/i.test(text)) continue;
        if (evidence.some((x) => jaccard(x.text, text) > 0.45)) continue;
        evidence.push({ id: `${key}.${evidence.length + 1}`, text, from: 'bank', claim: c });
      }
    }
    // Ask for up to 4 bullets when the evidence allows: the page fitter trims the least relevant ones,
    // so the page ends up full instead of a third empty.
    const target = Math.min(4, Math.max(g.bullets.length, Math.min(evidence.length, 4), 2));
    return { key, label, name, group: g, evidence, notes: (be?.notes ?? []).slice(0, 6), bank: be, target };
  });
}

// ------------------------------------------------------------------------------------------------
// ATS keywords and match score (skill step 2 and 3)

export interface Keywords { required: string[]; preferred: string[] }

export const KEYWORDS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['required', 'preferred'],
  properties: {
    required: { type: 'array', items: { type: 'string' }, description: 'Must-have skills, tools and duties, in the posting\'s exact words' },
    preferred: { type: 'array', items: { type: 'string' }, description: 'Nice-to-have skills and tools, in the posting\'s exact words' },
  },
};

export const KEYWORDS_SYSTEM = `You are an applicant tracking system (ATS) analyst. From an internship posting, list the keywords a resume will be matched on.
- Required: terms from "Requirements", "What you'll bring", "Must have", "Qualifications", plus the duty nouns and verbs from "What you'll do" (e.g. "test plans", "calibration", "bring-up").
- Preferred: terms from "Nice to have", "Bonus", "Preferred", "Plus".
- Copy each term exactly as the posting writes it (ATS matches strings): "time-series data", "oscilloscope", "C/C++", "ROS 2". One to four words each.
- Concrete skills, tools, technologies, methods and duties only. No soft skills ("team player", "communication"), no degrees, no years of experience, no company values, no benefits.
- 8 to 20 Required and up to 12 Preferred. No duplicates.`;

/** Keeps only terms that really are in the posting, de-duplicated, in posting order of appearance. */
export function cleanKeywords(raw: unknown, jd: string): Keywords {
  jd = jobText(jd);
  const r = (raw ?? {}) as Partial<Keywords>;
  const seen = new Set<string>();
  const keep = (xs: unknown, max: number) => (Array.isArray(xs) ? xs : []).map((x) => String(x).trim())
    .filter((t) => t.length > 1 && t.length <= 60 && has(jd, t))
    .filter((t) => { const k = norm(t); if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, max);
  return { required: keep(r.required, 25), preferred: keep(r.preferred, 15) };
}

/** No model answer: the technologies from your bank and profile that the posting names. */
export function fallbackKeywords(jd: string, vocab: string[]): Keywords {
  const seen = new Set<string>();
  const required = vocab.filter((v) => v.length > 1 && has(jd, v)).filter((v) => { const k = norm(v); if (seen.has(k)) return false; seen.add(k); return true; });
  return { required: required.slice(0, 20), preferred: [] };
}

export interface AtsRow { term: string; tier: 'required' | 'preferred'; status: 'skills+bullet' | 'bullet' | 'skills' | 'missing' }
export interface AtsScore { score: number; requiredMet: number; requiredTotal: number; rows: AtsRow[] }

/** The skill's match score: weight 2 Required, 1 Preferred; credit 1 / 0.75 / 0.5 / 0. */
export function atsScore(resumeText: string, skillsText: string, kw: Keywords): AtsScore {
  const credit = { 'skills+bullet': 1, bullet: 0.75, skills: 0.5, missing: 0 } as const;
  const rows: AtsRow[] = [];
  let got = 0, total = 0, met = 0;
  for (const [tier, list, w] of [['required', kw.required, 2], ['preferred', kw.preferred, 1]] as const) {
    for (const term of list) {
      const inB = has(resumeText, term), inS = has(skillsText, term);
      const status = inB && inS ? 'skills+bullet' : inB ? 'bullet' : inS ? 'skills' : 'missing';
      rows.push({ term, tier, status });
      got += w * credit[status]; total += w;
      if (tier === 'required' && status !== 'missing') met++;
    }
  }
  return { score: total ? Math.round((got / total) * 100) : 0, requiredMet: met, requiredTotal: kw.required.length, rows };
}

/** Skills section plain text and the rest of the body's plain text. */
export function splitSkills(body: string): { skills: string; rest: string } {
  const m = /\\section\*?\s*\{[^}]*skills[^}]*\}([\s\S]*?)(?=\\section|\\end\s*\{document\}|$)/i.exec(body);
  if (!m) return { skills: '', rest: plainText(body) };
  return { skills: plainText(m[1]), rest: plainText(body.slice(0, m.index) + body.slice(m.index + m[0].length)) };
}

// ------------------------------------------------------------------------------------------------
// Bullets

export const BULLETS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['entries', 'questions'],
  properties: {
    entries: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['entry', 'bullets'],
        properties: {
          entry: { type: 'string', description: 'Entry key, e.g. E1' },
          bullets: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false, required: ['sources', 'text'],
              properties: {
                sources: { type: 'array', items: { type: 'string' }, description: 'Evidence ids this bullet rewrites, e.g. ["E1.2","E1.5"]' },
                text: { type: 'string', description: 'The bullet, plain text, one line of about 100-115 characters' },
              },
            },
          },
        },
      },
    },
    questions: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['skill', 'evidence'],
        properties: {
          skill: { type: 'string', description: 'A posting skill the evidence implies but never states' },
          evidence: { type: 'string', description: 'Which evidence implies it, in a few words' },
        },
      },
    },
  },
};

export const BULLETS_SYSTEM = `You tailor a student's resume bullets to one internship posting, like a sharp career coach who never lies.

TRUTH RULES (override everything):
- Each entry comes with numbered EVIDENCE: the student's own resume lines and claims from their past resumes. Write every bullet only from that entry's evidence and cite the ids you used in "sources".
- Never invent a tool, part number, protocol, skill, metric, number, title or result. Every number and every technical term in a bullet must appear in the evidence you cite. Keep numbers exactly as written.
- If the posting asks for something the evidence doesn't show, do NOT write it. Put it in "questions" only when the evidence strongly implies it (e.g. ROS 2 navigation implies coordinate frames; a breadboard lab implies a multimeter).
- Follow every "Note:" for an entry (conflicting numbers, wrong titles, things not to use).

HOW TO WRITE EACH BULLET:
- Google's XYZ shape: accomplished X, as measured by Y, by doing Z. Put the result or strongest number in the first half.
- Mirror the posting's exact words where the evidence supports them (if it says "time-series data", write "time-series data", not "sensor stream"), and say where the work was done.
- Start with a strong past-tense verb (present tense for current roles), never repeat a lead verb within an entry: Engineered, Prototyped, Integrated, Brought up, Validated, Verified, Characterized, Calibrated, Benchmarked, Diagnosed, Automated, Implemented, Architected, Scripted, Deployed, Quantified, Modeled, Analyzed, Reduced, Accelerated, Streamlined, Led, Documented.
- Never use: leveraged, utilized, spearheaded, synergy, passionate, various, responsible for, helped.
- About half of the bullets carry a number. Only universal metrics that mean something to any engineer (speed, accuracy, size, reliability, % improvement, counts of things built or tested, data scale). Never hackathon points, judging scores, cohort or attendee counts, or team sizes.
- One line, about 100-115 characters; never more than 220.
- Plain text only: no LaTeX, no markdown, no bullet symbols.

WHAT TO RETURN:
- For every entry, in the given order: the number of bullets its heading asks for ("write N bullets"), most relevant to the posting first. Write fewer only when the evidence runs out; never pad.
- Never repeat a bullet, or the same accomplishment, in two entries. Choose the evidence that best proves fit for this role; you may merge two evidence lines about the same work.
- "questions": up to 4 implied skills worth asking the student about, each tied to the posting.`;

/** One call for both: the ATS keywords and the bullets (saves a round trip). */
export const TAILOR_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['required', 'preferred', 'entries', 'questions'],
  properties: { ...KEYWORDS_SCHEMA.properties, ...BULLETS_SCHEMA.properties },
};
export const TAILOR_SYSTEM = `${BULLETS_SYSTEM}

ATS KEYWORDS ("required" and "preferred"), listed before you write the bullets:
${KEYWORDS_SYSTEM.split('\n').slice(1).join('\n')}`;

export interface BulletOut { sources: string[]; text: string }
interface BulletsAnswer { entries: { entry: string; bullets: BulletOut[] }[]; questions: { skill: string; evidence: string }[] }

function bulletsPrompt(job: TailorJob, kw: Keywords | null, entries: Entry[], problems?: Map<string, string[]>): string {
  const jd = jobText(job.jd_text ?? '').slice(0, 9000) || '(no description: use the title)';
  const parts = [
    `POSTING\nCompany: ${job.company}\nRole: ${job.role}\n\n${jd}`,
    kw ? `ATS KEYWORDS (use them word for word where the evidence supports them)\nRequired: ${kw.required.join('; ') || '(none found)'}\nPreferred: ${kw.preferred.join('; ') || '(none found)'}`
      : 'First list the ATS keywords in "required" and "preferred", then write the bullets using those exact words where the evidence supports them.',
    `ENTRIES (${entries.length}; return one item per entry, same keys, same order)`,
    ...entries.map((e) => [
      `### ${e.key}: ${e.label || '(untitled entry)'} (write ${e.target} bullets)`,
      ...e.notes.map((n) => `Note: ${n}`),
      'Evidence:',
      ...e.evidence.map((x) => `[${x.id}] ${x.text}`),
      ...(problems?.get(e.key)?.length ? ['YOUR PREVIOUS BULLETS FOR THIS ENTRY WERE REJECTED:', ...problems.get(e.key)!.map((p) => `- ${p}`),
        'Rewrite them so they pass: only facts, numbers and technical terms from the cited evidence.'] : []),
    ].join('\n')),
  ];
  return parts.join('\n\n');
}

/** Why a bullet can't be used; empty when it passes. */
export function checkBullet(b: BulletOut, entry: Entry, jd: string, vocab: Set<string>): string[] {
  const text = String(b.text ?? '').replace(/\s+/g, ' ').trim();
  const p: string[] = [];
  const srcs = (b.sources ?? []).map((id) => entry.evidence.find((x) => x.id === String(id).trim()));
  if (!srcs.length) p.push('cites no evidence');
  if (srcs.some((s) => !s)) p.push(`cites evidence that isn't this entry's (${(b.sources ?? []).filter((_, i) => !srcs[i]).join(', ')})`);
  const known = srcs.filter((s): s is Evidence => !!s);
  const src = known.map((s) => s.text).join(' \n ');
  if (text.length < 35) p.push('too short');
  if (text.length > 240) p.push('longer than two lines');
  if (/\\[a-zA-Z]+|[{}]|^\s*[-*•]/.test(text)) p.push('contains LaTeX or a bullet symbol');
  if (BANNED.test(text)) p.push(`uses a banned word (${BANNED.exec(text)![0]})`);
  if (!known.length) return p;
  const srcNums = numbersIn(src);
  const badNums = [...numbersIn(text)].filter((n) => !srcNums.has(n));
  if (badNums.length) p.push(`numbers not in the cited evidence: ${badNums.join(', ')}`);
  // Singular and plural count as the same term (DMM / DMMs, PCB / PCBs).
  const hasTerm = (hay: string, t: string) => has(hay, t) || has(hay, `${t}s`) || (/s$/i.test(t) && has(hay, t.slice(0, -1)));
  const badTerms = techTerms(text, vocab).filter((t) => !hasTerm(src, t) && !hasTerm(entry.label, t));
  if (badTerms.length) p.push(`technical terms not in the cited evidence: ${badTerms.slice(0, 6).join(', ')}`);
  const badGear = gearTerms(text).filter((g) => !gearIn(src, g));
  if (badGear.length) p.push(`lab equipment or skills not in the cited evidence: ${badGear.join(', ')}`);
  // New content words: rewording is fine, the posting's words are fine in moderation, new facts are not.
  const srcStems = new Set(content(`${src} ${entry.label}`).map(stem));
  const jdStems = new Set(content(jd).map(stem));
  const novel = [...new Set(content(text).map(stem))].filter((w) => !srcStems.has(w) && !ALLOWED.has(w));
  const fromJd = novel.filter((w) => jdStems.has(w));
  const other = novel.filter((w) => !jdStems.has(w));
  if (other.length > 3 || fromJd.length > 4) p.push(`adds content that isn't in the evidence: ${[...other, ...fromJd].slice(0, 6).join(', ')}`);
  return p;
}

const leadVerb = (s: string) => tokens(s)[0] ?? '';

/** Valid bullets per entry plus the problems of the rejected ones. */
function validate(ans: BulletsAnswer | null, entries: Entry[], jd: string, vocab: Set<string>, taken: string[] = []) {
  const ok = new Map<string, BulletOut[]>();
  const problems = new Map<string, string[]>();
  const used = [...taken];
  for (const e of entries) {
    const got = ans?.entries?.find((x) => String(x?.entry ?? '').trim().toUpperCase() === e.key) ?? null;
    const list = Array.isArray(got?.bullets) ? got!.bullets.slice(0, Math.max(e.target, 2) + 1) : [];
    const keep: BulletOut[] = [];
    const bad: string[] = [];
    if (!got) bad.push('this entry was missing from your answer');
    for (const b of list) {
      const text = String(b?.text ?? '').replace(/\s+/g, ' ').trim();
      const out = { sources: (Array.isArray(b?.sources) ? b.sources : []).map((s) => String(s).trim()), text };
      const why = checkBullet(out, e, jd, vocab);
      if (!why.length && keep.some((k) => norm(k.text) === norm(text))) why.push('duplicate bullet');
      if (!why.length && keep.some((k) => leadVerb(k.text) === leadVerb(text))) why.push(`repeats the lead verb "${leadVerb(text)}"`);
      if (!why.length && used.some((u) => jaccard(u, text) > 0.55)) why.push('repeats a bullet from another entry');
      if (why.length) bad.push(`"${text.slice(0, 90)}${text.length > 90 ? '...' : ''}": ${why.join('; ')}`);
      else { keep.push(out); used.push(text); }
    }
    if (keep.length < 2 && list.length >= 2 && !bad.length) bad.push('needs at least 2 bullets');
    ok.set(e.key, keep);
    if (bad.length) problems.set(e.key, bad);
  }
  return { ok, problems };
}

// ------------------------------------------------------------------------------------------------
// Putting it together

/** A checked rewrite to add to the master resume bank: as a new wording of the claim (or template bullet) it came from. */
export interface BankUpdate { entryId: string; claimBest?: string; original?: string; text: string }

export interface FreeTailored extends AiTailored {
  score?: { before: AtsScore; after: AtsScore }; keywords: Keywords; fallbacks: number; bankUpdates: BankUpdate[];
}

/** Bullet LaTeX in the group's own style: `\item text` or `\resumeItem{text}`. */
function renderBullet(src: string, g: Group, b: BulletOut, e: Entry): string {
  // A bullet that is one of your template bullets word for word keeps its original LaTeX (bold, links).
  const same = e.evidence.find((x) => x.from === 'resume' && x.bullet && norm(x.text) === norm(b.text));
  if (same?.bullet) return src.slice(same.bullet.start, same.bullet.end);
  const first = g.bullets[0];
  return src.slice(first.start, first.textStart) + escapeTex(b.text) + src.slice(first.textEnd, first.end);
}

/**
 * Tailors the template with a free JSON model. Throws only when nothing usable came back at all;
 * single bad bullets are replaced by your own evidence word for word.
 */
export async function freeTailor(template: Files, main: string, job: TailorJob, opts: {
  json: JsonModel; bank?: ResumeBank | null; profile?: Profile | null; otherResumes?: { name: string; text: string }[];
  /** Writing rules from your tailored-resume skill (resume-skill.ts). */
  skill?: string;
}): Promise<FreeTailored> {
  const flat = flattenMain(template, main);
  const { preamble, body, tail } = splitDocument(flat);
  const entries = buildEntries(flat, job, opts.bank ?? null);
  if (!entries.length) throw new Error('No Experience or Projects bullets found in the template');
  const jd = `${job.role}\n${jobText(job.jd_text ?? '')}`;

  const p = opts.profile;
  const vocab = new Set<string>([
    ...(opts.bank?.entries ?? []).flatMap((e) => [...((e as BankEntryX).top_tools ?? []), ...e.claims.flatMap((c) => c.tools ?? [])]),
    ...(p ? [...(p.skills?.languages ?? []), ...(p.skills?.frameworks ?? []), ...(p.skills?.tools ?? []), ...(p.skills?.groups ?? []).flatMap((g) => g.items)] : []),
  ].map((v) => String(v).trim()).filter((v) => v.length > 1 && v.length < 30));

  // 1. One call: the ATS keywords and the bullets.
  const first = await opts.json({ system: withSkill(TAILOR_SYSTEM, opts.skill), user: bulletsPrompt(job, null, entries), schema: TAILOR_SCHEMA, name: 'tailored_resume' }) as BulletsAnswer & Partial<Keywords>;
  let kw = cleanKeywords(first, jd);
  if (!kw.required.length) kw = fallbackKeywords(jd, [...vocab]);

  // 2. One retry, only for the entries with rejected bullets.
  const ask = async (only: Entry[], problems?: Map<string, string[]>) =>
    await opts.json({ system: withSkill(BULLETS_SYSTEM, opts.skill), user: bulletsPrompt(job, kw, only, problems), schema: BULLETS_SCHEMA, name: 'tailored_bullets' }) as BulletsAnswer;
  let { ok, problems } = validate(first, entries, jd, vocab);
  const questions = [...(first?.questions ?? [])];
  if (problems.size) {
    const redo = entries.filter((e) => problems.has(e.key));
    try {
      const second = await ask(redo, problems);
      const taken = entries.filter((e) => !problems.has(e.key)).flatMap((e) => (ok.get(e.key) ?? []).map((b) => b.text));
      const v = validate(second, redo, jd, vocab, taken);
      for (const e of redo) {
        const now = v.ok.get(e.key) ?? [];
        if (now.length >= (ok.get(e.key)?.length ?? 0)) ok.set(e.key, now);
      }
      problems = v.problems;
    } catch { /* keep what passed the first time */ }
  }
  const usable = [...ok.values()].reduce((n, l) => n + l.length, 0);
  if (!usable) throw new Error(`no bullet passed the evidence checks${problems.size ? ` (e.g. ${[...problems.values()][0][0].slice(0, 160)})` : ''}`);

  // 3. Fill each entry to at least 2 bullets (or its original count, if smaller) from your own evidence.
  let fallbacks = 0;
  let out = '', at = 0;
  const changes: string[] = [];
  const bankUpdates: BankUpdate[] = [];
  for (const e of entries) {
    const list = [...(ok.get(e.key) ?? [])];
    if (e.bank) {
      for (const b of list) {
        const cited = b.sources.map((id) => e.evidence.find((x) => x.id === id)).filter((x): x is Evidence => !!x);
        if (cited.some((x) => norm(x.text) === norm(b.text))) continue;
        const claim = cited.find((x) => x.from === 'bank')?.claim;
        const tpl = cited.find((x) => x.from === 'resume');
        if (claim) bankUpdates.push({ entryId: e.bank.id, claimBest: claim.best, text: b.text });
        else if (tpl) bankUpdates.push({ entryId: e.bank.id, original: tpl.text, text: b.text });
      }
    }
    // Never fewer bullets than the template had (your own wording fills in), at least 2.
    const want = Math.max(2, e.group.bullets.length);
    for (const x of e.evidence) {
      if (list.length >= want) break;
      if (list.some((b) => b.sources.includes(x.id))) continue;
      list.push({ sources: [x.id], text: x.text }); fallbacks++;
    }
    const g = e.group, firstB = g.bullets[0], lastB = g.bullets[g.bullets.length - 1];
    out += flat.slice(at, firstB.start) + list.map((b) => renderBullet(flat, g, b, e)).join(g.sep);
    at = lastB.end;
    const fromBank = list.filter((b) => b.sources.some((id) => e.evidence.find((x) => x.id === id)?.from === 'bank')).length;
    const name = (e.name || e.label).slice(0, 60);
    changes.push(`${name}: ${list.length} bullet${list.length === 1 ? '' : 's'}${fromBank ? `, ${fromBank} using your master resume bank` : ''}`
      + `${problems.has(e.key) ? ' (some model bullets failed the evidence check and were left out)' : ''}`);
  }
  const newFlat = out + flat.slice(at);
  const { body: newBody } = splitDocument(newFlat);

  // 4. Final guard (same as Claude's): numbers, braces, no preamble.
  const facts = [body, ...entries.flatMap((e) => e.evidence.map((x) => x.text)), profileFacts(opts.profile),
    ...(opts.otherResumes ?? []).map((o) => o.text)].join('\n');
  const bad = checkBody(newBody, facts);
  if (bad.length) throw new Error(`the tailored resume failed the final check (${bad.join('; ')})`);

  // 5. Report: ATS match before → after, gaps, implied skills to confirm.
  const b0 = splitSkills(body), b1 = splitSkills(newBody);
  const before = atsScore(b0.rest, b0.skills, kw), after = atsScore(b1.rest, b1.skills, kw);
  const report: string[] = [];
  if (kw.required.length + kw.preferred.length) {
    report.push(`ATS keyword match ${before.score}% → ${after.score}% (Required ${after.requiredMet}/${after.requiredTotal} met)`);
    const gaps = after.rows.filter((r) => r.tier === 'required' && r.status === 'missing').map((r) => r.term);
    if (gaps.length) report.push(`Gaps, Required terms with no evidence on this resume (have you done these?): ${gaps.slice(0, 10).join(', ')}`);
    const skillsOnly = after.rows.filter((r) => r.status === 'skills').map((r) => r.term);
    if (skillsOnly.length) report.push(`Listed in Skills but not shown in any bullet: ${skillsOnly.slice(0, 8).join(', ')}`);
  }
  // The skill's hard rule: Skills lists technologies only. The free models don't edit Skills, so say what to fix.
  const concepts = skillsProblems(newBody).find((x) => /only technologies/.test(x));
  if (concepts) report.push(`${concepts.replace('Skills must list only technologies, not concepts or activities', 'Your Skills section lists concepts, not technologies (fix in Overleaf)')}`);
  const resumeAll = `${b1.rest} ${b1.skills}`;
  for (const q of questions.filter((q) => q?.skill && !has(resumeAll, String(q.skill))).slice(0, 4)) {
    report.push(`To confirm: did you use ${String(q.skill).trim()}?${q.evidence ? ` (implied by: ${String(q.evidence).trim().slice(0, 120)})` : ''}`);
  }
  if (fallbacks) report.push(`${fallbacks} bullet${fallbacks === 1 ? ' was' : 's were'} kept as you wrote ${fallbacks === 1 ? 'it' : 'them'}, because the model's rewrite didn't pass the evidence check`);

  const files: Files = new Map(template);
  files.set(main, Buffer.from(`${preamble}\n${newBody.trim()}\n${tail}`, 'utf8'));
  return { files, main, changes: [...report, ...changes].slice(0, 16), score: { before, after }, keywords: kw, fallbacks, bankUpdates };
}
