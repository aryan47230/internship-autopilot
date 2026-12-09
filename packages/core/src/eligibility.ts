/**
 * Which jobs you can actually take: the right term (Fall / Spring / Summer 2027 by default),
 * the right field (ECE / CS / data science, see field.ts), and a bachelor's-level role
 * (Master's- or PhD-only postings are hidden). Sponsorship limits are detected here too,
 * but they only flag a job unless Settings says to hide them.
 *
 * Everything works from whatever a source gives us: structured fields (SimplifyJobs lists terms
 * and degrees), the title, the season label, and the job description text.
 */
import { classifyRole, type Field } from './field.ts';

export type Term = `${'Spring' | 'Summer' | 'Fall' | 'Winter'} ${number}`;

export interface SearchPrefs {
  /** Terms you'll take, e.g. ["Summer 2027", "Fall 2027", "Spring 2027"]. */
  terms: string[];
  /** Keep jobs whose term can't be determined (most company boards don't say). */
  keep_unknown_term: boolean;
  /** Field groups to keep. */
  fields: FieldGroup[];
  /** Hide postings open only to Master's / PhD students. */
  exclude_grad_only: boolean;
  /**
   * "flag" keeps jobs that say they won't sponsor a visa (with a 🛂 flag and a small logistics penalty);
   * "hide" drops them. Only matters when Profile says you need sponsorship now or later.
   */
  no_sponsorship: 'flag' | 'hide';
  /** Same for US-citizenship / clearance-only roles. */
  citizenship_only: 'flag' | 'hide';
}

export type FieldGroup = 'cs' | 'ece' | 'ds';

export const DEFAULT_PREFS: SearchPrefs = {
  terms: ['Summer 2027', 'Fall 2027', 'Spring 2027'],
  keep_unknown_term: true,
  fields: ['cs', 'ece', 'ds'],
  exclude_grad_only: true,
  no_sponsorship: 'flag',
  citizenship_only: 'flag',
};

export function prefsFrom(raw: unknown): SearchPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<SearchPrefs>;
  return {
    terms: Array.isArray(r.terms) && r.terms.length ? r.terms.map(normTerm).filter((t): t is string => !!t) : DEFAULT_PREFS.terms,
    keep_unknown_term: typeof r.keep_unknown_term === 'boolean' ? r.keep_unknown_term : DEFAULT_PREFS.keep_unknown_term,
    fields: Array.isArray(r.fields) && r.fields.length ? r.fields.filter((f): f is FieldGroup => ['cs', 'ece', 'ds'].includes(f)) : DEFAULT_PREFS.fields,
    exclude_grad_only: typeof r.exclude_grad_only === 'boolean' ? r.exclude_grad_only : DEFAULT_PREFS.exclude_grad_only,
    no_sponsorship: r.no_sponsorship === 'hide' ? 'hide' : 'flag',
    citizenship_only: r.citizenship_only === 'hide' ? 'hide' : 'flag',
  };
}

/** Which group each classifier field belongs to. "engineering" (generic technical titles) is kept for any group. */
export const FIELD_GROUP: Record<Field, FieldGroup | null> = {
  hardware: 'ece', rf: 'ece', embedded: 'ece', robotics: 'ece', swe: 'cs', security: 'cs', ai: 'ds', engineering: null,
};

const SEASONS = ['spring', 'summer', 'fall', 'autumn', 'winter'];
function cap(s: string) { return s[0].toUpperCase() + s.slice(1).toLowerCase(); }

