import Link from 'next/link';
import { APP_STATUSES } from '@autopilot/core/types';
import { requireAuth } from '@/lib/auth';
import { db } from '@/lib/db';
import { ago, STATUS_CLS } from '@/lib/format';

export default async function Applications({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  await requireAuth();
  const { status } = await searchParams;
  const filter = status && (APP_STATUSES as readonly string[]).includes(status) ? status : null;
  const { rows } = await db().query(
    `select a.id, a.status, a.priority, a.approved_at, a.submitted_at, a.first_response_at, a.follow_up_at, a.updated_at,
            j.company, j.role, j.location, j.season, j.source, j.apply_url, j.fit_score,
            (select max(version) from packets p where p.application_id = a.id) as packet_v
       from applications a join jobs j on j.id = a.job_id
      where ($1::app_status is null and a.status <> 'skipped') or a.status = $1::app_status
      order by a.updated_at desc limit 500`, [filter]);
  const { rows: counts } = await db().query(`select status, count(*)::int n from applications group by 1 order by 1`);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 text-sm">
        <Link href="/applications" className="badge border">all</Link>
        {counts.map((c) => <Link key={c.status} href={`/applications?status=${c.status}`} className={`badge ${STATUS_CLS[c.status] ?? 'bg-zinc-100'}`}>{c.status.replace(/_/g, ' ')} {c.n}</Link>)}
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr><th>Company</th><th>Role</th><th>Location</th><th>Status</th><th>Fit</th><th>Source</th><th>Packet</th><th>Approved</th><th>Applied</th><th>Days since</th><th>Follow-up</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id} className="border-t border-zinc-100 dark:border-zinc-800">
              <td><Link className="font-medium underline" href={`/review/${r.id}`}>{r.company}</Link>{r.priority === 'high' && ' ★'}</td>
              <td>{r.role}</td><td className="text-zinc-500">{r.location}</td>
              <td><span className={`badge ${STATUS_CLS[r.status] ?? 'bg-zinc-100'}`}>{r.status.replace(/_/g, ' ')}</span></td>
              <td>{r.fit_score ?? '—'}</td><td className="text-zinc-500">{r.source}</td><td>{r.packet_v ? `v${r.packet_v}` : '—'}</td>
              <td>{r.approved_at ? new Date(r.approved_at).toLocaleDateString() : '—'}</td>
              <td>{r.submitted_at ? new Date(r.submitted_at).toLocaleDateString() : '—'}</td>
              <td className={r.submitted_at && !r.first_response_at && Date.now() - new Date(r.submitted_at).getTime() > 30 * 86_400_000 ? 'text-red-600' : ''}>{r.submitted_at && !r.first_response_at ? ago(r.submitted_at) : '—'}</td>
              <td>{r.follow_up_at ? new Date(r.follow_up_at).toLocaleDateString() : '—'}</td>
            </tr>))}</tbody>
        </table>
      </div>
    </div>
  );
}
