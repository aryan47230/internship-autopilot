import Link from 'next/link';
import { APP_STATUSES } from '@autopilot/core/types';
import { requireAuth } from '@/lib/auth';
import { db } from '@/lib/db';
import { ago, STAGES, STATUS_CLS, statusLabel } from '@/lib/format';
import { CompanyAvatar, PageHeader, Tabs } from '../ui';
import { InboxImport } from './inbox-import';

const fmt = (d: string | Date | null) => (d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '—');

export default async function Applications({ searchParams }: { searchParams: Promise<{ status?: string; stage?: string }> }) {
  await requireAuth();
  const sp = await searchParams;
  const status = sp.status && (APP_STATUSES as readonly string[]).includes(sp.status) ? sp.status : null;
  const stage = !status ? STAGES.find((s) => s.key === sp.stage) ?? null : null;
  const statuses = status ? [status] : stage ? stage.statuses : null;
  const { rows } = await db().query(
    `select a.id, a.status, a.priority, a.approved_at, a.submitted_at, a.first_response_at, a.follow_up_at, a.updated_at,
            j.company, j.role, j.location, j.season, j.source, j.apply_url, j.fit_score,
            (select max(version) from packets p where p.application_id = a.id) as packet_v
       from applications a join jobs j on j.id = a.job_id
      where ($1::text[] is null and a.status not in ('skipped','new')) or a.status::text = any($1::text[])
      order by a.updated_at desc limit 500`, [statuses]);
  const { rows: counts } = await db().query(`select status::text, count(*)::int n from applications group by 1`);
  const n = (ss: string[]) => counts.filter((c) => ss.includes(c.status)).reduce((a, c) => a + c.n, 0);
  const all = n(STAGES.flatMap((s) => s.statuses));
  return (
    <div>
      <PageHeader title="Tracker" subtitle="Every application, from shortlisted to offer." />
      <InboxImport />
      <Tabs tabs={[
        { href: '/applications', label: 'All', on: !statuses, count: all },
        ...STAGES.map((s) => ({ href: `/applications?stage=${s.key}`, label: s.label, on: stage?.key === s.key, count: n(s.statuses) })),
        ...(status ? [{ href: `/applications?status=${status}`, label: statusLabel(status), on: true, count: n([status]) }] : []),
      ]} />
      {rows.length === 0 ? (
        <div className="panel p-10 text-center">
          <p className="font-medium">Nothing here yet</p>
          <p className="subtle mt-1">Shortlist jobs from the <Link className="underline" href="/jobs">Jobs</Link> page to start applications.</p>
        </div>
      ) : (
        <div className="panel overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-zinc-100 dark:border-zinc-800"><tr><th>Job</th><th>Status</th><th>Fit</th><th>Applied</th><th>Waiting</th><th>Follow up</th><th /></tr></thead>
            <tbody className="divide">{rows.map((r) => {
              const stale = r.submitted_at && !r.first_response_at && Date.now() - new Date(r.submitted_at).getTime() > 30 * 86_400_000;
              return (
                <tr key={r.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40">
                  <td>
                    <Link href={`/review/${r.id}`} className="flex items-center gap-3">
                      <CompanyAvatar name={r.company} size="h-8 w-8 text-xs" />
                      <span className="min-w-0">
                        <span className="block font-medium">{r.role}{r.priority === 'high' && <span className="ml-1 text-amber-500" title="High priority">★</span>}</span>
                        <span className="block text-xs text-zinc-500">{r.company}{r.location && ` · ${r.location}`}</span>
                      </span>
                    </Link>
                  </td>
                  <td><span className={`badge ${STATUS_CLS[r.status] ?? 'bg-zinc-100'}`}>{statusLabel(r.status)}</span></td>
                  <td className="text-zinc-600">{r.fit_score ?? '—'}</td>
                  <td className="whitespace-nowrap text-zinc-600" title={r.approved_at ? `Approved ${new Date(r.approved_at).toLocaleDateString()}` : undefined}>{fmt(r.submitted_at)}</td>
                  <td className={`whitespace-nowrap ${stale ? 'text-red-600' : 'text-zinc-600'}`}>{r.submitted_at && !r.first_response_at ? ago(r.submitted_at) : '—'}</td>
                  <td className="whitespace-nowrap text-zinc-600">{fmt(r.follow_up_at)}</td>
                  <td className="whitespace-nowrap text-right text-xs text-zinc-400" title={`Source: ${r.source}`}>{r.packet_v ? `v${r.packet_v}` : ''}</td>
                </tr>);
            })}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
