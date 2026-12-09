export const TIER_BADGE: Record<number, { label: string; cls: string }> = {
  1: { label: 'Direct', cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' },
  2: { label: 'Trusted', cls: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300' },
  3: { label: 'Aggregator', cls: 'bg-orange-50 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300' },
  4: { label: 'Low quality', cls: 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
};
/** Estimated competition, as a short label. */
export function compLabel(score: number | null): string | null {
  if (score == null) return null;
  return score < 40 ? 'Low competition' : score < 65 ? 'Medium competition' : 'High competition';
}
/** Kept for callers that want the old one-line form. */
export function compDot(score: number | null): string {
  return compLabel(score) ?? 'competition unknown';
}
export function ago(d: Date | string | null): string {
  if (!d) return '—';
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000);
  return days <= 0 ? 'today' : `${days}d ago`;
}
export const STATUS_CLS: Record<string, string> = {
  shortlisted: 'bg-zinc-100 text-zinc-700', packet_drafted: 'bg-zinc-100 text-zinc-700', ready_for_review: 'bg-emerald-50 text-emerald-800',
  dry_run_ok: 'bg-emerald-50 text-emerald-800', needs_input: 'bg-amber-50 text-amber-800', approved: 'bg-sky-50 text-sky-800',
  submitting: 'bg-sky-50 text-sky-800', submitted: 'bg-indigo-50 text-indigo-800', submit_failed: 'bg-red-50 text-red-800',
  heard_back: 'bg-violet-50 text-violet-800', oa: 'bg-violet-50 text-violet-800', interviewing: 'bg-violet-50 text-violet-800',
  rejected: 'bg-zinc-100 text-zinc-500', ghosted: 'bg-zinc-100 text-zinc-500', withdrawn: 'bg-zinc-100 text-zinc-500',
  offer: 'bg-fuchsia-50 text-fuchsia-800', skipped: 'bg-zinc-100 text-zinc-500',
};
/** Plain-English status names. */
export const STATUS_LABEL: Record<string, string> = {
  new: 'New', shortlisted: 'Preparing', packet_drafted: 'Preparing', ready_for_review: 'Ready to review', dry_run_ok: 'Ready to review',
  needs_input: 'Needs your input', approved: 'Approved, queued', submitting: 'Submitting', submitted: 'Applied', submit_failed: 'Submit failed',
  heard_back: 'Heard back', oa: 'Online assessment', interviewing: 'Interviewing', offer: 'Offer', rejected: 'Rejected',
  ghosted: 'No response', withdrawn: 'Withdrawn', skipped: 'Skipped',
};
export const statusLabel = (s: string) => STATUS_LABEL[s] ?? s.replace(/_/g, ' ');

/** Tracker stages: each application status belongs to exactly one. */
export const STAGES: { key: string; label: string; statuses: string[] }[] = [
  { key: 'todo', label: 'Needs you', statuses: ['dry_run_ok', 'ready_for_review', 'needs_input', 'submit_failed'] },
  { key: 'preparing', label: 'Preparing', statuses: ['shortlisted', 'packet_drafted', 'approved', 'submitting'] },
  { key: 'applied', label: 'Applied', statuses: ['submitted'] },
  { key: 'interviewing', label: 'Interviewing', statuses: ['heard_back', 'oa', 'interviewing'] },
  { key: 'offer', label: 'Offers', statuses: ['offer'] },
  { key: 'closed', label: 'Closed', statuses: ['rejected', 'ghosted', 'withdrawn'] },
];

/** Avatar color from the company name, so each company keeps one color. */
const AVATAR = ['bg-emerald-100 text-emerald-800', 'bg-sky-100 text-sky-800', 'bg-violet-100 text-violet-800', 'bg-amber-100 text-amber-800', 'bg-rose-100 text-rose-800', 'bg-teal-100 text-teal-800', 'bg-indigo-100 text-indigo-800'];
export function avatarCls(name: string | null): string {
  let h = 0;
  for (const c of name ?? '') h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR[h % AVATAR.length];
}
export const initials = (name: string | null) => (name ?? '?').replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

/** Fit score colour: green for strong, amber for middling, grey otherwise. */
export function fitCls(n: number | null): string {
  if (n == null) return 'text-zinc-400 ring-zinc-200';
  return n >= 75 ? 'text-emerald-700 ring-emerald-200 bg-emerald-50' : n >= 55 ? 'text-amber-700 ring-amber-200 bg-amber-50' : 'text-zinc-600 ring-zinc-200 bg-zinc-50';
}
/** Amber for visa / citizenship flags, grey for everything else. */
export const flagCls = (f: string) => (f.startsWith('🛂') || f.startsWith('🇺🇸') ? 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200' : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300');
