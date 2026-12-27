/**
 * "Specially curated": jobs worth applying to today, with every roadblock we have hit checked first.
 *
 * A job is curated only when ALL of these hold (each failure becomes a short "blocker" label):
 *  1. New, not a repost: first posted within the last N days (default 7). "First posted" is the earliest of
 *     every sighting we have: the GitHub lists, the employer's own system (Greenhouse first_published,
 *     Ashby/Lever publish time, SuccessFactors "Date", Workday start date), and earlier copies of the same
 *     posting for the same hiring cycle (lists re-add old postings with a fresh date).
 *     A title still naming last year ("US 2026 Hardware Intern" for a 2027 search) is a stale repost too.
 *  2. Open to undergrads: not Master's/PhD-only, not a "graduate intern", not "senior PhD students".
 *  3. Work authorization: no "won't sponsor", no US-citizen / green card / clearance / ITAR / "U.S. person"
 *     requirement, not a defense or export-controlled employer, and (when you need sponsorship later) the
 *     application form does not ask "Will you require sponsorship now or in the future?" (a knockout question
 *     that rejected applications automatically at Yazaki and SPX even though the postings never mentioned it).
 *  4. Other roadblocks we have hit: a graduation window that excludes your graduation date ("graduating
 *     between June and December 2027"), a GPA minimum above yours, a location outside the US, closed postings,
 *     and anything your search filters already hide (term, field).
 */
import { gradOnly, jobTerms, sponsorshipSignals } from './eligibility.ts';

export interface PostingMeta {
  /** Earliest date the employer's own system shows for this posting (ISO string). */
  posted_at?: string | null;
  /** Where that date came from, e.g. "greenhouse first_published". */
  posted_from?: string;
  /** Application form questions, when the ATS exposes them (Greenhouse). */
  questions?: string[];
}

export interface CurationJob {
  company?: string | null;
  role: string;
  location?: string | null;
  season?: string | null;
  terms?: string[] | null;
  degrees?: string[] | null;
  jd_text?: string | null;
  no_sponsorship?: boolean | null;
  citizenship_required?: boolean | null;
  is_closed?: boolean | null;
  filter_reason?: string | null;
  hidden_reason?: string | null;
  first_seen_anywhere?: Date | string | null;
  date_posted?: Date | string | null;
  posting_meta?: PostingMeta | null;
}

export interface CurationProfile {
  /** Needs a visa sponsor now or later (F-1 students on CPT/OPT: true). */
  needsSponsorship: boolean;
  citizen: boolean | null;
  gradMonth?: number | null;   // 1-12
  gradYear?: number | null;
  gpa?: number | null;
}

export interface CurationOptions {
  now?: Date;
  /** "New" means first posted within this many days. */
  freshDays?: number;
  /** The hiring cycle you're searching (lowest year of your wanted terms), e.g. 2027. */
  targetYear?: number;
  /** Earliest sighting of another copy of this posting in the same hiring cycle (see earlierSightings). */
  earlierSighting?: Date | null;
}

export interface Curation {
  curated: boolean;
  blockers: string[];
  /** Best estimate of when the posting first went up. */
  originalPostedAt: Date | null;
  /** Things to double-check that don't block the job (unknown GPA rule, etc.). */
  notes: string[];
}

const DAY = 86_400_000;
const MONTH_IDX: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const SEASON_MONTH: Record<string, number> = { spring: 5, summer: 8, fall: 12, autumn: 12, winter: 12 };

function toDate(v: Date | string | null | undefined): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** The earliest date this posting is known to have been up. */
export function originalPostedAt(job: CurationJob, earlierSighting?: Date | null): Date | null {
  const ds = [toDate(job.first_seen_anywhere), toDate(job.date_posted), toDate(job.posting_meta?.posted_at), earlierSighting ?? null]
    .filter((d): d is Date => !!d);
  return ds.length ? new Date(Math.min(...ds.map((d) => d.getTime()))) : null;
}

