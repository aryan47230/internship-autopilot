/**
 * Daily picks: the app's version of the n8n job-search workflow.
 * Once a day (Settings → Daily picks: hour + time zone), after a scan:
 *   1. take the top N eligible, untriaged jobs by Best match that haven't been picked before,
 *   2. if ANTHROPIC_API_KEY is set, have Claude review each against your Profile with the SAME
 *      weighted buckets as the fit score, write a cover-letter draft and a list of resume edits,
 *   3. save them (Picks page), push them to the Google Sheet's "Daily Picks" tab, and email you
 *      the list through your own Sheets script (to your own address only).
 * Nothing is sent to employers and nothing is applied to: you still triage every pick.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import * as z from 'zod/v4';
import {
  BEST_MATCH_SQL, db, FIT_LABELS, fitWeightsFrom, SORT_WEIGHTS_LATERAL, type FitResult, type FitWeights, type Profile,
} from '@autopilot/core';
import { BANNED_WORDS } from '../packet/prompt.ts';

export const ReviewSchema = z.object({
  score: z.number().int(),
  summary: z.string(),
  buckets: z.array(z.object({ category: z.string(), score: z.number(), max: z.number(), evidence: z.array(z.string()) })),
  red_flags: z.array(z.string()),
  gaps: z.array(z.object({ gap: z.string(), steps: z.array(z.string()) })),
  cover_letter: z.string(),
  resume_edits: z.array(z.string()),
  missing_keywords: z.array(z.string()),
});
export type Review = z.infer<typeof ReviewSchema>;
export type ReviewModel = (system: string, user: string) => Promise<Review>;

export const REVIEW_SYSTEM = `You are a precise job-matching assistant for a college student applying to internships.
Score how well the student fits one posting, explain the score with evidence, list gaps, draft a cover letter and list resume edits.

Rules:
- Use only facts in the student's profile. Never invent experience, skills, metrics, employers or dates.
- Evidence bullets quote short fragments and say where they came from ("JD: ..." or "Profile: ...").
- Cover letter: 150-220 words, 2-4 short paragraphs, specific to this company and role, concrete impact from the profile,
  no greeting or signature, plain text with \\n between paragraphs. Avoid these words: passionate, leverage, thrilled, synergy, delve.
- Resume edits: highest impact first, one line each, at most 14 words, starting with one tag:
  [ADD] [REMOVE] [REWRITE] [ORDER] [QUANTIFY] [KEYWORDS] [FORMAT] [FOCUS]. Only suggest adding what the profile shows is true.
- The student is an undergraduate looking for a bachelor's-level internship.`;

export function reviewUserPrompt(job: { company: string; role: string; location: string | null; jd_text: string | null },
  profile: Profile, w: FitWeights, terms: string[]): string {
  const buckets = (['skills', 'experience', 'responsibilities', 'education', 'domain', 'logistics'] as const)
    .map((k) => `   - ${FIT_LABELS[k]}: ${w[k]}`).join('\n');
  const wa = profile.work_authorization;
  return `SCORING (integer 0-100)
Give each bucket points out of its weight, with partial credit:
${buckets}
Scale the total to 0-100 if the weights don't add up to 100, then deduct up to ${w.red_flags} for red flags. Clamp to [0, 100].
Logistics: the student wants ${terms.join(', ')}; is in ${profile.location ?? 'the US'}; ${profile.willing_to_relocate === false ? 'will not relocate' : 'will relocate'};
${wa?.needs_sponsorship_now ? 'needs visa sponsorship now' : wa?.needs_sponsorship_future ? 'does not need sponsorship now but will in the future' : 'does not need sponsorship'}.

JOB
Company: ${job.company}
Title: ${job.role}
Location: ${job.location ?? 'not listed'}
Description:
${(job.jd_text ?? '(no description available: judge from the title and company only, and say so)').slice(0, 12_000)}

STUDENT PROFILE (JSON)
${JSON.stringify({ ...profile, eeo_defaults: undefined, approved_attestations: undefined, phone: undefined, email: undefined })}`;
}

export function claudeReviewModel(client = new Anthropic()): ReviewModel {
  return async (system, user) => {
    const res = await client.messages.parse({
      model: process.env.PICKS_MODEL ?? process.env.PACKET_MODEL ?? 'claude-haiku-5-5',
      max_tokens: 8000,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort: 'low', format: zodOutputFormat(ReviewSchema) },
    });
    if (res.stop_reason === 'refusal') throw new Error('Claude declined to review this posting');
    if (res.stop_reason === 'max_tokens') throw new Error('Review was cut off (max_tokens)');
    if (!res.parsed_output) throw new Error('Review did not match the schema');
    return res.parsed_output;
  };
}

export function reviewModelFromEnv(): ReviewModel | null {
  return process.env.ANTHROPIC_API_KEY ? claudeReviewModel() : null;
}

/** Today's date (YYYY-MM-DD) and hour in a time zone. */
export function localNow(tz: string, now = new Date()): { day: string; hour: number } {
  let parts: Intl.DateTimeFormatPart[];
  try { parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now); }
  catch { return localNow('UTC', now); }
  const g = (t: string) => parts.find((p) => p.type === t)!.value;
  return { day: `${g('year')}-${g('month')}-${g('day')}`, hour: Number(g('hour')) };
}

