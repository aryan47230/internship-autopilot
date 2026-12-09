import Link from 'next/link';
import { requireAuth } from '@/lib/auth';
import { requestPicks, triage } from '@/lib/actions';
import { db } from '@/lib/db';
import { ago } from '@/lib/format';
import { CopyButton } from '../review/[id]/copy';
import { FitDetails } from '../jobs/fit';

type SP = Record<string, string | string[] | undefined>;

/** Daily picks: the best new matches of the day, each with a weighted fit, an AI review, a cover letter draft and resume edits. */
export default async function Picks({ searchParams }: { searchParams: Promise<SP> }) {
  await requireAuth();
  const sp = await searchParams;
  const { rows: days } = await db().query(`select day::text as day, count(*)::int as n from daily_picks group by day order by day desc limit 14`);
  const day = (typeof sp.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(sp.day) ? sp.day : days[0]?.day) ?? null;
  const { rows: [s] } = await db().query(`select picks_enabled, picks_hour, picks_tz, picks_count, picks_requested_at, picks_ran_on::text as ran from settings`);
  const { rows: picks } = day ? await db().query(
    `select p.*, j.company, j.role, j.location, j.apply_url, j.flags, j.terms, j.pay, j.fit_breakdown, j.first_seen_anywhere,
            a.id as app_id, a.status as app_status
       from daily_picks p join jobs j on j.id = p.job_id left join applications a on a.job_id = j.id
      where p.day = $1 order by p.rank`, [day]) : { rows: [] as any[] };

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-3 text-sm">
        <h1 className="text-lg font-semibold">★ Daily picks</h1>
        <span className="text-zinc-500">
          {s.picks_enabled ? `Every day after ${s.picks_hour}:00 (${s.picks_tz}), the top ${s.picks_count} new matches.` : 'Daily run is off (Settings → Daily picks).'}
          {' '}Nothing is sent or applied to: you triage each one.
        </span>
        <form action={requestPicks} className="ml-auto">
          {s.picks_requested_at ? <span className="text-zinc-500">Picking… refresh in a minute</span> : <button className="btn">Run picks now</button>}
        </form>
      </div>

      {days.length > 1 && (
        <div className="flex flex-wrap gap-2 text-sm">
          {days.map((d) => <Link key={d.day} href={`/picks?day=${d.day}`} className={`badge border ${d.day === day ? 'border-emerald-600 bg-emerald-50 text-emerald-800' : 'border-zinc-300'}`}>{d.day} ({d.n})</Link>)}
        </div>
      )}

      {!picks.length && <p className="card text-sm text-zinc-500">No picks yet. Press <b>Run picks now</b>, or wait for the daily run. Picks come from jobs that pass your search filters (Settings → Job search).</p>}

      {picks.map((p) => (
        <div key={p.job_id} id={p.job_id} className="card space-y-2">
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-zinc-500">#{p.rank}</span>
                <span className="font-semibold">{p.company}</span>
                {p.fit_score != null && <span className="badge bg-zinc-100 dark:bg-zinc-800" title="Weighted fit (computed)">fit {p.fit_score}</span>}
                {p.ai?.score != null && <span className="badge bg-emerald-100 text-emerald-900" title="AI review score, same weights">AI {p.ai.score}</span>}
                {(p.flags ?? []).map((f: string) => <span key={f} className={`badge ${f.startsWith('🛂') || f.startsWith('🇺🇸') ? 'bg-amber-100 text-amber-900' : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800'}`}>{f}</span>)}
              </div>
              <div className="text-sm">{p.role}</div>
              <div className="text-xs text-zinc-500">{p.location ?? '—'} · {p.pay ?? 'pay not listed'} · {(p.terms ?? []).join(' / ') || 'term not stated'} · first seen {ago(p.first_seen_anywhere)}</div>
              {p.ai?.summary && <p className="mt-1 text-sm">{p.ai.summary}</p>}
              {p.ai_error && <p className="mt-1 text-xs text-amber-700">AI review: {p.ai_error}</p>}
            </div>
            <div className="flex items-center gap-2">
              {p.apply_url && <a className="btn" href={p.apply_url} target="_blank" rel="noreferrer noopener">Open ↗</a>}
              {p.app_id && !['new', 'skipped'].includes(p.app_status) ? (
                <Link className="btn" href={`/review/${p.app_id}`}>{p.app_status.replace(/_/g, ' ')} →</Link>
              ) : p.app_status === 'skipped' ? <span className="text-xs text-zinc-500">skipped</span> : (<>
                <form action={triage.bind(null, p.job_id, 'skip')}><button className="btn" title="Skip">✕ Skip</button></form>
                <form action={triage.bind(null, p.job_id, 'priority')}><button className="btn" title="High priority">★</button></form>
                <form action={triage.bind(null, p.job_id, 'shortlist')}><button className="btn-primary" title="Shortlist: builds packet + dry run (never submits without your approval)">✓ Shortlist</button></form>
              </>)}
            </div>
          </div>

          {p.fit_breakdown && <FitDetails fit={p.fit_breakdown} />}

          {p.ai && (
            <div className="grid gap-3 text-sm md:grid-cols-2">
              <details>
                <summary className="cursor-pointer font-medium">AI score breakdown</summary>
                <ul className="ml-4 mt-1 list-disc text-xs">
                  {p.ai.buckets.map((b: any) => <li key={b.category}><b>{b.category}</b> {b.score}/{b.max}: {b.evidence.join(' · ')}</li>)}
                  {p.ai.red_flags?.length > 0 && <li className="text-red-600">Red flags: {p.ai.red_flags.join(' · ')}</li>}
                </ul>
                {p.ai.gaps?.length > 0 && <>
                  <div className="mt-2 font-medium">Gaps</div>
                  <ul className="ml-4 list-disc text-xs">{p.ai.gaps.map((g: any) => <li key={g.gap}>{g.gap}: {g.steps.join('; ')}</li>)}</ul>
                </>}
              </details>
              <details>
                <summary className="cursor-pointer font-medium">Resume edits ({p.ai.resume_edits.length})</summary>
                <ol className="ml-4 mt-1 list-decimal text-xs">{p.ai.resume_edits.map((e: string, i: number) => <li key={i}>{e}</li>)}</ol>
                {p.ai.missing_keywords?.length > 0 && <p className="mt-1 text-xs">Missing keywords: {p.ai.missing_keywords.join(', ')}</p>}
              </details>
              <details className="md:col-span-2">
                <summary className="cursor-pointer font-medium">Cover letter draft</summary>
                <div className="mt-1 whitespace-pre-wrap rounded bg-zinc-50 p-2 text-xs dark:bg-zinc-900">{p.ai.cover_letter}</div>
                <div className="mt-1"><CopyButton text={p.ai.cover_letter} /></div>
              </details>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
