/** Which jobs are worth an alert. Everything here is a plain rule, so a decision takes no time and costs nothing. */
import { checkEligibility, classifyRole, prefsFrom, sponsorshipSignals, type SearchPrefs } from '@autopilot/core';
import { CITIZENS, DEFENSE_JOB, defenseEmployer, NO_SPONSOR, shareLimits, VISA_REASONS, visaLimits } from './visa.ts';
import { inMyFields, OTHER_FIELD } from './fields.ts';
import { getSetting, type Db, type Sponsorship } from '@autopilot/db';

const INTERN = /\b(interns?|internships?|co-?ops?)\b/i;
const STUDENT = /\bstudents?\b/i;
/** "Student Success Advisor" and "Internship Program Manager" are full-time jobs about students. */
const ABOUT_STUDENTS = /\bstudents?\s+(success|affairs|services?|life|loans?|housing|experience|engagement|support|recruit\w*|outreach|advis\w*|accounts?|financ\w*|health|transport\w*)\b/i;
const RUNS_PROGRAM = /\b(interns?|internships?|co-?ops?|students?|university|campus)\s+(programs?\s+|talent\s+)?(manager|coordinator|recruiter|recruiting|director|specialist|lead)\b/i;

/** Intern, co-op or student role, by its title or by the source's own job type (such as "Internship"). */
export function isInternRole(title: string, meta = ''): boolean {
  if (RUNS_PROGRAM.test(title) || (ABOUT_STUDENTS.test(title) && !INTERN.test(title))) return false;
  return INTERN.test(title) || STUDENT.test(title) || INTERN.test(meta) || STUDENT.test(meta);
}

const STATES = 'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY';
const STATE_NAMES = 'Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming';
const US = new RegExp(String.raw`\b(United States|USA|U\.S\.A?\.?|US)\b|\b(${STATE_NAMES})\b|\b(${STATES})\b(?!\w)|\b(San Francisco|Bay Area|SF|NYC|Los Angeles|Seattle|Boston|Chicago|Austin|Atlanta|Denver|San Diego|San Jose|Palo Alto|Mountain View|Sunnyvale|Santa Clara|Menlo Park|Pittsburgh|Philadelphia|Houston|Dallas|Miami|Detroit|Phoenix)\b`);
const ABROAD = /\b(Canada|Toronto|Vancouver|Montr[eé]al|Ottawa|Waterloo|Calgary|Ontario|Qu[eé]bec|British Columbia|Alberta|Mexico|Brazil|S[aã]o Paulo|Argentina|Colombia|Chile|United Kingdom|UK|England|Scotland|London|Cambridge, (UK|England)|Manchester|Edinburgh|Ireland|Dublin|Germany|Berlin|Munich|M[uü]nchen|France|Paris|Netherlands|Amsterdam|Belgium|Brussels|Spain|Madrid|Barcelona|Portugal|Lisbon|Italy|Milan|Rome|Switzerland|Zurich|Z[uü]rich|Austria|Vienna|Poland|Warsaw|Krak[oó]w|Czech\w*|Prague|Romania|Bucharest|Hungary|Budapest|Bulgaria|Sofia|Greece|Athens|Serbia|Belgrade|Ukraine|Sweden|Stockholm|Norway|Oslo|Denmark|Copenhagen|Finland|Helsinki|Estonia|Lithuania|Latvia|Israel|Tel Aviv|Turkey|Istanbul|UAE|Dubai|Abu Dhabi|Saudi Arabia|Riyadh|Egypt|Cairo|Nigeria|Kenya|South Africa|India|Bengaluru|Bangalore|Hyderabad|Mumbai|Pune|Delhi|Gurgaon|Gurugram|Chennai|Noida|Pakistan|Bangladesh|China|Beijing|Shanghai|Shenzhen|Hong Kong|Taiwan|Taipei|Hsinchu|Japan|Tokyo|South Korea|Korea|Seoul|Singapore|Malaysia|Kuala Lumpur|Penang|Thailand|Bangkok|Vietnam|Hanoi|Ho Chi Minh|Indonesia|Jakarta|Philippines|Manila|Australia|Sydney|Melbourne|New Zealand|Auckland|Lausanne|Geneva|Gen[eè]ve|Bern|Basel|Lyon|Toulouse|Grenoble|Hamburg|Frankfurt|Stuttgart|Cologne|K[oö]ln|D[uü]sseldorf|Darmstadt|Karlsruhe|Heidelberg|Leipzig|Dresden|Eindhoven|Rotterdam|Delft|Utrecht|Leuven|Luxembourg|Malta|Cyprus|Croatia|Zagreb|Slovenia|Slovakia|Iceland|Georgia, Tbilisi|Tbilisi|Armenia|Yerevan|Kazakhstan|Sri Lanka|Colombo|Nepal|Kathmandu|Peru|Lima|Uruguay|Costa Rica|Mississauga|Markham|Kitchener|Edmonton|Winnipeg|Halifax|Burnaby|EMEA|APAC|LATAM|Europe)\b/i;

