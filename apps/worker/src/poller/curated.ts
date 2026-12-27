/**
 * "Specially curated": new, open to undergraduates, open to someone who needs a visa later, and nothing else in
 * the way. Plain rules over what the posting says. Every failed rule becomes a line you can read, with the
 * posting's own words where there are some.
 */
import { gradOnly, sponsorshipSignals, UNDERGRAD } from '@autopilot/core';
import { fromUtc } from '@autopilot/db';
import { couldBeInUS } from './filter.ts';

export interface Me { grad: { year: number; month: number } | null; gpa: number | null; needsSponsorship: boolean; targetYear: number }
export interface Verdict { blockers: string[]; checks: string[] }
const DAY = 86_400_000;
export const NEW_DAYS = 7;
export const REPOST_DAYS = 2;

// ---- 1. New, not a repost
const squash = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9+#]+/g, ' ').trim();
const companyKey = (s: string) => squash(s.replace(/\b(inc|llc|ltd|corp|corporation|co|company)\b\.?/gi, ' '));
/** Company and title without years or seasons, so this year's repost matches the first copy. */
export const copyKey = (company: string, role: string) =>
  `${companyKey(company)}|${squash(role.replace(/\([A-Z]{2,5}\)/g, ' ').replace(/\bco-op\b/gi, 'coop').replace(/\b(spring|summer|fall|autumn|winter)\b|\b20\d\d\b|'\d\d\b/gi, ' '))}`;
/** Hiring for one summer runs from July to June. */
export function cycleStart(d: Date): Date { return new Date(Date.UTC(d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1, 6, 1)); }

export interface Dated { id: number; company: string; role: string; posted_at: string | null; first_posted_at: string | null; found_at: string }
const own = (j: Dated) => [j.posted_at, j.first_posted_at, j.found_at].filter((d): d is string => !!d).sort()[0];
const show = (s: string) => fromUtc(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** Every copy of each posting, open or closed, so an old closed one still counts. */
export function copiesOf<T extends Dated>(all: T[], key: (j: T) => string = (j) => copyKey(j.company, j.role)): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const j of all) { const k = key(j), g = out.get(k); if (g) g.push(j); else out.set(k, [j]); }
  return out;
}

export function dateBlockers(j: Dated, copies: Dated[], targetYear: number, now = new Date()): string[] {
  const shown = j.posted_at ?? j.found_at, start = cycleStart(fromUtc(shown));
  const dates = [own(j), ...copies.filter((c) => c.id !== j.id).map(own).filter((d) => fromUtc(d) >= start)].sort();
  const first = dates[0], out: string[] = [];
  const years = (j.role.match(/\b20\d\d\b/g) ?? []).map(Number);
  if (years.length && Math.max(...years) < targetYear) out.push(`Repost: the title still says ${Math.max(...years)}`);
  const dayOnly = first.endsWith(' 00:00:00') ? DAY : 0; // a date without a time covers that whole day
  if (+fromUtc(shown) - +fromUtc(first) > REPOST_DAYS * DAY) out.push(`Repost, first posted ${show(first)}`);
  else if (+now - +fromUtc(first) > NEW_DAYS * DAY + dayOnly) out.push(`Not new, first posted ${show(first)}`);
  return out;
}

// ---- Reading sentences
/** "Ph.D." and "M.S." lose their dots, so a sentence doesn't end in the middle of a degree. */
const sentences = (t: string) => t.replace(/[‘’]/g, "'").replace(/\bPh\.\s?D\b\.?/gi, 'PhD').replace(/\b([MB])\.\s?(S|A)\b\.?(c\b\.?)?/g, '$1$2').replace(/\u00a0/g, ' ').split(/(?<=[!?;])\s+|(?<=[a-z0-9)]{2}\.)\s+|\n+|•/).map((s) => s.trim()).filter(Boolean);
/** Application-form questions ("Will you now or in the future require sponsorship?") are asked of everyone. */
const isQuestion = (s: string) => /\?\W*$/.test(s) || /^\W*(\d+[.)]\s*)?(will|do|does|are|would|can|have|is)\s+(you|the applicant)\b/i.test(s) || /\byes\s*\/\s*no\b/i.test(s);
const quote = (s: string) => `“${s.length > 170 ? `${s.slice(0, 167).trimEnd()}…` : s}”`;

