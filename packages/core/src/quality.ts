import { detectAts, isDirectLink } from './ats.ts';
import type { JobInput, Tier } from './types.ts';

/** Default tier for each known source id (Settings → Sources can override via sources.user_tier). */
export const SOURCE_TIERS: Record<string, Tier> = {
  'github-vanshb03': 1,
  'github-vanshb03-offseason': 1,
  'github-simplify': 1,
  'greenhouse-api': 1,
  'lever-api': 1,
  'ashby-api': 1,
  manual: 1,
  referral: 1,
  handshake: 2,
  wellfound: 2,
  'levels-fyi': 2,
  'linkedin-direct': 2,
  'linkedin-easyapply': 3,
  indeed: 3,
  glassdoor: 3,
  ziprecruiter: 3,
  builtin: 3,
};

export const CURATED_SOURCES = new Set(['github-vanshb03', 'github-vanshb03-offseason', 'github-simplify']);

const AGENCY = /\b(on behalf of (our|a) client|our client is|staffing|recruiting agency|talent solutions|contract-to-hire via)\b/i;
const SCAM = [
  /\b(training|application|registration|processing) fee\b/i,
  /\bpay (a|the) (fee|deposit)\b/i,
  /\b(ssn|social security number|bank account (details|number)|routing number)\b/i,
  /\b(telegram|whatsapp|signal)\b.*\b(contact|interview|message)\b/i,
  /\bcontact\b.*@gmail\.com\b/i,
  /\bno experience\b.*\$\s?(9\d|[1-9]\d{2,})\s?\/?\s?(hr|hour)\b/i,
];

export function scamSignals(text: string): string[] {
  return SCAM.filter((re) => re.test(text)).map((re) => re.source);
}

export function wordCount(s: string | null | undefined): number {
  return s ? s.trim().split(/\s+/).filter(Boolean).length : 0;
}

export interface QualityResult {
  tier: Tier;
  score: number;
  isDirect: boolean;
  hiddenReason: string | null;
}

/**
 * Spec 3.1a. Inputs: the job, every source that has listed it, and the best source tier.
 * `ageDays` = days since first seen anywhere; `repostCount` = sightings in distinct sources after 60d.
 */
export function scoreQuality(
  job: Pick<JobInput, 'company' | 'apply_url' | 'jd_text' | 'pay' | 'date_posted'>,
  sources: string[],
  opts: { tierOverrides?: Record<string, Tier>; now?: Date; repostCount?: number } = {},
): QualityResult {
  const tierOf = (s: string): Tier => opts.tierOverrides?.[s] ?? SOURCE_TIERS[s] ?? 3;
  let tier = Math.min(...sources.map(tierOf)) as Tier;
  const isDirect = isDirectLink(job.apply_url) || detectAts(job.apply_url) !== 'other' && detectAts(job.apply_url) !== 'linkedin';
  // Aggregator listing that resolved to a direct ATS link is upgraded (3.1)
  if (tier === 3 && isDirect && detectAts(job.apply_url) !== 'other') tier = 1;

  const text = `${job.company ?? ''}\n${job.jd_text ?? ''}`;
  let hiddenReason: string | null = null;
  if (!job.company || /^(confidential|undisclosed|stealth)$/i.test(job.company.trim())) hiddenReason = 'No identifiable employer';
  const scam = scamSignals(text);
  if (scam.length) hiddenReason = `Scam signals: ${scam.length}`;

  let score = ({ 1: 40, 2: 25, 3: 10, 4: 0 } as const)[tier];
  if (isDirect) score += 20;
  if (sources.some((s) => CURATED_SOURCES.has(s))) score += 10;
  if (job.pay) score += 5;
  if (wordCount(job.jd_text) > 150) score += 5;
  // "Employer verified" needs an external check; we treat a known ATS board as verified.
  if (detectAts(job.apply_url) !== 'other' && detectAts(job.apply_url) !== 'linkedin') score += 10;
  if (AGENCY.test(text)) score -= 30;
  const now = opts.now ?? new Date();
  const ageDays = job.date_posted ? (now.getTime() - new Date(job.date_posted).getTime()) / 86_400_000 : 0;
  if ((opts.repostCount ?? 0) >= 3 || ageDays > 60) score -= 15;
  if (AGENCY.test(text) && tier > 2) hiddenReason ??= 'Staffing agency repost';
  if (ageDays > 60 && tier >= 3) hiddenReason ??= 'Reposted 60d+ ago';

  if (hiddenReason) tier = 4;
  return { tier, score: Math.max(0, Math.min(100, score)), isDirect, hiddenReason };
}

/** Same company + normalized role + first location → one job across sources. */
export function dedupeKey(company: string, role: string, location?: string | null): string {
  const norm = (s: string) => s.toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|corporation|co|company|technologies|technology|labs)\b\.?/g, '')
    .replace(/\b(summer|fall|spring|winter)\s*20\d\d\b/g, '')
    .replace(/\b20\d\d\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const loc = (location ?? '').split(/[;|\n]|<\/br>|<br\s*\/?>/i)[0] ?? '';
  return [norm(company), norm(role), norm(loc)].join('|');
}

