import Link from 'next/link';
import { requireAuth } from '@/lib/auth';
import { addJobPacket, addManualUrl, triage } from '@/lib/actions';
import { db } from '@/lib/db';
import { ago, compDot, TIER_BADGE } from '@/lib/format';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const many = (v: string | string[] | undefined) => (v == null ? [] : Array.isArray(v) ? v : [v]);

const SORTS: Record<string, string> = {
  best: `(w.fit * coalesce(j.fit_score, j.profile_fit, 50) + w.quality * j.quality_score
          + w.freshness * greatest(0, 100 - extract(epoch from now() - j.first_seen_anywhere) / 86400 * 100 / 30)
          + w.competition * (100 - coalesce(j.competition_score, 50))) desc`,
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
  const notCitizen = prof?.data?.work_authorization?.citizen === false;

  const where: string[] = ['j.source_tier = any($1)'];
  const params: unknown[] = [tiers];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (one(sp.closed) !== '1') where.push('not j.is_closed');
  if (one(sp.hidden) !== '1') where.push('j.hidden_reason is null');
  if (one(sp.direct) === '1') where.push('j.is_direct_link');
  if (posted !== 'any') where.push(`j.first_seen_anywhere > now() - (${p(Number(posted))} || ' days')::interval`);
  if (q) where.push(`(j.company ilike ${p(`%${q}%`)} or j.role ilike $${params.length} or j.location ilike $${params.length})`);
  if (one(sp.ats)) where.push(`j.ats = ${p(one(sp.ats))}`);
  if (needsSponsor) where.push('not j.no_sponsorship');
  if (notCitizen) where.push('not j.citizenship_required');
  if (view === 'untriaged') where.push(`(a.id is null or a.status = 'new')`);
  else if (view === 'shortlisted') where.push(`a.status not in ('new','skipped')`);
  else if (view === 'skipped') where.push(`a.status = 'skipped'`);

  const sql = `select j.*, a.id as app_id, a.status as app_status, a.priority
     from jobs j left join applications a on a.job_id = j.id,
     lateral (select (sort_weights->>'fit')::float as fit, (sort_weights->>'quality')::float as quality,
                     (sort_weights->>'freshness')::float as freshness, (sort_weights->>'competition')::float as competition from settings) w
     where ${where.join(' and ')} order by ${SORTS[sort]} limit 50 offset ${(page - 1) * 50}`;
  const { rows: jobs } = await db().query(sql, params);
  const { rows: [cnt] } = await db().query(`select count(*)::int as n from jobs j left join applications a on a.job_id = j.id where ${where.join(' and ')}`, params);

  const link = (patch: Record<string, string | string[] | null>) => {
    const u = new URLSearchParams();
    const merged: SP = { ...sp, ...patch, page: patch.page as string ?? undefined };
    for (const [k, v] of Object.entries(merged)) for (const x of many(v ?? undefined)) if (x != null) u.append(k, x);
    return `/jobs?${u}`;
  };
  const chip = (on: boolean) => `badge border ${on ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200' : 'border-zinc-300 text-zinc-600'}`;

  return (
    <div className="space-y-4">
      <form className="card flex flex-wrap items-end gap-3 text-sm" action="/jobs">
        <label>Search<input name="q" defaultValue={q} className="input" placeholder="company, role, city" /></label>
        <label>Sort<select name="sort" defaultValue={sort} className="input">
          <option value="best">Best match</option><option value="recent">Most recent</option><option value="source">Best source first</option>
          <option value="competition">Least competition</option><option value="fit">Highest fit</option><option value="deadline">Deadline soonest</option></select></label>
        <label>Posted<select name="posted" defaultValue={posted} className="input"><option value="1">24h</option><option value="3">3 days</option><option value="7">7 days</option><option value="14">14 days</option><option value="any">Any</option></select></label>
        <label>ATS<select name="ats" defaultValue={one(sp.ats) ?? ''} className="input"><option value="">Any</option><option>greenhouse</option><option>lever</option><option>ashby</option><option>workday</option><option>other</option></select></label>
        <fieldset className="flex items-center gap-2"><legend className="text-xs">Board</legend>
          {[1, 2, 3, 4].map((t) => (<label key={t} className="flex items-center gap-1"><input type="checkbox" name="tier" value={t} defaultChecked={tiers.includes(t)} />{TIER_BADGE[t].label}</label>))}</fieldset>
        <label className="flex items-center gap-1"><input type="checkbox" name="direct" value="1" defaultChecked={one(sp.direct) === '1'} />Direct link only</label>
        <label className="flex items-center gap-1"><input type="checkbox" name="closed" value="1" defaultChecked={one(sp.closed) === '1'} />Show closed</label>
        <label className="flex items-center gap-1" title="Roles outside ECE/CS (marketing, HR, business development, ...)"><input type="checkbox" name="hidden" value="1" defaultChecked={one(sp.hidden) === '1'} />Show non-ECE/CS</label>
        <input type="hidden" name="view" value={view} />
        <button className="btn">Apply filters</button>
      </form>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {['untriaged', 'shortlisted', 'skipped', 'all'].map((v) => <Link key={v} href={link({ view: v, page: null })} className={chip(view === v)}>{v}</Link>)}
        <span className="text-zinc-500">· {cnt.n} jobs{needsSponsor ? ' · hiding "no sponsorship" roles' : ''}</span>
        <details className="ml-auto">
          <summary className="btn cursor-pointer">Generate packet from a JD</summary>
          <form action={addJobPacket} className="grid gap-2 p-2">
            <input className="input" name="company" placeholder="Company" required maxLength={200} />
            <input className="input" name="role" placeholder="Job title" required maxLength={200} />
            <input className="input" name="location" placeholder="Location (optional)" maxLength={200} />
            <input className="input" name="url" type="url" placeholder="Job posting URL" required />
            <textarea className="input" name="jd" placeholder="Paste the job description" rows={8} required minLength={40} maxLength={40000} />
            <button className="btn">Generate for manual application</button>
          </form>
        </details>
        <form action={addManualUrl} className="ml-auto flex gap-2"><input name="url" className="input w-64" placeholder="Paste a job URL to add it" /><button className="btn">Add</button></form>
      </div>

      <div className="space-y-2">
        {jobs.map((j) => (
          <div key={j.id} className="card flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{j.company}</span>
                <span className={`badge ${TIER_BADGE[j.source_tier].cls}`}>{TIER_BADGE[j.source_tier].label}</span>
                <span className="text-xs">{compDot(j.competition_score)}</span>
                {(j.fit_score ?? j.profile_fit) != null && <span className="badge bg-zinc-100 dark:bg-zinc-800" title={j.fit_score != null ? 'AI fit score' : 'Match with your portfolio and resume'}>fit {j.fit_score ?? j.profile_fit}</span>}
                {j.priority === 'high' && <span className="badge bg-rose-100 text-rose-800">★ priority</span>}
                {j.is_closed && <span className="badge bg-zinc-200 text-zinc-600">🔒 closed</span>}
                {j.no_sponsorship && <span title="No sponsorship">🛂</span>}{j.citizenship_required && <span title="US citizenship required">🇺🇸</span>}
              </div>
              <div className="text-sm">{j.role}</div>
              <div className="text-xs text-zinc-500">
                {j.location ?? '—'} · {j.pay ?? 'pay not listed'} · first seen {ago(j.first_seen_anywhere)} · {j.ats} · q{j.quality_score}
                {j.all_sources?.length > 1 && <> · seen on {j.all_sources.join(', ')}</>}
                {j.hidden_reason && <span className="text-red-600"> · {j.hidden_reason}</span>}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {j.apply_url && <a className="btn" href={j.apply_url} target="_blank" rel="noreferrer noopener">Open ↗</a>}
              {j.app_id && !['new', 'skipped'].includes(j.app_status) ? (
                <Link className="btn" href={`/review/${j.app_id}`}>{j.app_status.replace(/_/g, ' ')} →</Link>
              ) : (<>
                <form action={triage.bind(null, j.id, 'skip')}><button className="btn" title="Skip">✕ Skip</button></form>
                <form action={triage.bind(null, j.id, 'priority')}><button className="btn" title="High priority">★</button></form>
                <form action={triage.bind(null, j.id, 'shortlist')}><button className="btn-primary" title="Shortlist: builds packet + dry run">✓ Shortlist</button></form>
              </>)}
            </div>
          </div>
        ))}
      </div>
      <div className="flex justify-between text-sm">
        {page > 1 ? <Link className="btn" href={link({ page: String(page - 1) })}>← Prev</Link> : <span />}
        {page * 50 < cnt.n && <Link className="btn" href={link({ page: String(page + 1) })}>Next →</Link>}
      </div>
    </div>
  );
}
