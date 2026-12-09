/** Weighted fit breakdown (packages/core/src/fit.ts): one bar per bucket with its evidence. */
type Bucket = { key: string; label: string; max: number; points: number; evidence: string[] };
export function FitDetails({ fit, open = false }: { fit: { score: number; buckets: Bucket[]; red_flags?: string[] }; open?: boolean }) {
  return (
    <details className="w-full text-xs sm:w-auto" open={open}>
      <summary className="cursor-pointer text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">Why fit {fit.score}?</summary>
      <div className="mt-2 max-w-2xl space-y-1.5">
        {fit.buckets.filter((b) => b.max > 0).map((b) => (
          <div key={b.key} className="grid grid-cols-[9rem_6rem_1fr] items-center gap-3">
            <span className="text-zinc-700 dark:text-zinc-300">{b.label}</span>
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 flex-1 rounded-full bg-zinc-100 dark:bg-zinc-800"><span className="block h-1.5 rounded-full bg-emerald-500" style={{ width: `${Math.round((b.points / b.max) * 100)}%` }} /></span>
              <span className="w-8 text-right text-zinc-400">{b.points}/{b.max}</span>
            </span>
            <span className="text-zinc-500">{b.evidence.join(' · ')}</span>
          </div>
        ))}
        {!!fit.red_flags?.length && <div className="text-red-600">Red flags: {fit.red_flags.join(' · ')}</div>}
      </div>
    </details>
  );
}
