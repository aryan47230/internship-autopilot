import Link from 'next/link';
import { requireAuth } from '@/lib/auth';
import { db } from '@/lib/db';
import { ago, STATUS_CLS } from '@/lib/format';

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
     where a.status in ('dry_run_ok','needs_input','submit_failed','approved') order by a.status = 'dry_run_ok' desc, a.updated_at desc limit 20`);
  const { rows: health } = await db().query(`
    select s.id, s.label, s.last_ingested,
      (select error from ingest_runs r where r.source = s.id order by started_at desc limit 1) as last_error,
      (select count(*)::int from jobs where s.id = any(all_sources) and first_seen_anywhere > now() - interval '24 hours') as new24
      from sources s where s.enabled order by s.default_tier, s.id`);
  const heardPct = k.applied ? Math.round((100 * k.heard) / k.applied) : 0;
  const tiles = [
    ['Applied', k.applied], ['Heard back', `${k.heard} (${heardPct}%)`], ['OAs', k.oas], ['Interviews', k.interviews], ['Offers', k.offers],
    ['Awaiting you', `${k.review} review · ${k.input} input`],
  ];
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {tiles.map(([label, v]) => (
          <div key={label as string} className="card"><div className="text-xs text-zinc-500">{label}</div><div className="mt-1 text-xl font-semibold">{v}</div></div>
        ))}
      </div>
      <p className="text-sm text-zinc-500">{j.open} open roles tracked · {j.new24} new in the last 24h · {k.preparing} packets in progress · {k.queued} approved and queued to submit · <Link className="underline" href="/jobs">Browse jobs →</Link></p>

      <section className="card">
        <h2 className="mb-2 font-semibold">Awaiting you</h2>
        {waiting.length === 0 ? <p className="text-sm text-zinc-500">Nothing to review. Shortlist some jobs and packets will show up here after their dry run.</p> : (
          <table className="w-full text-sm"><tbody>
            {waiting.map((w) => (
              <tr key={w.id} className="border-t border-zinc-100 dark:border-zinc-800">
                <td><Link className="font-medium underline" href={`/review/${w.id}`}>{w.company}</Link> · {w.role}</td>
                <td><span className={`badge ${STATUS_CLS[w.status] ?? ''}`}>{w.status.replace(/_/g, ' ')}</span></td>
                <td className="text-zinc-500">fit {w.fit_score ?? '—'}</td><td className="text-zinc-500">{ago(w.updated_at)}</td>
              </tr>))}
          </tbody></table>)}
      </section>

      <section className="card">
        <h2 className="mb-2 font-semibold">Sources health</h2>
        <table className="w-full text-sm"><thead><tr><th>Source</th><th>Last success</th><th>New (24h)</th><th>Last error</th></tr></thead><tbody>
          {health.map((h) => (<tr key={h.id}><td>{h.label}</td><td>{ago(h.last_ingested)}</td><td>{h.new24}</td><td className="text-red-600">{h.last_error ?? ''}</td></tr>))}
        </tbody></table>
      </section>
    </div>
  );
}
