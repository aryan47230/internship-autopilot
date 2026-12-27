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
export const UNDERGRAD = /\b(bachelor'?s?|b\.?s\.?(?![a-z])|b\.?a\.?(?![a-z])|b\.?eng|undergrad\w*|associate'?s|sophomore|junior|senior year|rising (junior|senior)|freshm[ae]n|college students?|pursuing a (four|4)[- ]year)\b/i;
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

// Each pattern is tried sentence by sentence. Spelled out with real postings from the
// vanshb03 / SimplifyJobs lists (Q2, Sonatype, Firefly, Stratolaunch, ...); see test/search.test.ts.
const VISA = String.raw`(?:visa|immigration|employment|employer|work|h-?1b|h1-?b)`;
const NO_SPONSOR = [
  // "We are unable to sponsor", "does not provide visa sponsorship", "will not be able to offer sponsorship"
  new RegExp(String.raw`\b(not|unable to|cannot|can ?not|can'?t|won'?t|no longer)\b(?:\s+(?:be|able|to|currently|now|at this time|provide|offer|support|consider|pursue|assist with|for|any|an?|the))*\s+(?:${VISA}[\s-]+)*sponsor`, 'i'),
  // "no visa sponsorship", "no H-1B sponsorship (now or in the future)"
  new RegExp(String.raw`\bno\s+(?:${VISA}[\s-]+)*sponsorship\b`, 'i'),
  // "sponsorship is not available", "visa sponsorship will not be provided", "sponsorship isn't offered"
  /\bsponsorship\s+(?:is|will|would|are)?\s*(?:not|n't|never)\s+(?:be\s+)?(?:available|offered|provided|considered|supported|possible)\b/i,
  /\bsponsorship\s+is\s+unavailable\b/i,
  // "not eligible for visa sponsorship"
  new RegExp(String.raw`\b(?:not\s+|in)eligible\s+for\s+(?:${VISA}[\s-]+)*sponsorship\b`, 'i'),
  // "authorized to work in the U.S. without sponsorship", "without the need for current or future employer sponsorship"
  /\bwithout\b[^.\n]{0,50}\bsponsorship\b/i,
  // "who now or in the future require sponsorship will not be considered", "must not require sponsorship"
  /\b(?:now\s+or\s+in\s+the\s+future|now\s+or\s+future|currently\s+or\s+in\s+the\s+future|must\s+not|do(?:es)?\s+not|will\s+not)\s+(?:\w+\s+){0,3}?(?:require|need)s?\s+(?:\w+\s+){0,2}?sponsorship\b/i,
  // "unrestricted authorization to work", "authorized to work ... on an unrestricted basis", "permanent work authorization"
  /\bunrestricted\s+(?:(?:u\.?s\.?|united states|work|employment)\s+)*(?:work\s+)?authori[sz]ation\b|\bon\s+an?\s+unrestricted\s+basis\b|\bpermanent\s+(?:work|employment)\s+authori[sz]ation\b/i,
  // "CPT/OPT candidates are not eligible", "we cannot accept F-1 students"
  /\b(cpt|opt|f-?1|h-?1b|j-?1|student visas?)\b[^.\n]{0,50}\b(not eligible|ineligible|not accepted|not supported|not considered|cannot be considered|will not be considered)\b/i,
  /\b(not|unable to|cannot)\s+(?:be\s+)?(?:able\s+to\s+)?(?:accept|hire|consider|support)\b[^.\n]{0,40}\b(cpt|opt|f-?1|h-?1b|j-?1|student visas?)\b/i,
];
const CITIZEN = [
  // "U.S. citizenship is required", "US citizens only", "US Citizenship Required"
  /\b(?:u\.?\s?s\.?|united states|american)\s+citizen(?:ship|s)?\s+(?:is\s+|status\s+is\s+)?(?:required|only|a\s+(?:must|requirement))\b/i,
  // "requires U.S. citizenship", "Only U.S. citizens"
  /\b(?:requires?|only)\s+(?:(?:u\.?\s?s\.?|united states|american)\s+)citizen/i,
  // "must be a U.S. citizen (or green card holder)", "applicants must be US citizens", "must be a citizen of the United States"
  /\bmust\s+(?:be|have|hold|possess)\s+(?:an?\s+)?(?:(?:u\.?\s?s\.?|united states|american)\s+citizen|citizen(?:ship)?\s+(?:of|in)\s+the\s+(?:u\.?\s?s\.?|united states))/i,
  // "U.S. citizen or (lawful) permanent resident (is) required", "green card holders only"
  /\b(?:citizens?|permanent residents?|green card holders?)\b[^.\n]{0,40}\b(?:required|only|eligible to apply)\b(?![^.\n]{0,20}\?)/i,
  // "must be a U.S. person" (ITAR / EAR)
  /\bmust\s+(?:be|qualify as)\s+an?\s+u\.?\s?s\.?\s+person\b/i,
  /\b(itar|international traffic in arms|export[\s-]control(?:led|s)?)\b[^.\n]{0,120}\b(u\.?\s?s\.?\s+persons?|citizens?|permanent residents?)\b/i,
  // Security clearance requirements
  /\b(active|current|ability to (?:obtain|acquire|get)|able to (?:obtain|acquire)|eligib(?:le|ility) (?:to|for) (?:obtain|a|an)|must (?:obtain|hold|have|possess))\b[^.\n]{0,60}\b(security\s+)?clearance\b/i,
  /\b(secret|top secret|ts\/sci|ts-sci|dod|doe\s+q|public trust)\s+(?:security\s+)?clearance\b[^.\n]{0,40}\b(required|needed|is a must)\b/i,
  // Workday headers such as "Minimum Clearance Required to Start: Public Trust" (but not ": None")
  /\bclearance\s+required(?:\s+to\s+start)?\s*:\s*(?!none\b|n\/?a\b|not\b)[a-z]/i,
  /(?<!\bno\s+(?:security\s+)?|\bnot\s+(?:security\s+)?)\b(?:security\s+)?clearance\s+(?:is\s+)?required\b(?!\s*(?:to\s+start\s*)?:)/i,
];
// Sentences that only say what a company *doesn't* discriminate on, or that ask a question.
const BOILERPLATE = /\b(without regard to|regardless of|discriminat|equal (?:employment )?opportunity|protected (?:status|characteristic)|may be required for (?:some|certain)|e-?verify)\b/i;
const OFFERS = [
  /\b(?:we|company|employer)\s+(?:will\s+|can\s+|do(?:es)?\s+)?(?:provide|offer|support|sponsor)s?\s+(?:\w+\s+){0,2}?(?:visa|h-?1b)?\s*sponsor/i,
  /\b(?:visa|h-?1b|immigration)\s+sponsorship\s+(?:is\s+)?(?:available|offered|provided|possible)\b/i,
  /\bopen to (?:candidates|applicants) (?:who|that) (?:will )?require sponsorship\b/i,
];

function sentences(text: string): string[] {
  // Split after "word." but not inside abbreviations such as "U.S." or "8 U.S.C.".
  return text.split(/(?<=[!?;])\s+|(?<=[a-z0-9)]{2}\.)\s+|\n+|•/).map((s) => s.trim()).filter(Boolean);
}

