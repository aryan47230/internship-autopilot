import { requireAuth } from '@/lib/auth';
import { addBoard, saveSettings, setSourceTier } from '@/lib/actions';
import { db } from '@/lib/db';
import { ago } from '@/lib/format';

export default async function Settings() {
  await requireAuth();
  const { rows: [s] } = await db().query(`select * from settings`);
  const { rows: sources } = await db().query(`select * from sources order by coalesce(user_tier, default_tier), id`);
  const { rows: boards } = await db().query(`select * from watch_boards order by added_by, ats, board`);
  return (
    <div className="space-y-4">
      <form action={saveSettings} className="card grid gap-3 text-sm sm:grid-cols-5">
        <h2 className="font-semibold sm:col-span-5">Submission limits (hard caps: 25/day, 3/hour per ATS, 30 s minimum gap)</h2>
        <label>Max per day<input name="max_per_day" type="number" defaultValue={s.max_per_day} max={25} className="input" /></label>
        <label>Max per hour per ATS<input name="max_per_hour_per_domain" type="number" defaultValue={s.max_per_hour_per_domain} max={3} className="input" /></label>
        <label>Min gap (s)<input name="min_gap_seconds" type="number" defaultValue={s.min_gap_seconds} min={30} className="input" /></label>
        <label>Max gap (s)<input name="max_gap_seconds" type="number" defaultValue={s.max_gap_seconds} className="input" /></label>
        <label>Target season year<input name="target_season" defaultValue={s.target_season} className="input" /></label>
        <div><button className="btn">Save</button></div>
      </form>

      <section className="card text-sm">
        <h2 className="mb-2 font-semibold">Sources (override a tier to promote or demote a board)</h2>
        <table className="w-full"><thead><tr><th>Source</th><th>Default tier</th><th>Your tier</th><th>Last ingest</th><th>Jobs found</th></tr></thead><tbody>
          {sources.map((x) => (<tr key={x.id}><td>{x.label}</td><td>{x.default_tier}</td>
            <td className="flex gap-1">{[1, 2, 3, 4].map((t) => (<form key={t} action={setSourceTier.bind(null, x.id, x.user_tier === t ? null : t)}><button className={`badge border ${x.user_tier === t ? 'border-emerald-600 bg-emerald-50' : ''}`}>{t}</button></form>))}</td>
            <td>{ago(x.last_ingested)}</td><td>{x.jobs_found ?? 0}</td></tr>))}
        </tbody></table>
      </section>

      <section className="card space-y-2 text-sm">
        <h2 className="font-semibold">Company career boards watched ({boards.length})</h2>
        <p className="text-zinc-500">Polled every 2 hours for intern / co-op roles. Boards are added automatically when a job from that company shows up anywhere.</p>
        <form action={addBoard} className="flex flex-wrap gap-2">
          <select name="ats" className="input w-36"><option>greenhouse</option><option>lever</option><option>ashby</option></select>
          <input name="board" placeholder="board slug, e.g. stripe" className="input w-48" required />
          <input name="company" placeholder="Company name" className="input w-48" />
          <button className="btn">Watch</button>
        </form>
        <table className="w-full"><thead><tr><th>ATS</th><th>Board</th><th>Company</th><th>Added by</th><th>Last polled</th><th>Error</th></tr></thead><tbody>
          {boards.map((b) => (<tr key={`${b.ats}:${b.board}`}><td>{b.ats}</td><td>{b.board}</td><td>{b.company}</td><td>{b.added_by}</td><td>{ago(b.last_polled)}</td><td className="text-red-600">{b.last_error}</td></tr>))}
        </tbody></table>
      </section>
    </div>
  );
}
