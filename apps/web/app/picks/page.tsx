import Link from 'next/link';
import { requireAuth } from '@/lib/auth';
import { requestPicks } from '@/lib/actions';
import { db } from '@/lib/db';
import { ago, flagCls } from '@/lib/format';
import { CompanyAvatar, FitBadge, JobActions, JobTabs, PageHeader } from '../ui';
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
    <div>
      <PageHeader title="Jobs" subtitle={<>
        {s.picks_enabled ? `Your top ${s.picks_count} new matches, picked every day after ${s.picks_hour}:00 (${s.picks_tz}).` : <>Daily picks are off. Turn them on in <Link className="underline" href="/settings#picks">Settings</Link>.</>}
        {' '}Nothing is sent until you approve it.</>}>
        <form action={requestPicks}>
          {s.picks_requested_at ? <span className="subtle">Picking… refresh in a minute</span> : <button className="btn">Run picks now</button>}
        </form>
      </PageHeader>
      <JobTabs current="picks" />

      {days.length > 1 && (
        <div className="mb-4 flex flex-wrap gap-1.5 text-sm">
          {days.map((d) => <Link key={d.day} href={`/picks?day=${d.day}`} className={`rounded-full px-3 py-1 ${d.day === day ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900' : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300'}`}>
            {new Date(`${d.day}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · {d.n}</Link>)}
        </div>
      )}

      {!picks.length && (
        <div className="panel p-10 text-center">
          <p className="font-medium">No picks yet</p>
          <p className="subtle mt-1">Press <b>Run picks now</b>, or wait for the daily run. Picks come from jobs that pass your search filters.</p>
        </div>)}

      <div className="space-y-3">
      {picks.map((p) => (
        <div key={p.job_id} id={p.job_id} className="panel p-4">
          <div className="flex flex-wrap items-start gap-4 sm:flex-nowrap">
            <CompanyAvatar name={p.company} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2"><span className="text-xs font-medium text-zinc-400">#{p.rank}</span><span className="font-semibold">{p.role}</span></div>
              <div className="text-sm text-zinc-600 dark:text-zinc-400">{p.company} · {p.location ?? 'Location not listed'} · {ago(p.first_seen_anywhere)}</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <span className="pill">{(p.terms ?? []).join(' / ') || 'Term not stated'}</span>
                {p.pay && <span className="pill">{p.pay}</span>}
                {p.ai?.score != null && <span className="badge bg-emerald-50 text-emerald-800" title="AI review score, same weights">AI score {p.ai.score}</span>}
                {(p.flags ?? []).map((f: string) => <span key={f} className={`badge ${flagCls(f)}`}>{f}</span>)}
              </div>
              {p.ai?.summary && <p className="mt-3 text-sm text-zinc-700 dark:text-zinc-300">{p.ai.summary}</p>}
              {p.ai_error && <p className="mt-2 text-xs text-amber-700">AI review: {p.ai_error}</p>}
            </div>
            <FitBadge score={p.fit_score} title="Weighted fit (computed)" />
            <JobActions jobId={p.job_id} appId={p.app_id} appStatus={p.app_status} applyUrl={p.apply_url} />
          </div>

          {(p.fit_breakdown || p.ai) && (
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 border-t border-zinc-100 pt-3 text-sm sm:pl-14 dark:border-zinc-800">
              {p.fit_breakdown && <FitDetails fit={p.fit_breakdown} />}
              {p.ai && <>
                <details className="w-full sm:w-auto">
                  <summary className="cursor-pointer text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">AI score breakdown</summary>
                  <ul className="ml-4 mt-1 list-disc text-xs">
                    {p.ai.buckets.map((b: any) => <li key={b.category}><b>{b.category}</b> {b.score}/{b.max}: {b.evidence.join(' · ')}</li>)}
                    {p.ai.red_flags?.length > 0 && <li className="text-red-600">Red flags: {p.ai.red_flags.join(' · ')}</li>}
                  </ul>
                  {p.ai.gaps?.length > 0 && <>
                    <div className="mt-2 text-xs font-medium">Gaps</div>
                    <ul className="ml-4 list-disc text-xs">{p.ai.gaps.map((g: any) => <li key={g.gap}>{g.gap}: {g.steps.join('; ')}</li>)}</ul>
                  </>}
                </details>
                <details className="w-full sm:w-auto">
                  <summary className="cursor-pointer text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">Resume edits ({p.ai.resume_edits.length})</summary>
                  <ol className="ml-4 mt-1 list-decimal text-xs">{p.ai.resume_edits.map((e: string, i: number) => <li key={i}>{e}</li>)}</ol>
                  {p.ai.missing_keywords?.length > 0 && <p className="mt-1 text-xs">Missing keywords: {p.ai.missing_keywords.join(', ')}</p>}
                </details>
                <details className="w-full">
                  <summary className="cursor-pointer text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">Cover letter draft</summary>
                  <div className="mt-1 whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 text-xs dark:bg-zinc-800/50">{p.ai.cover_letter}</div>
                  <div className="mt-1"><CopyButton text={p.ai.cover_letter} /></div>
                </details>
              </>}
            </div>
          )}
        </div>
      ))}
      </div>
    </div>
  );
}
