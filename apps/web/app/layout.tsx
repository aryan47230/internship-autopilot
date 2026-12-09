import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import './globals.css';
import { isAuthed } from '@/lib/auth';
import { db } from '@/lib/db';
import { checkDb, type DbProblem } from '@/lib/db-health';
import { logout, requestScan, setPaused } from '@/lib/actions';
import { NavLinks, type NavItem } from './nav';

export const metadata: Metadata = { title: 'Internship Autopilot', manifest: '/manifest.webmanifest' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#059669' };
export const dynamic = 'force-dynamic';

async function shellData() {
  const { rows: [s] } = await db().query(`select submissions_paused, scan_requested_at from settings`);
  const { rows: [hb] } = await db().query(`select at from worker_heartbeat`);
  const { rows: [ing] } = await db().query(`select max(finished_at) as at from ingest_runs where error is null`);
  const { rows: [n] } = await db().query(`select count(*) filter (where status in ('dry_run_ok','needs_input','submit_failed'))::int as todo from applications`);
  // Newest columns (from upgrades.sql): fails with a clear "update the database" page when a migration hasn't run.
  await db().query(`select prompt_path, pasted_reply, changes, auto_template from resume_builds limit 0`);
  return { s: s ?? { submissions_paused: true, scan_requested_at: null }, hb, ing, n: n ?? { todo: 0 } };
}
type ShellData = Awaited<ReturnType<typeof shellData>>;

function Sidebar({ data: { s, hb, ing, n } }: { data: ShellData }) {
  const online = hb && Date.now() - new Date(hb.at).getTime() < 3 * 60_000;
  const mins = ing?.at ? Math.round((Date.now() - new Date(ing.at).getTime()) / 60_000) : null;
  const lastScan = mins == null ? 'never' : mins < 60 ? `${mins}m ago` : `${Math.round(mins / 60)}h ago`;
  const items: NavItem[] = [
    { href: '/', label: 'Home', icon: 'home' },
    { href: '/jobs', label: 'Jobs', icon: 'jobs', match: ['/picks'] },
    { href: '/applications', label: 'Tracker', icon: 'tracker', match: ['/review'], count: n.todo },
    { href: '/resume', label: 'Resumes', icon: 'resume' },
    { href: '/contacts', label: 'Contacts', icon: 'contacts' },
    { href: '/profile', label: 'Profile', icon: 'profile' },
    { href: '/settings', label: 'Settings', icon: 'settings' },
  ];
  return (
    <aside className="sticky top-0 z-10 border-b border-zinc-200 bg-zinc-50/95 backdrop-blur md:h-screen md:w-60 md:shrink-0 md:border-b-0 md:border-r dark:border-zinc-800 dark:bg-zinc-900/95">
      <div className="flex h-full flex-col gap-3 p-3 md:gap-6 md:p-4">
        <div className="flex items-center justify-between gap-2">
          <Link href="/" className="flex items-center gap-2 px-1 text-[15px] font-semibold tracking-tight">
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-emerald-600 text-sm font-bold text-white">IA</span>
            Internship Autopilot
          </Link>
          <span className="md:hidden" title={online ? 'Worker online' : 'Worker offline'}><Dot on={!!online} /></span>
        </div>
        <NavLinks items={items} />

        <div className="mt-auto hidden space-y-3 text-sm md:block">
          <div className="space-y-1 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center gap-2 text-xs text-zinc-500"><Dot on={!!online} />Worker {online ? 'online' : 'offline'} · scanned {lastScan}</div>
            <form action={requestScan}>
              {s.scan_requested_at
                ? <p className="text-xs text-zinc-500">Scanning… refresh in a minute</p>
                : <button className="btn w-full">Scan for new jobs</button>}
            </form>
          </div>
          <form action={setPaused.bind(null, !s.submissions_paused)} className="rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="font-medium">Auto-submit</div>
                <div className="text-xs text-zinc-500">{s.submissions_paused ? 'Paused. Approved apps wait.' : 'On. Approved apps get sent.'}</div>
              </div>
              <button role="switch" aria-checked={!s.submissions_paused} aria-label={s.submissions_paused ? 'Resume submissions' : 'Pause submissions'}
                title={s.submissions_paused ? 'Resume submissions' : 'Pause all submissions (kill switch)'}
                className={`relative h-6 w-11 shrink-0 rounded-full transition ${s.submissions_paused ? 'bg-zinc-300 dark:bg-zinc-700' : 'bg-emerald-600'}`}>
                <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${s.submissions_paused ? 'left-0.5' : 'left-[1.375rem]'}`} />
              </button>
            </div>
          </form>
          <form action={logout}><button className="btn-ghost w-full justify-start">Log out</button></form>
        </div>
      </div>
    </aside>
  );
}

/** Phone-only strip with the same controls the sidebar footer has. */
function MobileBar({ data: { s } }: { data: ShellData }) {
  return (
    <div className="flex items-center gap-2 border-b border-zinc-200 px-4 py-2 text-xs md:hidden dark:border-zinc-800">
      <form action={requestScan}>{s.scan_requested_at ? <span className="text-zinc-500">Scanning…</span> : <button className="btn py-1 text-xs">Scan now</button>}</form>
      <form action={setPaused.bind(null, !s.submissions_paused)}>
        <button className={`btn py-1 text-xs ${s.submissions_paused ? '' : 'border-red-200 text-red-700'}`}>{s.submissions_paused ? 'Auto-submit paused · Resume' : 'Pause auto-submit'}</button>
      </form>
      <form action={logout} className="ml-auto"><button className="text-zinc-500">Log out</button></form>
    </div>
  );
}

function Dot({ on }: { on: boolean }) {
  return <span className={`inline-block h-2 w-2 rounded-full ${on ? 'bg-emerald-500' : 'bg-red-500'}`} />;
}

/** Shown instead of the app when the database is down or older than the code. */
function DbProblemPage({ problem }: { problem: DbProblem }) {
  const title = problem.kind === 'schema' ? 'The database needs an update' : problem.kind === 'down' ? "Can't reach the database" : 'Database error';
  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 py-16">
      <meta httpEquiv="refresh" content="15" />
      <h1 className="text-xl font-semibold">{title}</h1>
      {problem.kind === 'schema' ? (
        <p className="text-sm">The app was updated but the database changes for it haven't run yet. In the repo folder run
          {' '}<code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">npm run db:migrate</code>, or use the
          {' '}<b>Restart Internship Autopilot</b> shortcut (it runs it for you). Your data is safe.</p>
      ) : problem.kind === 'down' ? (
        <p className="text-sm">The website is running, but Postgres isn&apos;t answering. On Windows: open <b>Docker Desktop</b> and wait until it says
          running, then <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">docker start autopilot-db</code> (or use the
          {' '}<b>Restart Internship Autopilot</b> shortcut). Also check <code>DATABASE_URL</code> in <code>.env</code>.</p>
      ) : <p className="text-sm">A database query failed. Details are in <code>storage\logs\web.err.log</code>.</p>}
      <pre className="whitespace-pre-wrap rounded-lg bg-zinc-100 p-3 text-xs text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">{problem.detail}</pre>
      <p className="text-xs text-zinc-500">This page retries every 15 seconds.</p>
    </main>
  );
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const authed = await isAuthed();
  const shell = authed ? await checkDb(shellData) : null;
  return (
    <html lang="en">
      <body>
        {shell?.problem ? <DbProblemPage problem={shell.problem} /> : authed && shell?.data ? (
          <div className="md:flex">
            <Sidebar data={shell.data} />
            <div className="min-w-0 flex-1">
              <MobileBar data={shell.data} />
              <main className="mx-auto max-w-5xl px-4 py-6 md:px-8 md:py-8">{children}</main>
            </div>
          </div>
        ) : <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>}
      </body>
    </html>
  );
}