/** "Darmstadt, DE" is Germany; only these are Delaware. */
const DELAWARE = /\b(Wilmington|Newark|Dover|New Castle|Lewes|Middletown|Delaware)\b/i;
const notDelaware = (l: string) => (DELAWARE.test(l) ? l : l.replace(/\bDE\b/g, 'Germany'));
/** Title styles used in German-speaking countries. */
const GERMAN_TITLE = /\bworking student\b|\bwerkstudent|\([fmwdxi](\s*[/|]\s*[fmwdxi*]){2,}\)/i;
/** Fields the shared classifier lets through on one technical-sounding word ("planning", "architect", "technology"). */
const NOT_TECHNICAL = /\b(financial|architectural|architecture intern(ship)?$|naval architecture|landscape|interior|urban|land|event|democracy|policy|law|wealth|tax|construction|supplier|merchandis\w*)\b/i;
const TECHNICAL = /\b(software|firmware|hardware|embedded|electrical|computer|data|machine learning|ml|ai|developer|fpga|asic)\b/i;

/** False only when a location names somewhere abroad and nowhere in the US. Unclear locations are kept. */
export const couldBeInUS = (location: string | null | undefined) => !location || US.test(notDelaware(location)) || !ABROAD.test(notDelaware(location));

const SENTENCE = /(?<=[!?;])\s+|(?<=[a-z0-9)]{2}\.)\s+|\n+|•/;
const GRADUATION = /\b(graduat(e|es|ing|ion)|degree (?:completion|conferral))\b/i;

/** "Graduating Spring 2028" is not the internship's term, so take years out of those sentences before looking for one. */
const withoutGradDates = (text: string | null | undefined) =>
  (text ?? '').split(/(\n+|(?<=[a-z0-9)]{2}\.)\s+)/).map((s) => (GRADUATION.test(s) ? s.replace(/\b20\d\d\b/g, '') : s)).join('');

/**
 * The graduation years a description asks for, when it states them ("graduating between December 2026
 * and June 2028", "graduation date of 2028 or later"). Null when it doesn't.
 */
export function gradYears(text: string | null | undefined): { min: number; max: number } | null {
  for (const s of (text ?? '').split(SENTENCE)) {
    if (!GRADUATION.test(s)) continue;
    const years = [...s.matchAll(/\b(20[2-3]\d)\b/g)].map((m) => Number(m[1]));
    if (!years.length) continue;
    const min = Math.min(...years), max = Math.max(...years);
    if (/\b(or later|or after|onwards?|and later|and beyond|or beyond|no earlier than|not before|after|later than)\b/i.test(s) && !/\bno later than\b/i.test(s)) return { min, max: 2099 };
    if (/\b(or earlier|or before|by|before|no later than|prior to)\b/i.test(s) && years.length === 1) return { min: 2000, max };
    return { min, max };
  }
  return null;
}

export type Track = 'software' | 'hardware' | 'systems';
/** Which of your ready-made resumes fits the title best. */
export function trackOf(role: string): Track {
  const f = classifyRole(role).field;
  if (f === 'hardware' || f === 'rf' || f === 'embedded') return 'hardware';
  if (f === 'robotics' || /\b(c\+\+|kernel|compilers?|operating systems?|distributed|systems (software|programming|engineer)|low[- ]latency|infrastructure|hpc|high[- ]performance)\b/i.test(role)) return 'systems';
  return 'software';
}

export interface Rules { prefs: SearchPrefs; who: { needsSponsorship: boolean; citizen: boolean | null }; gradYear: number | null; usOnly: boolean }

/**
 * Your saved search settings and profile. Visa limits hide a job here unless you chose "flag" yourself,
 * because an alert for a job you can't take wastes the minutes that matter.
 */
export function loadRules(db: Db): Rules {
  const raw = getSetting<Record<string, unknown>>(db, 'search_prefs', {});
  const p = db.prepare('select work_auth, education from profile where id = 1').get() as { work_auth: string; education: string } | undefined;
  const us = p ? JSON.parse(p.work_auth).US ?? {} : {};
  const year = p ? Number(JSON.parse(p.education)[0]?.grad_year) : NaN;
  return {
    prefs: prefsFrom({ no_sponsorship: 'hide', citizenship_only: 'hide', ...raw }),
    who: { needsSponsorship: p ? !!(us.needs_sponsorship_now || us.needs_sponsorship_future) : true, citizen: us.citizen ?? null },
    gradYear: Number.isInteger(year) ? year : null,
    usOnly: getSetting(db, 'us_only', true),
  };
}

