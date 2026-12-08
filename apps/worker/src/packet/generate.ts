/**
 * Packet generation (spec 3.3, prompt 7.1).
 * Claude writes the free-text parts; everything safety-relevant is decided in code:
 * standard fields and authorization answers come from Profile, EEO from saved defaults,
 * attestations always need input, and anything unanswerable is surfaced as needs_input.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import * as z from 'zod/v4';
import {
  ATTESTATION_PATTERNS, authorizationAnswer, baseFieldValues, CLAIM_PATTERNS, EEO_PATTERNS, eeoAnswer,
  normalizeQuestion, type Profile,
} from '@autopilot/core';
import { BANNED_WORDS, PACKET_SYSTEM, packetUserPrompt } from './prompt.ts';

export const PacketSchema = z.object({
  fit_score: z.number().int(),
  fit_summary: z.array(z.string()),
  resume_choice: z.string(),
  tailored_bullets: z.array(z.object({ original: z.string(), tailored: z.string() })),
  cover_letter: z.string().nullable(),
  answers: z.array(z.object({ question: z.string(), answer: z.string() })),
  contacts: z.object({ recruiter_note: z.string(), alumni_note: z.string(), followup_message: z.string() }),
  needs_input: z.array(z.string()),
});
export type ModelPacket = z.infer<typeof PacketSchema>;

export interface PacketInput {
  job: { company: string; role: string; location: string | null; ats: string; jd_text: string | null; apply_url: string | null };
  questions: string[];
  profile: Profile;
  savedAnswers: { question: string; answer: string }[];
  resumes: { label: string }[];
  wantsCoverLetter?: boolean;
}

export interface Packet {
  fit_score: number;
  fit_summary: string[];
  resume_choice: string;
  tailored_bullets: { original: string; tailored: string }[];
  cover_letter: string | null;
  answers: Record<string, string>;
  field_values: Record<string, string>;
  needs_input: string[];
  contacts: ModelPacket['contacts'] & { search_urls: Record<string, string> };
  warnings: string[];
}

export type PacketModel = (system: string, user: string) => Promise<ModelPacket>;

/** Real model call. Model defaults to the spec's choice (claude-sonnet-5-5); override with PACKET_MODEL. */
export function claudePacketModel(client = new Anthropic()): PacketModel {
  return async (system, user) => {
    const res = await client.messages.parse({
      model: process.env.PACKET_MODEL ?? 'claude-haiku-5-5',
      max_tokens: 16000,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort: 'medium', format: zodOutputFormat(PacketSchema) },
    });
    if (res.stop_reason === 'refusal') throw new Error('Claude declined to write this packet; review it by hand');
    if (res.stop_reason === 'max_tokens') throw new Error('Packet was cut off (max_tokens)');
    if (!res.parsed_output) throw new Error('Packet did not match the schema');
    return res.parsed_output;
  };
}

export function contactSearchUrls(company: string, school?: string): Record<string, string> {
  const li = (q: string) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`;
  return {
    recruiters: li(`${company} university recruiter`),
    alumni: li(`${company} ${school ?? ''}`.trim()),
    managers: li(`${company} ("quality assurance manager" OR "quality engineering manager" OR "test engineering manager")`),
    engineers: li(`${company} software engineer`),
    xray: `https://www.google.com/search?q=${encodeURIComponent(`site:linkedin.com/in "${company}" "university recruiter"`)}`,
  };
}

/**
 * $0 mode, used when ANTHROPIC_API_KEY is not set: no AI writing. Standard fields, EEO and
 * authorization still fill from Profile and saved answers; every other question comes to you
 * on the review screen, and "Remember this answer" makes the next form fill itself.
 */
export const noAiPacketModel: PacketModel = async (_system, user) => {
  const qs = [...user.matchAll(/^\d+\. (.+)$/gm)].map((m) => m[1]);
  return {
    fit_score: 50, fit_summary: ['No AI summary (running without an API key)'], resume_choice: 'master',
    tailored_bullets: [], cover_letter: null,
    answers: qs.map((q) => ({ question: q, answer: `[NEEDS INPUT: ${q}]` })),
    contacts: { recruiter_note: '', alumni_note: '', followup_message: '' }, needs_input: [],
  };
};