// ---- 2. Undergraduate
const GRAD_TITLE = /(?<!\b(new|recent|under)[- ]?)\bgraduate\b/i;
const COLLEGE = /\b(four|4)[- ]year\b|\bfirst year of college\b|\bb\.?sc\b/i;
const GRAD_TEXT = [
  /(?<!under)(?<!under-)\bgraduate[- ](level )?intern(s|ship)?\b/i,
  /\b(pursuing|enrolled in|working towards?|candidate for)\b[^.\n]{0,40}(?<!under)(?<!under-)\b(graduate|advanced|master'?s|ms(?= (?:or|and|\/|degree|program))|mba|doctoral|ph\.?\s?d\.?)\s*(or \w+\s*)?(degree|program|studies)?\b/i,
  /\b(ph\.?\s?d\.?|doctoral|doctorate)\b[^.\n]{0,30}\b(preferred|required)\b/i,
  /\bmaster'?s\b[^.\n]{0,30}\brequired\b/i,
  /\b(intended for|open (only )?to|designed for|looking for|seeking)\b[^.\n]{0,25}(?<!under)\b(graduate|master'?s|doctoral|phd) (students?|candidates?)\b/i,
  /\benrol(l)?ment in\b[^\n]{0,60}(?<!under)\b(graduate|master'?s|doctoral|phd) (degree )?program\b/i,
  /\bcompleted (an? )?(master'?s|phd)\b/i,
];
export function degreeBlocker(role: string, text: string): string | null {
  const title = gradOnly({ role });
  if (title.gradOnly || (GRAD_TITLE.test(role) && !UNDERGRAD.test(role))) return "Master's or PhD only, by its title";
  // "Pursuing a master's, with a bachelor's in engineering" asks for a degree you'd already have.
  const open = sentences(text).join('\n').replace(/(\b(?:master'?s|phd|mba)\b[^\n]{0,140}\b(?:with|following|after|and|holding)) an? bachelor'?s/gi, '$1');
  if (UNDERGRAD.test(open) || COLLEGE.test(open)) return null;
  const s = sentences(text).find((x) => !isQuestion(x) && GRAD_TEXT.some((re) => re.test(x)));
  if (s) return `Master's or PhD students: ${quote(s)}`;
  return gradOnly({ role, jd_text: open }).gradOnly ? "Master's or PhD students only" : null;
}

// ---- 3. Work authorization
const DEFENSE = new RegExp(String.raw`\b(lockheed|northrop|raytheon|rtx|general dynamics|l3 ?harris|bae|leidos|saic|booz allen|anduril|huntington ingalls|(mit )?lincoln lab(s|oratory|oratories)?|sandia|los alamos|lawrence livermore|national lab(s|oratory|oratories)|caci|sierra nevada|aerovironment|rocketdyne|textron|collins aerospace|mantech|peraton|shield ai|spx communications?|tci international|applied research associates|jhu ?apl|johns hopkins (university )?(apl|applied physics lab(oratory)?)|mitre)\b`, 'i');
export const defenseEmployer = (company: string): string | null => company.replace(/[-–]/g, ' ').match(DEFENSE)?.[0] ?? null;

const RESTRICTED: RegExp[] = [
  /\b(U\.?\s?S\.?(A\.?)?|United States|American)\s+citizen(s|ship)?\b/i, /\bcitizens?(hip)? (of|in) the (U\.?S|United States)/i, /\bcitizenship\b[^.\n]{0,25}\brequire(d|ments?)\b/i,
  /\bgreen[- ]card\b/i, /\bpermanent residen(t|ts|cy|ce)\b/i, /\b(U\.?\s?S\.?|United States)[\s-]+persons?\b/i, /\bprotected individual\b/i,
  /\b(security|secret|ts\/sci|sci|dod|doe|government|federal|interim|public trust|q|l)[- ]+clearances?\b/i, /\bclearances?\b[^.\n]{0,25}\b(required|eligib)/i, /\b(obtain|hold|maintain|possess)\b[^.\n]{0,40}\bclearance\b/i,
  /\bexport[- ]control(s|led|ling)?\b/i, /\bexport (administration|laws?|regulations?|licen[cs]e)\b/i, /\binternational traffic in arms\b/i,
];
const CAPS = /\bITAR\b|\bEAR\b(?!\s*:?\s*\$)/; // "ear" is a word, "EAR" is a regulation
/** Sentences about fairness, or saying the limit does not apply. */
const FAIRNESS = /\b(without regard|regardless of|discriminat\w*|equal (employment )?opportunity|protected (veteran|status|characteristic|class)|e-?verify)\b/i;
const HARD = /\b(must be|required|only|ITAR|EAR|export)\b/;
const NOT_NEEDED = /\b(no|not|without|n't)\b[^.\n]{0,45}\b(clearance|citizenship|green card)\b[^.\n]{0,30}\b(required|needed|necessary|requirements?)\b|\b(clearance|citizenship|green card)\b[^.\n]{0,20}\bnot (be )?(required|needed|necessary)\b/i;
const ABROAD_LAW = /\b(singapore|canadian|australian|eu|uk) (citizens?|permanent residents?)\b/i;
const MEDICAL = /\b(medical|customs|background|health|student|tb|credit) clearance\b/i;

export function restriction(text: string): string | null {
  const hits = sentences(text).filter((s) => {
    if (isQuestion(s) || ABROAD_LAW.test(s) || (FAIRNESS.test(s) && !HARD.test(s))) return false;
    if (CAPS.test(s)) return true;
    const hit = RESTRICTED.find((re) => re.test(s));
    if (!hit || (MEDICAL.test(s) && /clearance/.test(hit.source))) return false;
    return !(NOT_NEEDED.test(s) && !/\b(must|only)\b|export/i.test(s));
  });
  return hits.find((s) => s.length > 45) ?? hits[0] ?? null; // a full sentence says more than its heading
}

/** Refusals the shared reader misses because of their word order or length. */
const NO_VISA = [
  /\bnot\b[^.\n]{0,40}\bsponsorship (will be|is) (provided|offered|available)\b/i,
  /\b(f-?1|temporary visas?|sponsorship)\b[^.\n]{0,160}\b(not eligible|ineligible|not be (considered|hired)|cannot be hired)\b/i,
];
export function visaBlockers(j: { company: string; sponsorship: string; quote: string | null; text: string }): string[] {
  const out: string[] = [];
  const asked = sentences(j.text).filter((s) => !isQuestion(s)).join('\n');
  const sig = sponsorshipSignals(asked);
  const none = sentences(asked).find((s) => sponsorshipSignals(s).noSponsorship || NO_VISA.some((re) => re.test(s)));
  if (none || sig.noSponsorship) out.push(`No visa sponsorship: ${quote(none ?? sig.quote ?? '')}`);
  else if (j.sponsorship === 'refuses' && (!j.quote || !j.text)) out.push('No visa sponsorship, by the job list'); // a saved quote was read from the text, which was just read again
  const limit = restriction(asked) ?? sentences(asked).find((s) => !MEDICAL.test(s) && !NOT_NEEDED.test(s) && sponsorshipSignals(s).citizenship);
  if (limit) out.push(`Citizenship, clearance or export control: ${quote(limit)}`);
  else if (['citizens_only', 'clearance'].includes(j.sponsorship) && (!j.quote || !j.text)) out.push(j.sponsorship === 'clearance' ? 'Needs a security clearance' : 'US citizens only, by the job list');
  const defense = defenseEmployer(j.company);
  if (defense) out.push(`Defense or export-controlled employer (${defense})`);
  return out;
}

// ---- 4. Graduation window, GPA and location
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** First and last month of each season, as months from January of the year named. */
const SEASONS: Record<string, [number, number]> = { spring: [0, 5], summer: [4, 7], fall: [8, 11], autumn: [8, 11], winter: [11, 14], early: [0, 5], mid: [4, 7], late: [7, 11] };
const WHEN = String.raw`(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?|spring|summer|fall|autumn|winter|early|mid|late`;
const DATE = new RegExp(String.raw`(?:\b(${WHEN})(?:\s*(?:\/|or|and|&|-|–|,)\s*(${WHEN}))?[\s,-]*(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?(?:of\s+)?)?\b(20[2-3]\d)\b`, 'gi');
const GRADUATE = /\b(graduate(?![- ]+(degree|program|student|school|level|stud(y|ies)|intern|course|engineering))|graduates|graduating|graduation|degree (completion|conferral)|completing (your|their|a) degree|class of)\b/i;
interface Span { from: number; to: number }
const span = (word: string | undefined, year: number): Span => {
  const w = (word ?? '').toLowerCase(), m = MONTHS.indexOf(w.slice(0, 3)), s = SEASONS[w] ?? (m >= 0 ? [m, m] : [0, 11]);
  return { from: year * 12 + s[0], to: year * 12 + s[1] };
};

/** The graduation dates one sentence accepts, in months, or null when it names none. */
export function gradWindow(sentence: string): Span | null {
  const at = sentence.search(GRADUATE);
  if (at < 0 || /\bgraduated\b|\b(welcome|encouraged) to apply\b/i.test(sentence)) return null;
  // "Our Summer 2027 internship is for students graduating in 2028": the first date is the job's, not yours.
  const clean = sentence.replace(new RegExp(String.raw`\b(${WHEN})[\s,]+20\d\d\s+(?=(\w+\s+){0,3}(internships?|interns?|program|term|session|semester|co-?ops?|cohort)\b)`, 'gi'), '');
  const from = clean.search(GRADUATE);
  const read = (t: string) => [...t.matchAll(DATE)].map((m) => ({ i: m.index, ...(() => { const a = span(m[1], Number(m[3])), b = m[2] ? span(m[2], Number(m[3])) : a; return { from: Math.min(a.from, b.from), to: Math.max(a.to, b.to) }; })() }));
  const after = clean.slice(from).split(/\b(?:internship (?:runs|dates|is|takes)|start(?:s|ing)? (?:date|in)|available (?:from|to|for))\b/i)[0];
  let text = after, dates = read(after);
  if (!dates.length) { text = clean.slice(Math.max(0, from - 45)); dates = read(text); }
  if (!dates.length) return null;
  const lead = text.slice(0, dates[0].i), tail = text.slice(dates.at(-1)!.i);
  const min = Math.min(...dates.map((d) => d.from)), max = Math.max(...dates.map((d) => d.to));
  if (/\b(or later|or after|or beyond|and beyond|and later|onwards?|and after)\b/i.test(tail) || /\b(no earlier than|not before|on or after|later than|after|from)\s*(the\s+)?$/i.test(lead) && !/\bno later than\s*$/i.test(lead) && dates.length === 1) return { from: min, to: Infinity };
  if (/\b(or earlier|or before|or sooner)\b/i.test(tail) || (dates.length === 1 && /\b(by|no later than|prior to|before|until|through)\s*(the end of\s+|the\s+)?$/i.test(lead))) {
    return { from: -Infinity, to: /\b(before|prior to)\s*(the\s+)?$/i.test(lead) ? min - (/^\W*summer/i.test(text.slice(dates[0].i)) ? 0 : 1) : max }; // May is still before summer
  }
  return { from: min, to: max };
}

export function graduationBlocker(text: string, grad: Me['grad']): string | null {
  if (!grad) return null;
  const mine = grad.year * 12 + grad.month - 1;
  const windows = sentences(text).filter((s) => !isQuestion(s)).map((s) => ({ s, w: gradWindow(s) })).filter((x): x is { s: string; w: Span } => !!x.w);
  // Separate lines for Bachelor's and Master's students are common, so one line that includes you is enough.
  if (!windows.length || windows.some(({ w }) => mine >= w.from && mine <= w.to)) return null;
  return `Graduation dates leave out ${MONTHS[grad.month - 1].replace(/^./, (c) => c.toUpperCase())} ${grad.year}: ${quote(windows[0].s)}`;
}

/** The lowest GPA a posting accepts. One it only prefers is not a minimum. */
export function minGpa(text: string): { gpa: number; preferred: boolean } | null {
  let best: { gpa: number; preferred: boolean } | null = null;
  for (const s of sentences(text)) {
    if (isQuestion(s) || !/\bGPA\b|grade point average/i.test(s)) continue;
    const near = s.match(/(?:\bGPA\b|grade point average)[^\d\n]{0,60}([2-4]\.\d{1,2})\b/i) ?? s.match(/\b([2-4]\.\d{1,2})\b[^\n]{0,40}?(?:\bGPA\b|grade point average)/i);
    if (!near) continue;
    const found = { gpa: Number(near[1]), preferred: /\b(prefer\w*|ideal\w*|desired|bonus|a plus)\b/i.test(s) };
    if (!best || (best.preferred && !found.preferred) || (best.preferred === found.preferred && found.gpa < best.gpa)) best = found;
  }
  return best;
}

export interface Posting { company: string; role: string; location: string | null; description: string | null; sponsorship: string; sponsorship_quote: string | null; hidden_reason: string | null; closed_at: string | null }

/** Everything except the dates and what you applied to: it changes only when the posting does. */
export function postingVerdict(j: Posting, me: Me): Verdict {
  const text = j.description ?? '', blockers: string[] = [], checks: string[] = [];
  const degree = degreeBlocker(j.role, text);
  if (degree) blockers.push(degree);
  const visa = me.needsSponsorship ? visaBlockers({ company: j.company, sponsorship: j.sponsorship, quote: j.sponsorship_quote, text }) : [];
  blockers.push(...visa);
  const grad = graduationBlocker(text, me.grad);
  if (grad) blockers.push(grad);
  const gpa = minGpa(text);
  if (gpa && me.gpa !== null && gpa.gpa > me.gpa && !gpa.preferred) blockers.push(`Minimum GPA ${gpa.gpa.toFixed(1)}, above yours`);
  else if (gpa && (me.gpa === null || gpa.gpa > me.gpa)) checks.push(`Check: ${gpa.preferred ? 'prefers a' : 'minimum'} GPA ${gpa.gpa.toFixed(1)}${me.gpa === null ? ', and yours isn’t in your profile' : ''}`);
  if (!couldBeInUS(j.location)) blockers.push(`Outside the US: ${j.location}`);
  if (j.closed_at) blockers.push('Closed');
  const told = (j.hidden_reason === 'no visa sponsorship' || j.hidden_reason === 'US citizens only') ? visa.length : /^Master's\/PhD/.test(j.hidden_reason ?? '') ? degree : j.hidden_reason === 'outside the US' && !couldBeInUS(j.location);
  if (j.hidden_reason && !told) blockers.push(`Hidden by your search settings: ${j.hidden_reason}`);
  // Nothing above can be trusted without the posting's own words.
  if ((text.match(/[a-z]/gi)?.length ?? 0) < 300) blockers.push('No readable description, so visa and degree limits can’t be checked');
  return { blockers, checks };
}
