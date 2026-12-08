/**
 * Hard safety rules (spec 4.3). These are enforced in code; the apply engine
 * calls `assertCanSubmit` immediately before every submit() and the DB layer
 * re-checks inside the same transaction that flips status to 'submitting'.
 */
import type { AppStatus } from './types.ts';

export interface SubmitState {
  status: AppStatus;
  approved_at: Date | null;
  packet_edited_at: Date | null;
  current_packet_version: number | null;
  /** The latest dry run for the current packet version, if any. */
  dry_run: { packet_version: number; result: string; form_fingerprint: string; finished_at: Date | null } | null;
  already_submitted_for_job: boolean;           // rule 7 (any app for same job / same company+role)
  submissions_paused: boolean;                  // rule 8 kill switch
  submitted_last_24h: number;                   // rule 6
  submitted_last_hour_same_domain: number;      // rule 6
  last_submission_at: Date | null;              // rule 6 gaps
  ats: string;
  /** Created with "Generate packet from a JD": you apply yourself, the app never submits. */
  packet_only?: boolean;
  limits: { max_per_day: number; max_per_hour_per_domain: number; min_gap_seconds: number };
}

export class SafetyError extends Error {
  constructor(public readonly code: string, message: string, public readonly retryable = false) {
    super(message);
  }
}

export const SUBMIT_ATS = new Set(['greenhouse', 'lever', 'ashby']);

export function checkCanSubmit(s: SubmitState, now = new Date()): SafetyError | null {
  if (s.packet_only) return new SafetyError('manual_only', 'This packet is for a job you apply to yourself; it is never submitted');
  if (s.submissions_paused) return new SafetyError('paused', 'Submissions are paused (kill switch)', true);
  if (!SUBMIT_ATS.has(s.ats)) return new SafetyError('unsupported_ats', `Auto-submit is not supported for ${s.ats}`);
  if (s.status !== 'approved') return new SafetyError('not_approved', `Status is ${s.status}, not approved`);
  if (!s.approved_at) return new SafetyError('not_approved', 'No approval timestamp');
  if (s.packet_edited_at && s.approved_at <= s.packet_edited_at)
    return new SafetyError('stale_approval', 'The packet was edited after you approved it');
  if (s.current_packet_version == null) return new SafetyError('no_packet', 'No packet');
  const d = s.dry_run;
  if (!d || d.packet_version !== s.current_packet_version || d.result !== 'ok')
    return new SafetyError('no_clean_dry_run', 'No clean dry run for the current packet version');
  if (d.finished_at && s.approved_at < d.finished_at)
    return new SafetyError('stale_approval', 'A newer dry run finished after you approved');
  if (s.already_submitted_for_job) return new SafetyError('duplicate', 'This job was already submitted');
  if (s.submitted_last_24h >= s.limits.max_per_day)
    return new SafetyError('rate_day', `Daily cap of ${s.limits.max_per_day} reached`, true);
  if (s.submitted_last_hour_same_domain >= s.limits.max_per_hour_per_domain)
    return new SafetyError('rate_domain', `Hourly cap for ${s.ats} reached`, true);
  if (s.last_submission_at && (now.getTime() - s.last_submission_at.getTime()) / 1000 < s.limits.min_gap_seconds)
    return new SafetyError('rate_gap', 'Too soon after the last submission', true);
  return null;
}

export function assertCanSubmit(s: SubmitState, now = new Date()): void {
  const err = checkCanSubmit(s, now);
  if (err) throw err;
}

/** Random 30–120 s gap between submissions (rule 6). */
export function randomGapMs(min = 30, max = 120): number {
  return Math.round((min + Math.random() * (max - min)) * 1000);
}

/** Questions that must only ever be answered from saved Profile values (rule 4). */
export const EEO_PATTERNS = /\b(gender|sex|race|ethnic|hispanic|latino|veteran|disabilit|sexual orientation|transgender|pronoun)/i;
/** Legal attestations / e-signatures → always needs_input unless pre-approved (rule 4). */
export const ATTESTATION_PATTERNS = /\b(i (hereby )?(certify|attest|acknowledge|agree|consent)|signature|sign(ed)? (here|below)|background check|e-?sign|under penalty|truthful and complete)\b/i;
/** Questions where answering "yes" without Profile support is forbidden (rule 5). */
export const CLAIM_PATTERNS = /\b(clearance|security clearance|authori[sz]ed to work|work authori[sz]ation|citizen|require (visa )?sponsorship|sponsorship|years of (\w+ ){0,3}experience|experience (with|in) .{0,30}\?\s*$|proficien|certif|licen[sc]e)/i;

/** Hash of the form's structure: same labels/types/required/options → same fingerprint. */
export async function formFingerprint(fields: { label: string; type: string; required: boolean; options?: string[] }[]): Promise<string> {
  const canon = fields
    .map((f) => [f.label.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\s*\*$/, ''), f.type, f.required ? 1 : 0, (f.options ?? []).join('|')].join('::'))
    .sort()
    .join('\n');
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(canon).digest('hex').slice(0, 32);
}
