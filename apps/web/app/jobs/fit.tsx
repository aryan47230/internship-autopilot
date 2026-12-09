/** Weighted fit breakdown (packages/core/src/fit.ts): one bar per bucket with its evidence. */
type Bucket = { key: string; label: string; max: number; points: number; evidence: string[] };
export function FitDetails({ fit, open = false }: { fit: { score: number; buckets: Bucket[]; red_flags?: string[] }; open?: boolean }) {
  return (
    <details className="mt-1 text-xs" open={open}>
      <summary className="cursor-pointer text-zinc-500">Why fit {fit.score}?</summary>
      <table className="mt-1 w-full max-w-2xl">
        <tbody>
          {fit.buckets.filter((b) => b.max > 0).map((b) => (
            <tr key={b.key} className="align-top">
              <td className="w-48 pr-2">{b.label}</td>
              <td className="w-28 pr-2">
                <div className="h-2 rounded bg-zinc-200 dark:bg-zinc-800"><div className="h-2 rounded bg-emerald-600" style={{ width: `${Math.round((b.points / b.max) * 100)}%` }} /></div>
                <span className="text-zinc-500">{b.points}/{b.max}</span>
              </td>
              <td className="text-zinc-600 dark:text-zinc-400">{b.evidence.join(' · ')}</td>
            </tr>
          ))}
          {!!fit.red_flags?.length && <tr><td>Red flags</td><td /><td className="text-red-600">{fit.red_flags.join(' · ')}</td></tr>}
        </tbody>
      </table>
    </details>
  );
}
