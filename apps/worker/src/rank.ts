/**
 * After every scan, for every open job:
 *  1. Eligibility (packages/core/src/eligibility.ts): term, ECE/CS/DS field, bachelor's level,
 *     sponsorship. Ineligible jobs get filter_reason (hidden, not deleted).
 *  2. Weighted fit (packages/core/src/fit.ts) against your Profile, your latest resume text and the
 *     portfolio resume data (data/resume.json, the same file the LaTeX resume compiler uses).
 *     profile_fit (0-100) feeds the "Best match" sort; fit_breakdown shows why on the Jobs page.
 *  3. Category (packages/core/src/category.ts): Hardware, Embedded, Robotics, AI/ML, Software, ...
 *     and category_match, how well that category suits your profile (also part of "Best match").
 *  4. "Specially curated" (packages/core/src/curation.ts): new, not a repost, open to undergrads, no
 *     visa / citizenship / export-control limit, no form knockout, no other roadblock. curateJobs().
 */
import {
  buildCandidate, categoryAffinity, categoryInterestFrom, categoryMatch, checkEligibility, jobCategory, db, DEFAULT_FIT_WEIGHTS, DEFAULT_PREFS, fitWeightsFrom, prefsFrom, scoreFit,
  shareSponsorship, sponsorshipSignals, curate, curationProfile, earlierSightings,
  type Category, type FitResult, type FitWeights, type Profile, type SearchPrefs,
} from '@autopilot/core';
import { loadCompiler } from './packet/latex-resume.ts';

type Compiler = NonNullable<Awaited<ReturnType<typeof loadCompiler>>>;

export interface ScoreContext { profile?: Profile | null; resumeTexts?: string[]; prefs?: SearchPrefs; weights?: FitWeights; interest?: Record<Category, number> }
export interface JobScore {
  hidden: string | null; fit: number | null; flags: string[]; breakdown: FitResult | null;
  noSponsorship: boolean; citizenship: boolean; category: Category; categoryMatch: number;
}

export function makeScorer(c: Compiler | null, ctx: ScoreContext = {}) {
  const portfolio = c ? JSON.stringify({ ...c.data, roles: undefined, role_order: undefined }) : '';
  const me = buildCandidate(ctx.profile ?? null, [portfolio, ...(ctx.resumeTexts ?? [])]);
  const prefs = ctx.prefs ?? DEFAULT_PREFS;
  const weights = ctx.weights ?? DEFAULT_FIT_WEIGHTS;
  const affinity = categoryAffinity(me);
  const interest = ctx.interest ?? categoryInterestFrom(null);
  return (job: {
    company?: string; role: string; jd_text?: string | null; location?: string | null; season?: string | null; terms?: string[] | null;
    degrees?: string[] | null; no_sponsorship?: boolean | null; citizenship_required?: boolean | null; pay?: string | null; category?: string | null;
  }): JobScore => {
    const el = checkEligibility(job, prefs, { needsSponsorship: me.needsSponsorship, citizen: me.citizen });
    const category = jobCategory(job.role, job.category);
    const base = { flags: el.flags, noSponsorship: el.noSponsorship, citizenship: el.citizenship, category, categoryMatch: categoryMatch(affinity, interest, category) };
    if (el.hidden) return { hidden: el.hidden, fit: null, breakdown: null, ...base };
    const fit = scoreFit({ company: job.company ?? '', ...job }, me, weights, { wantedTerms: prefs.terms });
    return { hidden: null, fit: fit.score, breakdown: fit, ...base };
  };
}

export async function loadScoreContext(): Promise<{ ctx: ScoreContext; compiler: Compiler | null }> {
  const { rows: [prof] } = await db().query(`select data from profile order by updated_at desc limit 1`);
  const { rows: [s] } = await db().query(`select search_prefs, fit_weights from settings`);
  const { rows: resumes } = await db().query(
    `select plain_text from resumes where plain_text is not null and parent_id is null order by created_at desc limit 2`);
  const profile = (prof?.data as Profile | undefined) ?? null;
  const compiler = await loadCompiler(profile?.links?.portfolio).catch(() => null);
  return {
    compiler,
    ctx: { profile, resumeTexts: resumes.map((r) => r.plain_text), prefs: prefsFrom(s?.search_prefs), weights: fitWeightsFrom(s?.fit_weights),
      interest: categoryInterestFrom(s?.search_prefs?.category_interest) },
  };
}