// ---------- 2. undergrad ----------
const GRAD_ONLY_EXTRA = [
  /\bgraduate\s+intern(ship)?\b/i,
  /\b(currently|actively)?\s*pursuing\s+an?\s+(graduate|master'?s|ph\.?\s?d\.?|doctoral)\s+degree\b/i,
  /\b(senior\s+)?ph\.?\s?d\.?\s+(students?|candidates?)\b[^.\n]{0,40}\b(ideal|preferred|required|only|sought)\b/i,
  /\b(ideal|ideal candidates?|we are looking for)\b[^.\n]{0,40}\b(senior\s+)?ph\.?\s?d\.?\s+(students?|candidates?)\b/i,
  /\blooking for an?\s+graduate student\b/i,
];
const UNDERGRAD_OK = /\b(bachelor'?s|undergrad\w*|b\.?s\.?\s+(or|\/)\s+m\.?s\.?|sophomores?|juniors?|rising (junior|senior)s?)\b/i;

export function gradOnlyReason(job: CurationJob): string | null {
  const g = gradOnly(job);
  if (g.gradOnly) return `grad students only (${g.why})`;
  const text = `${job.role}\n${(job.jd_text ?? '').slice(0, 6000)}`;
  for (const re of GRAD_ONLY_EXTRA) {
    const m = text.match(re);
    if (m && !UNDERGRAD_OK.test(text)) return `grad students only ("${m[0].trim()}")`;
  }
  return null;
}

// ---------- 3. work authorization ----------
/** Employers whose internships are almost always export-controlled or need US citizenship / clearance. */
export const EXPORT_CONTROLLED_EMPLOYERS = [
  'lockheed', 'northrop', 'raytheon', 'rtx', 'general dynamics', 'l3harris', 'bae systems', 'leidos', 'saic',
  'booz allen', 'anduril', 'huntington ingalls', 'lincoln laboratory', 'mit lincoln', 'sandia', 'los alamos',
  'lawrence livermore', 'national laboratory', 'caci', 'sierra nevada', 'aerovironment', 'rocketdyne',
  'textron', 'collins aerospace', 'mantech', 'peraton', 'shield ai',
  'spx communication', 'tci international', 'applied research associates', 'johns hopkins apl', 'mitre',
];
const EXPORT_TEXT = /\b(itar|ear[- ]controlled|export[- ]control(led|s)?|u\.?\s?s\.?\s+persons?\b|communications intelligence|comint|sigint)\b/i;

/** The application form asks whether you'll need sponsorship later: auto-rejection risk for F-1 students. */
export function futureSponsorQuestion(meta: PostingMeta | null | undefined): string | null {
  for (const q of meta?.questions ?? []) {
    if (/sponsor/i.test(q) && /(future|any time|at any point|now or|will you (now|ever)|ever require)/i.test(q)) return q;
  }
  return null;
}

// ---------- 4. other roadblocks ----------
const MONTH = String.raw`(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?`;
const WHEN = String.raw`(?:${MONTH}\s*,?\s*|(spring|summer|fall|autumn|winter)\s+)?(20\d{2})`;

/** Graduation window stated in the JD, as [from, to] month numbers (year*12+month). */
export function graduationWindow(text: string | null | undefined): { from: number | null; to: number | null; quote: string } | null {
  if (!text) return null;
  const t = text.replace(/[–—]/g, '-');
  const re = new RegExp(String.raw`graduat\w*[^.\n]{0,60}?\b(?:between|from)\s+${WHEN}\s*(?:and|to|-|through)\s+${WHEN}`, 'i');
  const m = t.match(re);
  if (m) return { from: ym(m[1], m[2], m[3], 'start'), to: ym(m[4], m[5], m[6], 'end'), quote: m[0] };
  const by = new RegExp(String.raw`graduat\w*[^.\n]{0,40}?\b(?:no later than|by|before)\s+${WHEN}`, 'i');
  const b = t.match(by);
  if (b) return { from: null, to: ym(b[1], b[2], b[3], 'end'), quote: b[0] };
  return null;
}

function ym(month: string | undefined, season: string | undefined, year: string, edge: 'start' | 'end'): number {
  const y = Number(year);
  if (month) return y * 12 + (MONTH_IDX[month.slice(0, 3).toLowerCase()] ?? (edge === 'start' ? 1 : 12));
  if (season) return y * 12 + (edge === 'start' ? Math.max(1, SEASON_MONTH[season.toLowerCase()] - 4) : SEASON_MONTH[season.toLowerCase()]);
  return y * 12 + (edge === 'start' ? 1 : 12);
}

export function gpaMinimum(text: string | null | undefined): number | null {
  const m = (text ?? '').match(/\b(?:minimum|min\.?|at least|cumulative)\s+(?:cumulative\s+)?(?:gpa|g\.p\.a\.)\s*(?:of|:)?\s*(\d\.\d{1,2})\b|\b(?:gpa|g\.p\.a\.)\s*(?:of\s*)?(\d\.\d{1,2})\s*(?:\/\s*4\.0\s*)?(?:or\s+(?:higher|above|better)|minimum|\+|required)/i);
  return m ? Number(m[1] ?? m[2]) : null;
}

const US_STATE = /(?:^|,\s*|\s)(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/;
const US_WORDS = /united states|\busa?\b|\bnyc\b|\bsf\b|new york|california|texas|massachusetts|illinois/i;
const PROVINCE = /,\s*(ON|BC|QC|AB|MB|NS)\b/;
const FOREIGN = /\b(canada|ontario|quebec|british columbia|alberta|united kingdom|\buk\b|england|scotland|london|ireland|germany|france|netherlands|india|china|japan|korea|singapore|taiwan|israel|mexico|brazil|australia|switzerland|sweden|poland|italy|spain|tunisia|philippines|vietnam)\b/i;
export function outsideUS(location: string | null | undefined): boolean {
  if (!location) return false;
  const loc = location.replace(PROVINCE, ' ');
  const us = US_STATE.test(loc) || US_WORDS.test(loc);
  return (FOREIGN.test(location) || PROVINCE.test(location)) && !us;
}

/** A year in the title older than the cycle you're searching ("US 2026 Hardware Intern" for Summer 2027). */
export function staleTitleYear(role: string, targetYear: number | undefined, terms: string[]): number | null {
  if (!targetYear) return null;
  const years = [...role.matchAll(/\b(20\d{2})\b/g)].map((m) => Number(m[1]));
  if (!years.length) return null;
  const newest = Math.max(...years);
  // A posting for your cycle that also names an older year ("Fall 2026 - Spring 2027") is fine.
  if (newest >= targetYear || terms.some((t) => Number(t.slice(-4)) >= targetYear && t.includes(String(newest)))) return null;
  return newest;
}

export function curate(job: CurationJob, me: CurationProfile, opts: CurationOptions = {}): Curation {
  const now = opts.now ?? new Date();
  const fresh = opts.freshDays ?? 7;
  const blockers: string[] = [];
  const notes: string[] = [];
  const jd = job.jd_text ?? '';

  // 1. New, not a repost
  const original = originalPostedAt(job, opts.earlierSighting);
  if (original && now.getTime() - original.getTime() > fresh * DAY) {
    const listed = toDate(job.first_seen_anywhere);
    const relisted = listed && now.getTime() - listed.getTime() <= fresh * DAY;
    blockers.push(relisted ? `repost: first posted ${fmt(original)}` : `posted ${fmt(original)} (older than ${fresh} days)`);
  }
  const { terms } = jobTerms(job);
  const stale = staleTitleYear(job.role, opts.targetYear, terms);
  if (stale) blockers.push(`repost: title still says ${stale}`);

  // 2. Undergrad
  const grad = gradOnlyReason(job);
  if (grad) blockers.push(grad);

  // 3. Work authorization
  const sig = sponsorshipSignals(jd);
  if (me.needsSponsorship && (job.no_sponsorship || sig.noSponsorship)) blockers.push('no visa sponsorship');
  if (me.citizen !== true && (job.citizenship_required || sig.citizenship)) blockers.push('US citizens / clearance only');
  const co = (job.company ?? '').toLowerCase();
  const defense = EXPORT_CONTROLLED_EMPLOYERS.find((d) => new RegExp(`\\b${d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(co));
  if (me.citizen !== true && (defense || EXPORT_TEXT.test(jd))) blockers.push('export-controlled / defense work');
  const q = me.needsSponsorship ? futureSponsorQuestion(job.posting_meta) : null;
  if (q) blockers.push('form asks about future sponsorship (auto-reject risk)');

  // 4. Other roadblocks
  const win = graduationWindow(jd);
  if (win && me.gradYear) {
    const mine = me.gradYear * 12 + (me.gradMonth ?? 5);
    if ((win.to != null && mine > win.to) || (win.from != null && mine < win.from)) blockers.push(`graduation window excludes yours ("${win.quote.slice(0, 70)}")`);
  }
  const gpa = gpaMinimum(jd);
  if (gpa != null) {
    if (me.gpa != null && me.gpa < gpa) blockers.push(`GPA minimum ${gpa}`);
    else if (me.gpa == null) notes.push(`needs GPA ≥ ${gpa}`);
  }
  if (outsideUS(job.location)) blockers.push('outside the US');
  if (job.is_closed) blockers.push('closed');
  if (job.filter_reason) blockers.push(`filtered: ${job.filter_reason}`);
  if (job.hidden_reason) blockers.push(job.hidden_reason);
  if (!original) notes.push('posting date unknown');

  return { curated: blockers.length === 0 && !!original, blockers, originalPostedAt: original, notes };
}

/** Profile fields curate() needs. */
export function curationProfile(p: any): CurationProfile {
  const wa = p?.work_authorization ?? {};
  const edu = (p?.education ?? [])[0] ?? {};
  const gm = edu.grad_month ? MONTH_IDX[String(edu.grad_month).slice(0, 3).toLowerCase()] ?? null : null;
  const gpa = edu.gpa ? Number(String(edu.gpa).match(/\d\.\d+/)?.[0]) : NaN;
  return {
    needsSponsorship: !!(wa.needs_sponsorship_now || wa.needs_sponsorship_future),
    citizen: typeof wa.citizen === 'boolean' ? wa.citizen : null,
    gradMonth: gm, gradYear: edu.grad_year ? Number(edu.grad_year) : null,
    gpa: Number.isFinite(gpa) ? gpa : null,
  };
}

/**
 * For each row, the earliest first sighting of another copy of the same posting in the same hiring cycle
 * (same company + title once years, seasons and "intern" are stripped; term years overlap or are unknown).
 * Closed copies count: lists often close the old row and add the same job again with a new date.
 */
export function earlierSightings<T extends { company?: string | null; role: string; terms?: string[] | null; season?: string | null; jd_text?: string | null; first_seen_anywhere?: Date | string | null }>(rows: T[]): (Date | null)[] {
  const key = (r: T) => {
    const n = (s: string) => s.toLowerCase()
      .replace(/\b(inc|llc|ltd|corp|corporation|co|company|technologies|technology|labs|industries|group)\b\.?/g, ' ')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\b(spring|summer|fall|autumn|winter|20\d\d|internships?|interns?|co-?ops?|usa?|us)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ').trim();
    return `${n(r.company ?? '')}|${n(r.role)}`;
  };
  const years = (r: T) => new Set(jobTerms({ role: r.role, season: r.season, terms: r.terms, jd_text: null }).terms.map((t) => Number(t.slice(-4))));
  const groups = new Map<string, { i: number; at: number; ys: Set<number> }[]>();
  rows.forEach((r, i) => {
    const at = toDate(r.first_seen_anywhere)?.getTime();
    if (at == null) return;
    const k = key(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push({ i, at, ys: years(r) });
  });
  const out: (Date | null)[] = rows.map(() => null);
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    for (const a of g) {
      let best: number | null = null;
      for (const b of g) {
        if (b.i === a.i || b.at >= a.at) continue;
        const overlap = !a.ys.size || !b.ys.size || [...a.ys].some((y) => b.ys.has(y));
        if (overlap && (best == null || b.at < best)) best = b.at;
      }
      if (best != null) out[a.i] = new Date(best);
    }
  }
  return out;
}