/** "summer '27", "2027 Summer", "Fall-2027" → "Summer 2027". */
export function normTerm(s: string): string | null {
  const m = String(s).match(/\b(spring|summer|fall|autumn|winter)\s*[-/]?\s*'?(20)?(\d{2})\b|\b(20\d{2})\s*[-/]?\s*(spring|summer|fall|autumn|winter)\b/i);
  if (!m) return null;
  const season = (m[1] ?? m[5]).toLowerCase();
  const year = m[4] ? m[4] : `20${m[3]}`;
  return `${cap(season === 'autumn' ? 'fall' : season)} ${year}`;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function monthSeason(m: number): string { return m <= 4 ? 'Spring' : m <= 8 ? 'Summer' : 'Fall'; }

/** Every term named in some text: "Summer 2027", "Fall/Spring 2027", "January – May 2027", "Summer & Fall 2027". */
export function termsIn(text: string | null | undefined): string[] {
  if (!text) return [];
  const out = new Set<string>();
  const re = /\b(spring|summer|fall|autumn|winter)\s*[-/]?\s*'?(20)?(\d{2})\b|\b(20\d{2})\s*[-/]?\s*(spring|summer|fall|autumn|winter)\b/gi;
  for (const m of text.matchAll(re)) { const t = normTerm(m[0]); if (t) out.add(t); }
  // "Spring/Summer 2027", "Summer & Fall 2027", "Spring, Summer, or Fall 2027"
  const multi = /\b((?:(?:spring|summer|fall|autumn|winter)\s*(?:\/|&|,|and|or|,\s*or|,\s*and)\s*)+)(spring|summer|fall|autumn|winter)\s*'?(20)?(\d{2})\b/gi;
  for (const m of text.matchAll(multi)) {
    const year = `20${m[4]}`;
    for (const s of m[1].split(/\/|&|,|\band\b|\bor\b/i).map((x) => x.trim()).filter(Boolean)) {
      if (SEASONS.includes(s.toLowerCase())) out.add(`${cap(s.toLowerCase() === 'autumn' ? 'fall' : s)} ${year}`);
    }
  }
  // "January - May 2027", "Jun–Aug 2027"
  const range = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(?:20\d{2}\s*)?(?:-|–|—|to|through)\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*,?\s*(20\d{2})\b/gi;
  for (const m of text.matchAll(range)) {
    const a = MONTHS.indexOf(m[1].toLowerCase().slice(0, 3)) + 1, b = MONTHS.indexOf(m[2].toLowerCase().slice(0, 3)) + 1;
    const mid = Math.round((a + (b < a ? b + 12 : b)) / 2);
    out.add(`${monthSeason(((mid - 1) % 12) + 1)} ${m[3]}`);
  }
  return [...out];
}

/**
 * The terms a job is for. Structured terms win, then the title, then the season label from the list,
 * then the first part of the JD (later parts often mention unrelated dates).
 * "Off-season 2027" (vanshb03's off-season list) means spring or fall of that year.
 */
export function jobTerms(job: { role: string; season?: string | null; terms?: string[] | null; jd_text?: string | null }): { terms: string[]; from: string } {
  const structured = (job.terms ?? []).map(normTerm).filter((t): t is string => !!t);
  if (structured.length) return { terms: structured, from: 'source' };
  const title = termsIn(job.role);
  if (title.length) return { terms: title, from: 'title' };
  const season = job.season ?? '';
  const sy = season.match(/off-?season\s*(20\d{2})/i);
  if (sy) return { terms: [`Spring ${sy[1]}`, `Fall ${sy[1]}`], from: 'list' };
  const fromSeason = termsIn(season);
  if (fromSeason.length) return { terms: fromSeason, from: 'list' };
  const jd = termsIn((job.jd_text ?? '').slice(0, 2500));
  if (jd.length) return { terms: jd, from: 'description' };
  return { terms: [], from: 'unknown' };
}

const GRAD_TITLE = /\b(ph\.?\s?d|doctoral|doctorate|master'?s|m\.?s\.?\s+(intern|student)|graduate (student|research|intern)|mba)\b/i;
const UNDERGRAD = /\b(bachelor'?s?|b\.?s\.?(?![a-z])|b\.?a\.?(?![a-z])|b\.?eng|undergrad\w*|associate'?s|sophomore|junior|senior year|rising (junior|senior)|freshm[ae]n|college students?|pursuing a (four|4)[- ]year)\b/i;
const GRAD_REQ = /\b(currently (enrolled|pursuing)|pursuing|enrolled in|candidate for|working towards?)\b[^.\n]{0,60}\b(ph\.?\s?d|doctoral|doctorate|master'?s|m\.?s\.? (degree|program)|graduate (degree|program))\b/i;

/**
 * True when the posting is only open to Master's / PhD students.
 * `degrees` is SimplifyJobs' structured list (e.g. ["Master's", "PhD"]).
 */
export function gradOnly(job: { role: string; jd_text?: string | null; degrees?: string[] | null }): { gradOnly: boolean; why?: string } {
  const d = (job.degrees ?? []).map((x) => x.toLowerCase());
  if (d.length) {
    const ug = d.some((x) => /bachelor|associate|undergrad/.test(x));
    return ug ? { gradOnly: false } : { gradOnly: true, why: `${job.degrees!.join(' / ')} only` };
  }
  if (GRAD_TITLE.test(job.role) && !UNDERGRAD.test(job.role)) return { gradOnly: true, why: `title says ${job.role.match(GRAD_TITLE)![0]}` };
  const jd = job.jd_text ?? '';
  if (jd && GRAD_REQ.test(jd) && !UNDERGRAD.test(jd)) return { gradOnly: true, why: 'description asks for a graduate program' };
  return { gradOnly: false };
}

const NO_SPONSOR = [
  /\b(not|unable to|cannot|can ?not|won'?t|will not|do(es)? not|are not able to)\s+(provide\s+|offer\s+|support\s+)?(visa\s+|immigration\s+|employment\s+)?sponsor/i,
  /\bno\s+(visa\s+|immigration\s+)?sponsorship\b/i,
  /\bsponsorship\s+(is\s+)?not\s+(available|offered|provided)\b/i,
  /\bwithout\s+(the\s+need\s+for\s+)?(current\s+or\s+future\s+|future\s+)?(visa\s+|employer\s+)?sponsorship\b/i,
  /\b(cpt|opt|f-?1|h-?1b)\b[^.\n]{0,40}\b(not eligible|not accepted|not supported|cannot be considered)\b/i,
];
const CITIZEN = [
  /\b(u\.?s\.?|united states)\s+citizen(ship)?\s+(is\s+)?(required|only)\b/i,
  /\bmust\s+(be|have)\s+(a\s+)?(u\.?s\.?|united states)\s+citizen/i,
  /\b(active|current|ability to obtain|eligible (to|for) (obtain|a))\b[^.\n]{0,30}\b(security\s+)?clearance\b/i,
  /\b(itar|export control)\b[^.\n]{0,80}\b(u\.?s\.? person|citizen)/i,
];

/** Sponsorship / citizenship limits stated in a job description. */
export function sponsorshipSignals(text: string | null | undefined): { noSponsorship: boolean; citizenship: boolean; quote?: string } {
  const t = text ?? '';
  const ns = NO_SPONSOR.map((re) => t.match(re)).find(Boolean);
  const ci = CITIZEN.map((re) => t.match(re)).find(Boolean);
  // "we sponsor visas" / "sponsorship available" next to a negative mention elsewhere: trust the negative only if it's explicit.
  return { noSponsorship: !!ns, citizenship: !!ci, quote: (ns ?? ci)?.[0] };
}

export interface EligibilityInput {
  role: string; season?: string | null; terms?: string[] | null; degrees?: string[] | null; jd_text?: string | null;
  no_sponsorship?: boolean | null; citizenship_required?: boolean | null;
}
export interface Eligibility {
  /** Reason to hide the job, or null to keep it. */
  hidden: string | null;
  field?: Field;
  terms: string[];
  termKnown: boolean;
  noSponsorship: boolean;
  citizenship: boolean;
  /** Short labels shown on the job card, e.g. "🛂 no sponsorship". */
  flags: string[];
}

export function checkEligibility(job: EligibilityInput, prefs: SearchPrefs, who: { needsSponsorship: boolean; citizen: boolean | null }): Eligibility {
  const { terms } = jobTerms(job);
  const sig = sponsorshipSignals(job.jd_text);
  const noSponsorship = !!job.no_sponsorship || sig.noSponsorship;
  const citizenship = !!job.citizenship_required || sig.citizenship;
  const flags: string[] = [];
  const out = (hidden: string | null, field?: Field): Eligibility =>
    ({ hidden, field, terms, termKnown: terms.length > 0, noSponsorship, citizenship, flags });

  const cls = classifyRole(job.role);
  if (!cls.keep) return out(cls.reason ?? 'not an ECE/CS role');
  const group = FIELD_GROUP[cls.field!];
  if (group && !prefs.fields.includes(group)) return out(`${group.toUpperCase()} roles are switched off`, cls.field);

  const wanted = new Set(prefs.terms);
  if (terms.length && !terms.some((t) => wanted.has(t))) return out(`term: ${terms.join(', ')}`, cls.field);
  if (!terms.length && !prefs.keep_unknown_term) return out('term not stated', cls.field);
  if (!terms.length) flags.push('term not stated');

  if (prefs.exclude_grad_only) {
    const g = gradOnly(job);
    if (g.gradOnly) return out(`Master's/PhD only (${g.why})`, cls.field);
  }

  if (noSponsorship && who.needsSponsorship) {
    if (prefs.no_sponsorship === 'hide') return out('no visa sponsorship', cls.field);
    flags.push('🛂 no sponsorship');
  }
  if (citizenship && who.citizen !== true) {
    if (prefs.citizenship_only === 'hide') return out('US citizens only', cls.field);
    flags.push('🇺🇸 citizens only');
  }
  return out(null, cls.field);
}