export async function rescoreJobs() {
  const { ctx, compiler } = await loadScoreContext();
  const score = makeScorer(compiler, ctx);
  const { rows } = await db().query(
    `select id, company, role, jd_text, location, season, terms, degrees, no_sponsorship, citizenship_required, pay, category, apply_url from jobs where not is_closed`);
  // A limit stated on any copy of a posting (list marker or JD sentence) applies to every copy.
  const shared = shareSponsorship(rows, (r) => {
    const sig = sponsorshipSignals(r.jd_text);
    return { noSponsorship: !!r.no_sponsorship || sig.noSponsorship, citizenship: !!r.citizenship_required || sig.citizenship };
  });
  rows.forEach((r, i) => { r.no_sponsorship = shared[i].noSponsorship; r.citizenship_required = shared[i].citizenship; });
  const cols = { id: [] as string[], h: [] as (string | null)[], f: [] as (number | null)[], fl: [] as string[], b: [] as (string | null)[], ns: [] as boolean[], ci: [] as boolean[], cat: [] as string[], cm: [] as number[] };
  for (const r of rows) {
    const s = score(r);
    cols.id.push(r.id); cols.h.push(s.hidden); cols.f.push(s.fit); cols.fl.push(JSON.stringify(s.flags));
    cols.b.push(s.breakdown ? JSON.stringify(s.breakdown) : null); cols.ns.push(s.noSponsorship); cols.ci.push(s.citizenship);
    cols.cat.push(s.category); cols.cm.push(s.categoryMatch);
  }
  for (let k = 0; k < cols.id.length; k += 1000) {
    const sl = <T,>(a: T[]) => a.slice(k, k + 1000);
    await db().query(
      `update jobs j set filter_reason = u.h, profile_fit = u.f,
              flags = array(select jsonb_array_elements_text(u.fl::jsonb)), fit_breakdown = u.b::jsonb,
              no_sponsorship = j.no_sponsorship or u.ns, citizenship_required = j.citizenship_required or u.ci,
              job_category = u.cat, category_match = u.cm
         from unnest($1::uuid[], $2::text[], $3::int[], $4::text[], $5::text[], $6::bool[], $7::bool[], $8::text[], $9::int[]) as u(id, h, f, fl, b, ns, ci, cat, cm)
        where j.id = u.id`,
      [sl(cols.id), sl(cols.h), sl(cols.f), sl(cols.fl), sl(cols.b), sl(cols.ns), sl(cols.ci), sl(cols.cat), sl(cols.cm)]);
  }
  const curated = await curateJobs(ctx);
  return { scored: rows.length, hidden: cols.h.filter(Boolean).length, curated, usedPortfolio: !!compiler, usedResume: (ctx.resumeTexts?.length ?? 0) > 0 };
}

const APPLIED = `('submitting','submitted','heard_back','oa','interviewing','offer','rejected','ghosted','withdrawn')`;

/**
 * Mark the "Specially curated" jobs. Runs over every row seen in the last 120 days, closed ones too,
 * so a re-listed posting is matched to the copy that went up first.
 */
export async function curateJobs(ctx?: ScoreContext, now = new Date()): Promise<number> {
  const c = ctx ?? (await loadScoreContext()).ctx;
  const me = curationProfile(c.profile);
  const years = (c.prefs?.terms ?? DEFAULT_PREFS.terms).map((t) => Number(t.slice(-4))).filter(Boolean);
  const targetYear = years.length ? Math.min(...years) : undefined;
  const { rows } = await db().query(
    `select j.id, j.company, j.role, j.location, j.season, j.terms, j.degrees, j.jd_text, j.no_sponsorship, j.citizenship_required,
            j.is_closed, j.filter_reason, j.hidden_reason, j.first_seen_anywhere, j.date_posted, j.posting_meta,
            exists (select 1 from applications a where a.job_id = j.id and (a.submitted_at is not null or a.status in ${APPLIED})) as applied
       from jobs j
      where j.first_seen_anywhere > now() - interval '120 days' or j.date_posted > now() - interval '120 days'`);
  const earlier = earlierSightings(rows);
  const cols = { id: [] as string[], ok: [] as boolean[], bl: [] as string[], nt: [] as string[], at: [] as (string | null)[] };
  rows.forEach((r, i) => {
    const res = curate(r, me, { now, targetYear, earlierSighting: earlier[i] });
    if (r.applied) { res.blockers.push('already applied'); res.curated = false; }
    cols.id.push(r.id); cols.ok.push(res.curated); cols.bl.push(JSON.stringify(res.blockers)); cols.nt.push(JSON.stringify(res.notes));
    cols.at.push(res.originalPostedAt?.toISOString() ?? null);
  });
  for (let k = 0; k < cols.id.length; k += 1000) {
    const sl = <T,>(a: T[]) => a.slice(k, k + 1000);
    await db().query(
      `update jobs j set curated = u.ok, original_posted_at = u.at,
              curated_blockers = array(select jsonb_array_elements_text(u.bl::jsonb)),
              curated_notes = array(select jsonb_array_elements_text(u.nt::jsonb))
         from unnest($1::uuid[], $2::bool[], $3::text[], $4::text[], $5::timestamptz[]) as u(id, ok, bl, nt, at)
        where j.id = u.id`,
      [sl(cols.id), sl(cols.ok), sl(cols.bl), sl(cols.nt), sl(cols.at)]);
  }
  // Rows older than the window can't be new: clear any stale mark.
  await db().query(`update jobs set curated = false where curated and not (id = any($1::uuid[]))`, [cols.id]);
  return cols.ok.filter(Boolean).length;
}