function firstMatch(text: string, res: RegExp[]): string | undefined {
  for (const s of sentences(text)) {
    if (BOILERPLATE.test(s) || /\?\s*$/.test(s)) continue;
    for (const re of res) { const m = s.match(re); if (m) return m[0]; }
  }
  return undefined;
}

/** Sponsorship / citizenship limits stated in a job description. */
export function sponsorshipSignals(text: string | null | undefined): { noSponsorship: boolean; citizenship: boolean; offers: boolean; quote?: string } {
  const t = (text ?? '').replace(/[‘’]/g, "'").replace(/ /g, ' ');
  const ns = firstMatch(t, NO_SPONSOR);
  const ci = firstMatch(t, CITIZEN);
  const offers = !ns && !ci && sentences(t).some((s) => !/\?\s*$/.test(s) && OFFERS.some((re) => re.test(s)));
  return { noSponsorship: !!ns, citizenship: !!ci, offers, quote: ns ?? ci };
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

/**
 * One posting often shows up as several rows: the SimplifyJobs entry, the vanshb03 entry and the
 * company's own board, each with a slightly different title or location string. Only one of them
 * may carry the 🛂 / 🇺🇸 marker or the JD sentence, so the limit is shared across rows that are
 * the same posting: same ATS job id, or same company + title + city.
 */
export function postingKeys(job: { company?: string | null; role: string; location?: string | null; apply_url?: string | null }): string[] {
  const keys: string[] = [];
  const u = postingUrlKey(job.apply_url);
  if (u) keys.push(u);
  if (job.company) {
    const norm = (s: string) => s.toLowerCase()
      .replace(/\b(inc|llc|ltd|corp|corporation|co|company|technologies|technology|labs|industries)\b\.?/g, ' ')
      .replace(/\b(spring|summer|fall|autumn|winter|20\d\d|internships?|interns?|co-?ops?|usa?)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ').trim();
    const city = norm((job.location ?? '').split(/[;|\n,]/)[0] ?? '');
    const role = norm(job.role);
    if (role) keys.push(`t:${norm(job.company)}|${role}|${city}`);
  }
  return keys;
}

/** The ATS's own id for a posting, from any of the URL shapes the lists and boards use. */
export function postingUrlKey(url: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  const gh = u.searchParams.get('gh_jid') ?? (host.endsWith('greenhouse.io') ? (u.searchParams.get('token') ?? parts[parts.indexOf('jobs') + 1]) : null);
  if (gh && /^\d+$/.test(gh)) return `gh:${gh}`;
  const uuid = parts.find((p) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p));
  if (uuid && /lever\.co$/.test(host)) return `lever:${uuid.toLowerCase()}`;
  if (uuid && host === 'jobs.ashbyhq.com') return `ashby:${uuid.toLowerCase()}`;
  if (host.endsWith('myworkdayjobs.com') && parts.includes('job')) return `wd:${host.split('.')[0]}:${parts.at(-1)!.toLowerCase()}`;
  return `url:${host}${u.pathname.replace(/\/(apply|application)\/?$/i, '').replace(/\/$/, '').toLowerCase()}`;
}

/**
 * OR the sponsorship / citizenship limits across rows of the same posting. Returns, for each input
 * row (same order), whether any row of its posting says no sponsorship / citizens only.
 */
export function shareSponsorship<T extends { company?: string | null; role: string; location?: string | null; apply_url?: string | null }>(
  rows: T[], own: (row: T) => { noSponsorship: boolean; citizenship: boolean },
): { noSponsorship: boolean; citizenship: boolean }[] {
  const parent = rows.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const byKey = new Map<string, number>();
  rows.forEach((r, i) => {
    for (const k of postingKeys(r)) {
      const j = byKey.get(k);
      if (j === undefined) byKey.set(k, i); else parent[find(i)] = find(j);
    }
  });
  const mine = rows.map(own);
  const group = new Map<number, { noSponsorship: boolean; citizenship: boolean }>();
  mine.forEach((m, i) => {
    const g = group.get(find(i)) ?? { noSponsorship: false, citizenship: false };
    group.set(find(i), { noSponsorship: g.noSponsorship || m.noSponsorship, citizenship: g.citizenship || m.citizenship });
  });
  return rows.map((_, i) => group.get(find(i))!);
}