/** True when "Run picks now" was pressed, or it's past the picks hour and today's run hasn't happened. */
export async function picksDue(now = new Date()): Promise<boolean> {
  const { rows: [s] } = await db().query(`select picks_enabled, picks_hour, picks_tz, picks_ran_on::text as ran, picks_requested_at from settings`);
  if (!s) return false;
  if (s.picks_requested_at) return true;
  if (!s.picks_enabled) return false;
  const { day, hour } = localNow(s.picks_tz, now);
  return hour >= s.picks_hour && s.ran !== day;
}

export interface PicksResult { day: string; picked: number; reviewed: number; errors: number }

export async function runDailyPicks(opts: { model?: ReviewModel | null; now?: Date } = {}): Promise<PicksResult> {
  const model = opts.model === undefined ? reviewModelFromEnv() : opts.model;
  const { rows: [s] } = await db().query(`select picks_tz, picks_count, fit_weights, search_prefs from settings`);
  const { day } = localNow(s.picks_tz, opts.now);
  const { rows: [prof] } = await db().query(`select data from profile order by updated_at desc limit 1`);
  const profile = prof?.data as Profile | undefined;
  const weights = fitWeightsFrom(s.fit_weights);
  const terms: string[] = s.search_prefs?.terms ?? ['Summer 2027', 'Fall 2027', 'Spring 2027'];

  const { rows: jobs } = await db().query(
    `select j.*, ${BEST_MATCH_SQL} as best
       from jobs j left join applications a on a.job_id = j.id, ${SORT_WEIGHTS_LATERAL}
      where not j.is_closed and j.hidden_reason is null and j.filter_reason is null and j.source_tier <= 2
        and (a.id is null or a.status = 'new')
        and j.first_seen_anywhere > now() - interval '21 days'
        and not exists (select 1 from daily_picks p where p.job_id = j.id)
      order by best desc limit $1`, [Math.max(1, Math.min(25, s.picks_count ?? 10))]);

  let reviewed = 0, errors = 0;
  for (const [i, j] of jobs.entries()) {
    let ai: Review | null = null, err: string | null = null;
    if (model && profile) {
      try {
        ai = await model(REVIEW_SYSTEM, reviewUserPrompt(j, profile, weights, terms));
        ai.cover_letter = ai.cover_letter.replace(BANNED_WORDS, '').replace(/ {2,}/g, ' ');
        ai.score = Math.max(0, Math.min(100, Math.round(ai.score)));
        reviewed++;
      } catch (e: any) { err = String(e?.message ?? e).slice(0, 500); errors++; }
    } else err = !profile ? 'Save your Profile to get AI reviews' : null;
    await db().query(
      `insert into daily_picks (day, job_id, rank, best_match, fit_score, ai, ai_error) values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (day, job_id) do update set ai = coalesce(excluded.ai, daily_picks.ai), ai_error = excluded.ai_error`,
      [day, j.id, i + 1, j.best, j.profile_fit, ai, err]);
    // The AI score is the better estimate: it feeds Best match like a packet's fit score does.
    if (ai) await db().query(`update jobs set fit_score = $2 where id = $1 and fit_score is null`, [j.id, ai.score]);
  }
  await db().query(`update settings set picks_ran_on = $1, picks_requested_at = null`, [day]);
  return { day, picked: jobs.length, reviewed, errors };
}

/** One line of "why" for a pick: the strongest fit evidence. */
export function pickWhy(b: FitResult | null | undefined, ai: Review | null | undefined): string {
  if (ai?.summary) return ai.summary;
  if (!b) return '';
  return b.buckets.filter((x) => x.max > 0).sort((a, c) => c.points / c.max - a.points / a.max).slice(0, 2).map((x) => x.evidence[0]).filter(Boolean).join(' · ');
}
