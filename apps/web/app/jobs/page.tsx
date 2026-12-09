import Link from 'next/link';
import { requireAuth } from '@/lib/auth';
import { addManualUrl } from '@/lib/actions';
import { db } from '@/lib/db';
import { ago, compLabel, flagCls, TIER_BADGE } from '@/lib/format';
import { CompanyAvatar, FitBadge, JobActions, JobTabs, PageHeader } from '../ui';
import { BEST_MATCH_SQL, SORT_WEIGHTS_LATERAL } from '@autopilot/core/quality';
import { FitDetails } from './fit';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const many = (v: string | string[] | undefined) => (v == null ? [] : Array.isArray(v) ? v : [v]);

const SORTS: Record<string, string> = {
  best: `${BEST_MATCH_SQL} desc`,
  recent: 'j.first_seen_anywhere desc',
  source: 'j.source_tier asc, j.quality_score desc',
  fit: 'coalesce(j.fit_score, j.profile_fit) desc nulls last',
  competition: 'coalesce(j.applicant_count, j.competition_score) asc nulls last',
  deadline: 'j.deadline asc nulls last',
};

export default async function Jobs({ searchParams }: { searchParams: Promise<SP> }) {
  await requireAuth();
  const sp = await searchParams;
  const tiers = many(sp.tier).length ? many(sp.tier).map(Number) : [1, 2];
  const sort = SORTS[one(sp.sort) ?? 'best'] ? one(sp.sort) ?? 'best' : 'best';
  const posted = one(sp.posted) ?? 'any';
  const view = one(sp.view) ?? 'untriaged';
  const q = one(sp.q) ?? '';
  const page = Math.max(1, Number(one(sp.page) ?? 1));
  const { rows: [prof] } = await db().query(`select data from profile order by updated_at desc limit 1`);
  const needsSponsor = !!(prof?.data?.work_authorization?.needs_sponsorship_now || prof?.data?.work_authorization?.needs_sponsorship_future);
  // Settings → Job search decides whether "no sponsorship" roles are hidden (filter_reason) or kept with a 🛂 flag.
  // ?sponsor=hide hides the flagged ones on this page only.
  const hideNoSponsor = one(sp.sponsor) === 'hide';

  const where: string[] = ['j.source_tier = any($1)'];
  const params: unknown[] = [tiers];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (one(sp.closed) !== '1') where.push('not j.is_closed');
  if (one(sp.hidden) !== '1') where.push('j.hidden_reason is null and j.filter_reason is null');
  if (one(sp.direct) === '1') where.push('j.is_direct_link');
  if (posted !== 'any') where.push(`j.first_seen_anywhere > now() - (${p(Number(posted))} || ' days')::interval`);
  if (q) where.push(`(j.company ilike ${p(`%${q}%`)} or j.role ilike $${params.length} or j.location ilike $${params.length})`);
  if (one(sp.ats)) where.push(`j.ats = ${p(one(sp.ats))}`);
  if (hideNoSponsor) where.push(`not ('🛂 no sponsorship' = any(coalesce(j.flags, '{}')))`);
  if (one(sp.term)) where.push(`${p(one(sp.term))} = any(j.terms)`);
  if (view === 'untriaged') where.push(`(a.id is null or a.status = 'new')`);
  else if (view === 'shortlisted') where.push(`a.status not in ('new','skipped')`);
  else if (view === 'skipped') where.push(`a.status = 'skipped'`);

  const sql = `select j.*, a.id as app_id, a.status as app_status, a.priority
     from jobs j left join applications a on a.job_id = j.id, ${SORT_WEIGHTS_LATERAL}
     where ${where.join(' and ')} order by ${SORTS[sort]} limit 50 offset ${(page - 1) * 50}`;
  const { rows: jobs } = await db().query(sql, params);
  const { rows: [cnt] } = await db().query(`select count(*)::int as n from jobs j left join applications a on a.job_id = j.id where ${where.join(' and ')}`, params);

  const link = (patch: Record<string, string | string[] | null>) => {
    const u = new URLSearchParams();
    const merged: SP = { ...sp, ...patch, page: patch.page as string ?? undefined };
    for (const [k, v] of Object.entries(merged)) for (const x of many(v ?? undefined)) if (x != null) u.append(k, x);
    return `/jobs?${u}`;
  };
  const activeFilters = [one(sp.ats), one(sp.term), one(sp.direct), one(sp.closed), one(sp.hidden), hideNoSponsor ? '1' : undefined, posted !== 'any' ? posted : undefined, many(sp.tier).length ? '1' : undefined].filter(Boolean).length;

  return (
    <div>
      <PageHeader title="Jobs" subtitle={<>{cnt.n} {cnt.n === 1 ? 'job' : 'jobs'}{needsSponsor && (hideNoSponsor ? ' · hiding roles that won\'t sponsor a visa' : ' · roles that won\'t sponsor a visa are flagged 🛂')}</>}>
        <details className="relative">
          <summary className="btn cursor-pointer list-none">+ Add a job</summary>
          <form action={addManualUrl} className="panel absolute right-0 z-20 mt-2 flex w-80 gap-2 p-3 shadow-lg">
            <input name="url" type="url" required className="input" placeholder="Paste a job posting URL" /><button className="btn-primary">Add</button>
          </form>
        </details>
        <Link href="/resume" className="btn">Tailor a resume to a JD</Link>
      </PageHeader>
      <JobTabs current={view as 'untriaged' | 'shortlisted' | 'skipped' | 'all'} />

      <form action="/jobs" className="mb-4 space-y-2">
        <input type="hidden" name="view" value={view} />
        <div className="grid gap-2 sm:grid-cols-[1fr_12rem_auto]">
          <input name="q" defaultValue={q} className="input" placeholder="Search company, role or city" />
          <select name="sort" defaultValue={sort} className="input">
            <option value="best">Best match</option><option value="recent">Most recent</option><option value="fit">Highest fit</option>
            <option value="competition">Least competition</option><option value="deadline">Deadline soonest</option><option value="source">Best source first</option></select>
          <button className="btn-primary">Search</button>
        </div>
        <details className="text-sm" open={activeFilters > 0}>
          <summary className="btn-ghost cursor-pointer px-1">Filters{activeFilters > 0 && <span className="count ml-1">{activeFilters}</span>}</summary>
          <div className="panel mt-2 grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1"><span className="block text-xs text-zinc-500">Posted</span><select name="posted" defaultValue={posted} className="input"><option value="1">Last 24 hours</option><option value="3">Last 3 days</option><option value="7">Last 7 days</option><option value="14">Last 14 days</option><option value="any">Any time</option></select></label>
            <label className="space-y-1"><span className="block text-xs text-zinc-500">Term</span><select name="term" defaultValue={one(sp.term) ?? ''} className="input"><option value="">Any I want</option><option>Summer 2027</option><option>Fall 2027</option><option>Spring 2027</option></select></label>
            <label className="space-y-1"><span className="block text-xs text-zinc-500">Application system</span><select name="ats" defaultValue={one(sp.ats) ?? ''} className="input"><option value="">Any</option><option>greenhouse</option><option>lever</option><option>ashby</option><option>workday</option><option>other</option></select></label>
            <fieldset className="space-y-1"><legend className="mb-1 text-xs text-zinc-500">Source quality</legend>
              <div className="flex flex-wrap gap-x-3 gap-y-1">{[1, 2, 3, 4].map((t) => (<label key={t} className="flex items-center gap-1.5"><input type="checkbox" name="tier" value={t} defaultChecked={tiers.includes(t)} />{TIER_BADGE[t].label}</label>))}</div></fieldset>
            <div className="flex flex-wrap gap-x-4 gap-y-1 sm:col-span-2 lg:col-span-4">
              <label className="flex items-center gap-1.5"><input type="checkbox" name="direct" value="1" defaultChecked={one(sp.direct) === '1'} />Direct company link only</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" name="closed" value="1" defaultChecked={one(sp.closed) === '1'} />Include closed</label>
              <label className="flex items-center gap-1.5" title="Roles your search settings hide: outside ECE/CS/DS, wrong term, Master's/PhD only, ..."><input type="checkbox" name="hidden" value="1" defaultChecked={one(sp.hidden) === '1'} />Include filtered out</label>
              {needsSponsor && <label className="flex items-center gap-1.5" title="Roles that say they won't sponsor a visa. Your profile says you need sponsorship now or later."><input type="checkbox" name="sponsor" value="hide" defaultChecked={hideNoSponsor} />Hide roles with no visa sponsorship</label>}
              <Link href={`/jobs?view=${view}`} className="ml-auto text-zinc-500 underline">Clear filters</Link>
            </div>
          </div>
        </details>
      </form>

      {jobs.length === 0 ? (
        <div className="panel p-10 text-center">
          <p className="font-medium">No jobs here</p>
          <p className="subtle mt-1">{view === 'untriaged' ? 'You\'re all caught up. New roles show up after each scan.' : 'Try another tab or clear your filters.'}</p>
        </div>
      ) : (
        <div className="panel divide">
          {jobs.map((j) => {
            const comp = compLabel(j.competition_score);
            return (
              <div key={j.id} className="flex flex-wrap items-start gap-4 px-4 py-4 sm:flex-nowrap">
                <CompanyAvatar name={j.company} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-semibold">{j.role}</span>
                    {j.priority === 'high' && <span className="text-amber-500" title="High priority">★</span>}
                  </div>
                  <div className="text-sm text-zinc-600 dark:text-zinc-400">{j.company} · {j.location ?? 'Location not listed'} · {ago(j.first_seen_anywhere)}</div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {(j.terms ?? []).length > 0 && <span className="pill">{j.terms.join(' / ')}</span>}
                    {j.pay && <span className="pill">{j.pay}</span>}
                    <span className={`badge ${TIER_BADGE[j.source_tier].cls}`} title="How trustworthy the source is">{TIER_BADGE[j.source_tier].label}</span>
                    {comp && <span className="pill" title="Estimated">{comp}</span>}
                    {j.is_closed && <span className="pill">Closed</span>}
                    {(j.flags ?? []).map((f: string) => <span key={f} className={`badge ${flagCls(f)}`}
                      title={f.startsWith('🛂') ? 'The posting says it will not sponsor a visa. Check whether that covers only now or also after graduation.' : undefined}>{f}</span>)}
                    {!(j.flags ?? []).length && j.no_sponsorship && <span className={`badge ${flagCls('🛂')}`}>🛂 no sponsorship</span>}
                    {!(j.flags ?? []).length && j.citizenship_required && <span className={`badge ${flagCls('🇺🇸')}`}>🇺🇸 US citizenship</span>}
                    {j.hidden_reason && <span className="badge bg-red-50 text-red-700">{j.hidden_reason}</span>}
                    {j.filter_reason && <span className="badge bg-red-50 text-red-700">filtered: {j.filter_reason}</span>}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs">
                    {j.fit_breakdown && <FitDetails fit={j.fit_breakdown} />}
                    <details className="text-zinc-500">
                      <summary className="cursor-pointer hover:text-zinc-900 dark:hover:text-zinc-100">Source</summary>
                      <div className="mt-1">{j.ats} · quality {j.quality_score}{j.all_sources?.length > 1 && <> · seen on {j.all_sources.join(', ')}</>}</div>
                    </details>
                  </div>
                </div>
                <FitBadge score={j.fit_score ?? j.profile_fit} title={j.fit_score != null ? 'Fit score' : 'Match with your portfolio and resume'} />
                <JobActions jobId={j.id} appId={j.app_id} appStatus={j.app_status} applyUrl={j.apply_url} />
              </div>);
          })}
        </div>
      )}
      <div className="mt-4 flex justify-between text-sm">
        {page > 1 ? <Link className="btn" href={link({ page: String(page - 1) })}>← Previous</Link> : <span />}
        {page * 50 < cnt.n && <Link className="btn" href={link({ page: String(page + 1) })}>Next →</Link>}
      </div>
    </div>
  );
}