export function packetModelFromEnv(): PacketModel {
  return process.env.ANTHROPIC_API_KEY ? claudePacketModel() : noAiPacketModel;
}

const NEEDS = /\[NEEDS INPUT:?\s*([^\]]*)\]/i;

export async function generatePacket(input: PacketInput, model: PacketModel): Promise<Packet> {
  const p = input.profile;
  const saved = new Map(input.savedAnswers.map((s) => [normalizeQuestion(s.question), s.answer]));
  const raw = await model(PACKET_SYSTEM, packetUserPrompt({ ...input, wantsCoverLetter: !!input.wantsCoverLetter }));

  const warnings: string[] = [];
  const needs = new Set<string>(raw.needs_input.filter(Boolean));
  const answers: Record<string, string> = {};
  const modelAnswers = new Map(raw.answers.map((a) => [normalizeQuestion(a.question), a.answer]));

  // Every form question gets an answer decided by the rules below, in priority order.
  const questions = Array.from(new Set([...input.questions, ...raw.answers.map((a) => a.question)]));
  for (const q of questions) {
    const key = normalizeQuestion(q);
    if (EEO_PATTERNS.test(q)) { answers[q] = eeoAnswer(q, p); continue; }
    if (ATTESTATION_PATTERNS.test(q)) {
      if (p.approved_attestations?.some((t) => normalizeQuestion(t) === key)) answers[q] = 'Yes';
      else { answers[q] = '[NEEDS INPUT: attestation]'; needs.add(`Attestation: ${q}`); }
      continue;
    }
    if (saved.has(key)) { answers[q] = saved.get(key)!; continue; }
    const auth = CLAIM_PATTERNS.test(q) ? authorizationAnswer(q, p) : null;
    if (auth !== null) { answers[q] = auth; continue; }
    let a = modelAnswers.get(key) ?? '';
    if (/^\[(EEO|AUTH)\]$/.test(a.trim()) || !a.trim()) { a = `[NEEDS INPUT: ${q}]`; }
    // Rule 5: a model "yes" to a claim question the profile can't back goes to you instead.
    if (CLAIM_PATTERNS.test(q) && /^\s*yes\b/i.test(a)) { a = `[NEEDS INPUT: confirm "${q}"]`; }
    const m = a.match(NEEDS);
    if (m) needs.add(m[1]?.trim() || q);
    answers[q] = a;
  }

  // Tailored bullets must map to a real Profile bullet (no invented experience).
  const realBullets = new Set([...p.experience.flatMap((e) => e.bullets), ...p.projects.flatMap((x) => x.bullets)].map((b) => b.trim()));
  const tailored = raw.tailored_bullets.filter((b) => {
    const ok = realBullets.has(b.original.trim());
    if (!ok) warnings.push(`Dropped a tailored bullet that didn't match any bullet in your profile: "${b.original.slice(0, 60)}"`);
    return ok;
  });

  const scrub = (s: string) => {
    const hits = s.match(BANNED_WORDS);
    if (hits) warnings.push(`Banned words found: ${[...new Set(hits.map((h) => h.toLowerCase()))].join(', ')}`);
    return s;
  };
  const note = (s: string) => (s.length <= 200 ? s : (warnings.push('Connection note trimmed to 200 characters'), s.slice(0, 197).replace(/\s+\S*$/, '') + '...'));

  const fieldValues = baseFieldValues(p);
  return {
    fit_score: Math.max(0, Math.min(100, Math.round(raw.fit_score))),
    fit_summary: raw.fit_summary.slice(0, 4).map(scrub),
    resume_choice: raw.resume_choice,
    tailored_bullets: tailored.map((b) => ({ ...b, tailored: scrub(b.tailored) })),
    cover_letter: input.wantsCoverLetter && raw.cover_letter ? scrub(raw.cover_letter) : null,
    answers,
    field_values: fieldValues,
    needs_input: [...needs],
    contacts: {
      recruiter_note: note(raw.contacts.recruiter_note),
      alumni_note: note(raw.contacts.alumni_note),
      followup_message: raw.contacts.followup_message,
      search_urls: contactSearchUrls(input.job.company, p.education[0]?.school),
    },
    warnings,
  };
}
