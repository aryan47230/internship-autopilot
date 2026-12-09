import Link from 'next/link';
import { requireAuth } from '@/lib/auth';
import { db } from '@/lib/db';
import { ago, STATUS_CLS, statusLabel } from '@/lib/format';
import { CompanyAvatar, PageHeader } from './ui';

export default async function Dashboard() {
  await requireAuth();
  const { rows: [k] } = await db().query(`
    select count(*) filter (where submitted_at is not null)::int as applied,
           count(*) filter (where status in ('heard_back','oa','interviewing','offer','rejected'))::int as heard,
           count(*) filter (where status = 'oa')::int as oas,
           count(*) filter (where status = 'interviewing')::int as interviews,
           count(*) filter (where status = 'offer')::int as offers,
           count(*) filter (where status = 'dry_run_ok')::int as review,
           count(*) filter (where status in ('needs_input','submit_failed'))::int as input,
           count(*) filter (where status in ('shortlisted','packet_drafted'))::int as preparing,
           count(*) filter (where status = 'approved')::int as queued
      from applications`);
  const { rows: [j] } = await db().query(`select count(*) filter (where not is_closed and source_tier < 4 and hidden_reason is null and filter_reason is null)::int as open,
      count(*) filter (where not is_closed and source_tier < 4 and hidden_reason is null and filter_reason is null and first_seen_anywhere > now() - interval '24 hours')::int as new24
      from jobs`);
  const { rows: waiting } = await db().query(`
    select a.id, a.status, a.updated_at, j.company, j.role, j.fit_score from applications a join jobs j on j.id = a.job_id
     where a.status in ('dry_run_ok','needs_input','submit_failed') order by a.status = 'dry_run_ok' desc, a.updated_at desc limit 20`);
  const { rows: [picks] } = await db().query(`select count(*)::int as n from daily_picks where day = (select max(day) from daily_picks)`);
  const heardPct = k.applied ? Math.round((100 * k.heard) / k.applied) : 0;
  const stats: [string, string | number, string][] = [
    ['Applied', k.applied, '/applications?stage=applied'], ['Heard back', k.applied ? `${k.heard} · ${heardPct}%` : k.heard, '/applications?stage=interviewing'],
    ['Online assessments', k.oas, '/applications?status=oa'], ['Interviews', k.interviews, '/applications?status=interviewing'], ['Offers', k.offers, '/applications?stage=offer'],
  ];
  const next: [string, string, string][] = [
    ['/jobs', `${j.new24} new ${j.new24 === 1 ? 'job' : 'jobs'} today`, `${j.open} open roles to browse`],
    ['/picks', 'Today\'s top picks', picks?.n ? `${picks.n} ranked matches` : 'Ranked matches with fit scores'],
    ['/resume', 'Tailor a resume', 'Paste a job description, get a PDF'],
  ];
  return (
    <div className="space-y-8">
      <PageHeader title="Home" subtitle={`${k.preparing} being prepared · ${k.queued} approved and waiting to submit`} />

      <section>
        <h2 className="section-title mb-2">Needs you {waiting.length > 0 && <span className="count ml-1">{waiting.length}</span>}</h2>
        {waiting.length === 0 ? (
          <div className="panel p-8 text-center">
            <p className="font-medium">You're all caught up</p>
            <p className="subtle mt-1">Shortlist a few jobs. Each one shows up here after its dry run, ready for you to approve.</p>
            <Link href="/jobs" className="btn-primary mt-4">Browse jobs</Link>
          </div>
        ) : (
          <div className="panel divide">
            {waiting.map((w) => (
              <Link key={w.id} href={`/review/${w.id}`} className="row">
                <CompanyAvatar name={w.company} size="h-8 w-8 text-xs" />
                <div className="min-w-0 flex-1"><div className="truncate font-medium">{w.role}</div><div className="text-sm text-zinc-500">{w.company}</div></div>
                <span className={`badge ${STATUS_CLS[w.status] ?? ''}`}>{statusLabel(w.status)}</span>
                <span className="hidden w-16 text-right text-sm text-zinc-500 sm:block">{ago(w.updated_at)}</span>
                <span className="text-zinc-300">›</span>
              </Link>))}
          </div>)}
      </section>

      <section>
        <h2 className="section-title mb-2">Your search</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {stats.map(([label, v, href]) => (
            <Link key={label} href={href} className="panel p-4 hover:border-zinc-300 dark:hover:border-zinc-700">
              <div className="text-2xl font-semibold tracking-tight">{v}</div><div className="mt-0.5 text-xs text-zinc-500">{label}</div>
            </Link>))}
        </div>
      </section>

      <section>
        <h2 className="section-title mb-2">Next steps</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {next.map(([href, title, sub]) => (
            <Link key={href} href={href} className="panel flex items-center justify-between p-4 hover:border-zinc-300 dark:hover:border-zinc-700">
              <div><div className="font-medium">{title}</div><div className="text-sm text-zinc-500">{sub}</div></div><span className="text-zinc-300">›</span>
            </Link>))}
        </div>
      </section>
    </div>
  );
}
