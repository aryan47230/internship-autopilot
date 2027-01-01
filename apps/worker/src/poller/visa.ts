/**
 * Work authorization: what rules out someone on a student visa who will need sponsorship later. One reading of
 * the posting decides for the job list, the phone alerts and "Specially curated" alike.
 * When in doubt it blocks: a job you can't take costs more time than one you missed.
 */
import { shareSponsorship, sponsorshipSignals } from '@autopilot/core';
import type { Db, Sponsorship } from '@autopilot/db';

/** Why a job is hidden, when the reason is work authorization. The page can show these on request. */
export const NO_SPONSOR = 'no visa sponsorship', CITIZENS = 'US citizens only', DEFENSE_JOB = 'defense employer';
export const VISA_REASONS: string[] = [NO_SPONSOR, CITIZENS, DEFENSE_JOB];

// ---- Reading sentences
/** "Ph.D." and "M.S." lose their dots, so a sentence doesn't end in the middle of a degree. */
export const sentences = (t: string) => t.replace(/[‘’]/g, "'").replace(/\bPh\.\s?D\b\.?/gi, 'PhD').replace(/\b([MB])\.\s?(S|A)\b\.?(c\b\.?)?/g, '$1$2').replace(/\u00a0/g, ' ').split(/(?<=[!?;])\s+|(?<=[a-z0-9)]{2}\.)\s+|\n+|•/).map((s) => s.trim()).filter(Boolean);
/** Application-form questions ("Will you now or in the future require sponsorship?") are asked of everyone. */
export const isQuestion = (s: string) => /\?\W*$/.test(s) || /^\W*(\d+[.)]\s*)?(will|do|does|are|would|can|have|is)\s+(you|the applicant)\b/i.test(s) || /\byes\s*\/\s*no\b/i.test(s);
export const quote = (s: string) => `“${s.length > 170 ? `${s.slice(0, 167).trimEnd()}…` : s}”`;
/** Enough of the posting's own words to check it against the rules. */
export const readable = (text: string | null | undefined) => (text?.match(/[a-z]/gi)?.length ?? 0) >= 300;

// ---- Employers
const DEFENSE = new RegExp(String.raw`\b(lockheed|northrop|raytheon|rtx|general dynamics|gdit|l3 ?harris|bae|leidos|saic|booz allen|anduril|huntington ingalls|(mit )?lincoln lab(s|oratory|oratories)?|sandia|los alamos|lawrence livermore|national lab(s|oratory|oratories)|caci|sierra (nevada corp\w*|space)|aerovironment|rocketdyne|textron|collins aerospace|mantech|peraton|shield ai|spx communications?|tci international|applied research associates|jhu ?apl|johns hopkins (university )?(apl|applied physics lab(oratory)?)|mitre|general atomics|draper lab\w*|the aerospace corp\w*|kratos|amentum|parsons corp\w*|kbr|leonardo drs|mercury systems|elbit|castelion|saronic|epirus|jet propulsion lab\w*|jpl|nasa|naval|(u\.?s\.?|united states) (army|navy|air force|space force|marine corps|coast guard)|blue origin|spacex|firefly aerospace|rocket lab|relativity space|stoke space|hermeus|true anomaly)\b`, 'i');
export const defenseEmployer = (company: string): string | null => company.replace(/[-–]/g, ' ').match(DEFENSE)?.[0] ?? null;

