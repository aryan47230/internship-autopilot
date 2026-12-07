export const TIER_BADGE: Record<number, { label: string; cls: string }> = {
  1: { label: '⭐ Direct', cls: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200' },
  2: { label: '✅ Trusted', cls: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200' },
  3: { label: '⚠️ Aggregator', cls: 'bg-orange-100 text-orange-900 dark:bg-orange-900/40 dark:text-orange-200' },
  4: { label: '🚫 Low quality', cls: 'bg-red-100 text-red-900 dark:bg-red-900/40 dark:text-red-200' },
};
export function compDot(score: number | null): string {
  if (score == null) return '⚪ unknown';
  return score < 40 ? '🟢 Low comp (est.)' : score < 65 ? '🟡 Med comp (est.)' : '🔴 High comp (est.)';
}
export function ago(d: Date | string | null): string {
  if (!d) return '—';
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000);
  return days <= 0 ? 'today' : `${days}d ago`;
}
export const STATUS_CLS: Record<string, string> = {
  dry_run_ok: 'bg-emerald-100 text-emerald-900', needs_input: 'bg-amber-100 text-amber-900', approved: 'bg-sky-100 text-sky-900',
  submitting: 'bg-sky-100 text-sky-900', submitted: 'bg-indigo-100 text-indigo-900', submit_failed: 'bg-red-100 text-red-900',
  rejected: 'bg-zinc-200 text-zinc-700', offer: 'bg-fuchsia-100 text-fuchsia-900', skipped: 'bg-zinc-100 text-zinc-500',
};