export interface Candidate {
  company?: string; role: string; meta?: string; location?: string | null; description?: string | null; season?: string | null; terms?: string[] | null;
  degrees?: string[] | null; no_sponsorship?: boolean; citizenship_required?: boolean;
}
export interface Verdict { hidden: string | null; terms: string[]; track: Track; sponsorship: Sponsorship; quote: string | null }

export function judge(c: Candidate, r: Rules): Verdict {
  // Visa limits are read here, by the strict rules in visa.ts, so the shared check is told they don't matter.
  const e = checkEligibility({ ...c, no_sponsorship: false, citizenship_required: false, jd_text: withoutGradDates(c.description) }, r.prefs, { needsSponsorship: false, citizen: true });
  const limits = visaLimits(c.description), stated = (reason: string) => limits.find((l) => l.reason === reason);
  const us = stated(CITIZENS), refused = !!stated(NO_SPONSOR) || !!c.no_sponsorship;
  const sponsorship: Sponsorship = us?.sponsorship ?? (c.citizenship_required ? 'citizens_only' : refused ? 'refuses' : sponsorshipSignals(c.description).offers ? 'offers' : 'unknown');
  const visa = r.who.needsSponsorship && refused && r.prefs.no_sponsorship === 'hide' ? NO_SPONSOR
    : r.who.citizen === true || r.prefs.citizenship_only !== 'hide' ? null
      : us || c.citizenship_required ? CITIZENS : r.who.needsSponsorship && c.company && defenseEmployer(c.company) ? DEFENSE_JOB : null;
  const years = r.prefs.terms.map((t) => t.slice(-4));
  const named: string[] = c.role.match(/\b20\d\d\b/g) ?? [];
  const grad = gradYears(c.description);
  const hidden = !isInternRole(c.role, c.meta) ? 'not an internship'
    : named.length && !named.some((y) => years.includes(y)) ? `for ${named.join(', ')}`
      : r.usOnly && (!couldBeInUS(c.location) || (GERMAN_TITLE.test(c.role) && !US.test(notDelaware(c.location ?? '')))) ? 'outside the US'
        : NOT_TECHNICAL.test(c.role) && !TECHNICAL.test(c.role) ? 'not an ECE/CS role'
          : inMyFields(c.role, c.description) === false ? OTHER_FIELD
          : e.hidden ?? visa ?? (grad && r.gradYear && (r.gradYear < grad.min || r.gradYear > grad.max) ? 'asks for a different graduation year' : null);
  return { hidden, terms: e.terms, track: trackOf(c.role), sponsorship, quote: (us ?? limits[0])?.quote.slice(0, 500) ?? null };
}

/** A limit saved without a quote came from a job list. One with a quote was read from the text, which is read again. */
export const listed = (j: { sponsorship: string; sponsorship_quote: string | null; description: string | null }) => {
  const kept = !j.sponsorship_quote || !j.description;
  return { no_sponsorship: kept && j.sponsorship === 'refuses', citizenship_required: kept && (j.sponsorship === 'citizens_only' || j.sponsorship === 'clearance') };
};
/** Change this when a rule changes, so every saved job is judged again. */
export const RULES_VERSION = 2;

/** Apply the rules to open jobs saved earlier (such as imported ones). A reason already there stays, except the field and visa rules' own. */
export async function rejudge(db: Db, r: Rules): Promise<number> {
  const jobs = db.prepare(`select id, company, role, location, description, terms, sponsorship, sponsorship_quote, hidden_reason from jobs where closed_at is null and (hidden_reason is null or hidden_reason in (?,?,?,?))`)
    .all(OTHER_FIELD, ...VISA_REASONS) as { id: number; company: string; role: string; location: string | null; description: string | null; terms: string | null; sponsorship: Sponsorship; sponsorship_quote: string | null; hidden_reason: string | null }[];
  const save = db.prepare('update jobs set hidden_reason = ?, sponsorship = ?, sponsorship_quote = ? where id = ?');
  let hidden = 0;
  for (const [i, j] of jobs.entries()) {
    const v = judge({ ...j, meta: 'intern', terms: j.terms ? JSON.parse(j.terms) : null, ...listed(j) }, r);
    const says = v.sponsorship === 'citizens_only' && !v.quote ? j.sponsorship : v.sponsorship; // a list's "clearance" stays as it is
    if (v.hidden !== j.hidden_reason || says !== j.sponsorship || v.quote !== j.sponsorship_quote) save.run(v.hidden, says, v.quote, j.id);
    if (v.hidden && v.hidden !== j.hidden_reason) hidden++;
    if (i % 50 === 49) await new Promise((next) => setImmediate(next)); // let polling carry on
  }
  return hidden + shareLimits(db, r);
}