// ---- Citizenship, clearance and export control
const RESTRICTED: RegExp[] = [
  /\b(U\.?\s?S\.?(A\.?)?|United States|American)\s+citizen(s|ship)?\b/i, /\bcitizens?(hip)? (of|in) the (U\.?S|United States)/i, /\bcitizenship\b[^.\n]{0,25}\brequire(d|ments?)\b/i,
  /\bgreen[- ]card\b/i, /\bpermanent residen(t|ts|cy|ce)\b/i, /\b(U\.?\s?S\.?|United States)[\s-]+persons?\b/i, /\bprotected individual\b/i,
  /\b(security|secret|ts\/sci|sci|dod|doe|government|federal|interim|public trust|q|l)[- ]+clearances?\b/i, /\bclearances?\b[^.\n]{0,25}\b(required|eligib)/i, /\b(obtain|hold|maintain|possess)\b[^.\n]{0,40}\bclearance\b/i,
  /\bclearance( level)?\s*:\s*(ts|top|secret|public|dod|doe|active|interim|q\b|l\b)/i,
  /\bexport[- ]control(s|led|ling)?\b/i, /\bexport (administration|laws?|regulations?|licen[cs]e)\b/i, /\binternational traffic in arms\b/i,
];
const CAPS = /\bITAR\b|\bEAR\b(?!\s*:?\s*\$)/; // "ear" is a word, "EAR" is a regulation
/** Sentences about fairness, or saying the limit does not apply. */
const FAIRNESS = /\b(without regard|regardless of|discriminat\w*|equal (employment )?opportunity|protected (veteran|status|characteristic|class)|e-?verify)\b/i;
const HARD = /\b(must be|required|only|ITAR|EAR|export)\b/;
const NOT_NEEDED = /\b(no|not|without|n't)\b[^.\n]{0,45}\b(clearance|citizenship|green card)\b[^.\n]{0,30}\b(required|needed|necessary|requirements?)\b|\b(clearance|citizenship|green card)\b[^.\n]{0,20}\bnot (be )?(required|needed|necessary)\b/i;
const ABROAD_LAW = /\b(singapore|canadian|australian|eu|uk) (citizens?|permanent residents?)\b/i;
const MEDICAL = /\b(medical|customs|background|health|student|tb|credit) clearance\b/i;
/** The agency's name, as in E-Verify notices, is not a citizenship rule. */
const AGENCY = /\b(U\.?\s?S\.?|United States) Citizenship (and|&) Immigration( Services?)?('s?)?/gi;

/**
 * "This role may require an export license for some nationalities": a check the employer runs, which big chip
 * companies add to every posting and still hire students on visas. It keeps a job out of "curated", not off the list.
 */
const LICENSE = /\bexport\b/i, MAYBE = /\b(may|if|whether|depending|certain countries|some (roles|positions|countries)|licen[cs]e)\b/i;
const PERSONS = /\b(U\.?\s?S\.?|United States)[\s-]+(persons?|citizens?|nationals?)\b|\bpermanent residen|\bgreen[- ]card|\bprotected individual|\b(must|only|ITAR|arms)\b/i;
export const licenseCheck = (s: string) => LICENSE.test(s) && MAYBE.test(s) && !PERSONS.test(s);

export function restriction(text: string, skip: (s: string) => boolean = () => false): string | null {
  const hits = sentences(text).filter((s) => {
    if (skip(s) || isQuestion(s) || ABROAD_LAW.test(s) || (FAIRNESS.test(s) && !HARD.test(s))) return false;
    const t = s.replace(AGENCY, '');
    if (CAPS.test(t)) return true;
    const hit = RESTRICTED.find((re) => re.test(t));
    if (!hit || (MEDICAL.test(t) && /clearance/.test(hit.source))) return false;
    return !(NOT_NEEDED.test(t) && !/\b(must|only)\b|export/i.test(t));
  });
  return hits.find((s) => s.length > 45) ?? hits[0] ?? null; // a full sentence says more than its heading
}

// ---- Sponsorship
const NO = /\b(not|no|unable|cannot|never|nor|neither|without|unavailable|ineligible)\b|n't\b/i;
/** Talk of sponsoring a person's visa, not a conference or a clinical trial. */
const SPONSORING = /\bsponsorships?\b|\b(visas?|immigration|h-?1b|work authori[sz]ation|employer)\b[^.\n]{0,60}\bsponsor|\bsponsor\w*\b[^.\n]{0,40}\b(visas?|immigration|h-?1b|work (permits?|authori[sz]ation)|candidates?|applicants?|individuals|interns?)\b/i;
const OTHER_SPONSOR = /\b(corporate|event|conference|executive|project|clinical|trial|study|team|sports?|charit\w*|donors?|scholarship)\b/i;
const VISA_WORD = /\b(visas?|immigration|h-?1b|work(ing)? (permits?|authori[sz]ation)|employment|f-?1|opt|cpt|future)\b/i;
/** "We can't sponsor every role", "may but is not obligated to", and help for people who do need it. */
const SOFT = /\b(every|each) (single )?(role|position|candidate|visa|applicant)\b|\bnot obligated\b|\b(regardless|whether or not|not (affect|impact|a (barrier|problem|factor)))\b/i;
const STATUS = /\b(F-?1|f-1|J-?1|H-?1B|OPT|CPT|STEM OPT)\b|\b(student|immigration|temporary|non-?immigrant) (student )?(work )?(visas?|authori[sz]ations?)\b/;
const STATUS_NO = /\b(not|unable|cannot|ineligible|excluded?|excluding)\b|n't\b|\bno (F-?1|OPT|CPT|H-?1B|J-?1|student|temporary|visas?)\b/i;
const STATUS_OK = /\b(welcome|encouraged|accept(ed)? (students|candidates|applicants)|are eligible|may apply|responsible for)\b/i;
const LASTING: RegExp[] = [
  /\b(permanent(ly)?|indefinite(ly)?|unrestricted)\b[^.\n]{0,30}\b(authori[sz](ed|ation)|(eligible|eligibility|right) to work)\b/i,
  /\b(authori[sz](ed|ation)|eligib(le|ility)|legal right|right|legally)\b[^.\n]{0,20}\bwork\b[^.\n]{0,60}\b(for any (employer|company)|now and in the future|both now and|indefinitely|without (any )?(restrictions?|limitations?))\b/i,
  /\b(do(es)?|must|will|should) not (now or in the future )?(require|need) (any )?((future|employer|visa|work|immigration|employment)[- ]?(sponsored )?)*(authori[sz]ation|sponsor\w*|visas?|immigration)\b/i,
  /\bimmigration (petition|support|case)\b[^.\n]{0,60}\bnot\b|\bnot\b[^.\n]{0,60}\bimmigration[- ](related )?(petition|support|sponsorship|case)\b/i,
  /\bsponsorship( available| offered| provided| eligible)?\s*[:–-]\s*(not?\b|none|n\/a|unavailable)/i,
];

const refuses = (raw: string) => {
  const s = raw.replace(/\bU\.\s?S\.?(A\.?)?(?=\W)/g, 'US');
  if (isQuestion(s) || SOFT.test(s) || (FAIRNESS.test(s) && !/sponsor/i.test(s))) return false;
  if (sponsorshipSignals(s).noSponsorship || LASTING.some((re) => re.test(s))) return true;
  if (STATUS.test(s) && STATUS_NO.test(s) && !STATUS_OK.test(s)) return true;
  return NO.test(s) && SPONSORING.test(s) && (VISA_WORD.test(s) || !OTHER_SPONSOR.test(s));
};
/** The sentence that says they won't sponsor, or won't take students on a visa. */
export const refusal = (text: string): string | null => sentences(text).find(refuses) ?? null;

export interface VisaLimit { reason: string; sponsorship: Sponsorship; quote: string }
/** Every limit the posting states in its own words, the strongest first. */
export function visaLimits(text: string | null | undefined): VisaLimit[] {
  const asked = sentences(text ?? '').filter((s) => !isQuestion(s)), out: VisaLimit[] = [];
  const no = refusal(asked.join('\n'));
  if (no) out.push({ reason: NO_SPONSOR, sponsorship: 'refuses', quote: no });
  const limit = restriction(asked.join('\n'), licenseCheck) ?? asked.find((s) => !MEDICAL.test(s) && !NOT_NEEDED.test(s) && sponsorshipSignals(s.replace(AGENCY, '')).citizenship);
  if (limit) out.push({ reason: CITIZENS, sponsorship: /clearance/i.test(limit) ? 'clearance' : 'citizens_only', quote: limit });
  return out;
}

export function visaBlockers(j: { company: string; sponsorship: string; quote: string | null; text: string }): string[] {
  const limits = visaLimits(j.text), out: string[] = [];
  // A saved quote was read from the text, which was just read again. Without one, a job list said so.
  const listed = !j.quote || !j.text;
  const no = limits.find((l) => l.reason === NO_SPONSOR), us = limits.find((l) => l.reason === CITIZENS);
  if (no) out.push(`No visa sponsorship: ${quote(no.quote)}`);
  else if (j.sponsorship === 'refuses' && listed) out.push('No visa sponsorship, by the job list');
  if (us) out.push(`Citizenship, clearance or export control: ${quote(us.quote)}`);
  else if (['citizens_only', 'clearance'].includes(j.sponsorship) && listed) out.push(j.sponsorship === 'clearance' ? 'Needs a security clearance' : 'US citizens only, by the job list');
  const license = us ? null : restriction(j.text, (s) => !licenseCheck(s));
  if (license) out.push(`Export license check: ${quote(license)}`);
  const defense = defenseEmployer(j.company);
  if (defense) out.push(`Defense or export-controlled employer (${defense})`);
  return out;
}

// ---- Looking across postings
const LIMITED = `('refuses','citizens_only','clearance')`;
/**
 * Companies where most postings that could be read state a limit (at least three of them). One that says
 * nothing is then more likely a gap in the posting than an open door.
 */
export function limitedCompanies(db: Db): Map<string, string> {
  const rows = db.prepare(`select company, sum(sponsorship in ${LIMITED}) as no, count(*) as n from jobs where description is not null
    group by company having no >= 3 and no * 2 > n`).all() as { company: string; no: number; n: number }[];
  return new Map(rows.map((r) => [r.company, `${r.no} of ${r.n} ${r.company} postings rule out student visas, and this one doesn’t say`]));
}

/** One posting is often saved twice, from a list and from the company. A limit on one copy counts for all. Returns how many it hid. */
export function shareLimits(db: Db, r: { prefs: { no_sponsorship: string }; who: { needsSponsorship: boolean; citizen: boolean | null } }): number {
  if (!r.who.needsSponsorship || r.prefs.no_sponsorship !== 'hide') return 0;
  const rows = db.prepare('select id, company, role, location, apply_url, sponsorship, sponsorship_quote, hidden_reason from jobs where closed_at is null')
    .all() as { id: number; company: string; role: string; location: string | null; apply_url: string; sponsorship: Sponsorship; sponsorship_quote: string | null; hidden_reason: string | null }[];
  const shared = shareSponsorship(rows, (j) => ({ noSponsorship: j.sponsorship === 'refuses', citizenship: j.sponsorship === 'citizens_only' || j.sponsorship === 'clearance' }));
  const hide = db.prepare('update jobs set hidden_reason = ? where id = ?');
  let n = 0;
  db.transaction(() => rows.forEach((j, i) => {
    const why = shared[i].noSponsorship ? NO_SPONSOR : shared[i].citizenship && r.who.citizen !== true ? CITIZENS : null;
    if (why && !j.hidden_reason) { hide.run(why, j.id); n++; }
  }))();
  return n;
}