/** 0–100, higher = fresher. Decays over 30 days. */
export function freshness(firstSeen: Date, now = new Date()): number {
  const days = (now.getTime() - firstSeen.getTime()) / 86_400_000;
  return Math.max(0, Math.round(100 - (days / 30) * 100));
}

const BIG_NAMES = /\b(google|meta|apple|amazon|microsoft|netflix|nvidia|openai|anthropic|stripe|databricks|jane street|citadel|two sigma|hudson river|hrt|jump trading|optiver|imc|sig|susquehanna|de shaw|palantir|tesla|spacex|airbnb|uber|coinbase|robinhood)\b/i;
const NICHE_ROLE = /\b(embedded|firmware|fpga|hardware|rf|plc|controls|manufactur|mechatron|actuar|gis|mainframe|cobol|sap)\b/i;

/** Spec 5.4 competition estimate (0–100, lower = better odds) when no real applicant count exists. */
export function estimateCompetition(
  job: { company: string; role: string; location?: string | null; first_seen_anywhere: Date },
  sources: string[],
  now = new Date(),
): number {
  const hours = (now.getTime() - job.first_seen_anywhere.getTime()) / 3_600_000;
  let s = Math.min(35, hours / 4);                                 // freshness: +35 over ~6 days
  if (sources.some((x) => CURATED_SOURCES.has(x) || /linkedin|indeed/.test(x))) s += 25;
  else if (sources.every((x) => /-api$|handshake|manual/.test(x))) s += 5;
  else s += 15;
  if (BIG_NAMES.test(job.company)) s += 25; else s += 8;
  if (/remote/i.test(job.location ?? '')) s += 10;
  if (NICHE_ROLE.test(job.role)) s -= 10;
  else if (/^\s*(software (engineer|developer|engineering)|swe)\s+intern/i.test(job.role)) s += 5;
  return Math.max(0, Math.min(100, Math.round(s)));
}

export interface SortWeights { fit: number; quality: number; freshness: number; competition: number }
export const DEFAULT_WEIGHTS: SortWeights = { fit: 0.35, quality: 0.25, freshness: 0.2, competition: 0.2 };

export function bestMatch(
  j: { fit_score: number | null; quality_score: number; first_seen_anywhere: Date; competition_score: number | null },
  w: SortWeights = DEFAULT_WEIGHTS, now = new Date(),
): number {
  const fit = j.fit_score ?? 50; // unknown fit = neutral until a packet is generated
  const comp = j.competition_score ?? 50;
  return w.fit * fit + w.quality * j.quality_score + w.freshness * freshness(j.first_seen_anywhere, now) + w.competition * (100 - comp);
}

export function competitionLabel(score: number | null): 'low' | 'medium' | 'high' | 'unknown' {
  if (score == null) return 'unknown';
  return score < 40 ? 'low' : score < 65 ? 'medium' : 'high';
}

/**
 * The same Best match formula in SQL, for queries that sort many jobs at once (Jobs page, daily picks).
 * Needs `j` = jobs and `w` = (fit, quality, freshness, competition) weights from settings.sort_weights.
 */
/** When the job was posted: the list's own date when it has one, else when we first saw it anywhere. */
export const POSTED_AT_SQL = `least(j.first_seen_anywhere, j.date_posted::timestamptz)`;
/** Fit for sorting: a packet's fit score, else your profile fit with a quarter from how well the job's category suits you. */
export const SORT_FIT_SQL = `coalesce(j.fit_score, case when j.category_match is null then j.profile_fit
  else round(0.75 * j.profile_fit + 0.25 * j.category_match) end)`;
export const BEST_MATCH_SQL = `(w.fit * coalesce(${SORT_FIT_SQL}, 50) + w.quality * j.quality_score
  + w.freshness * greatest(0, 100 - extract(epoch from now() - ${POSTED_AT_SQL}) / 86400 * 100 / 30)
  + w.competition * (100 - coalesce(j.competition_score, 50)))`;
export const SORT_WEIGHTS_LATERAL = `lateral (select coalesce((sort_weights->>'fit')::float, 0.35) as fit, coalesce((sort_weights->>'quality')::float, 0.25) as quality,
  coalesce((sort_weights->>'freshness')::float, 0.2) as freshness, coalesce((sort_weights->>'competition')::float, 0.2) as competition from settings) w`;

export function sortWeightsFrom(raw: unknown): SortWeights {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_WEIGHTS };
  for (const k of Object.keys(out) as (keyof SortWeights)[]) { const v = Number(r[k]); if (r[k] != null && Number.isFinite(v) && v >= 0) out[k] = v; }
  return out;
}
