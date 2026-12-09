import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import './globals.css';
import { isAuthed } from '@/lib/auth';
import { db } from '@/lib/db';
import { logout, requestScan, setPaused } from '@/lib/actions';

export const metadata: Metadata = { title: 'Internship Autopilot', manifest: '/manifest.webmanifest' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#059669' };
export const dynamic = 'force-dynamic';

async function Header() {
  const { rows: [s] } = await db().query(`select submissions_paused, scan_requested_at from settings`);
  const { rows: [hb] } = await db().query(`select at from worker_heartbeat`);
  const { rows: [ing] } = await db().query(`select max(finished_at) as at from ingest_runs where error is null`);
  const online = hb && Date.now() - new Date(hb.at).getTime() < 3 * 60_000;
  const mins = ing?.at ? Math.round((Date.now() - new Date(ing.at).getTime()) / 60_000) : null;
  return (
    <header className="sticky top-0 z-10 border-b border-zinc-200 bg-white/90 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2">
        <Link href="/" className="font-bold">🎯 Internship Autopilot</Link>
        <nav className="flex gap-3 text-sm">
          <Link href="/picks">Picks</Link><Link href="/jobs">Jobs</Link><Link href="/applications">Applications</Link><Link href="/resumes">Resumes</Link><Link href="/contacts">Contacts</Link>
          <Link href="/profile">Profile</Link><Link href="/settings">Settings</Link>
        </nav>
        <div className="ml-auto flex items-center gap-3 text-xs">
          <span>Worker: {online ? <span className="text-emerald-600">● online</span> : <span className="text-red-600">● offline</span>}</span>
          <span className="hidden sm:inline">Last scan {mins == null ? 'never' : `${mins}m ago`}</span>
          <form action={requestScan}>
            {s.scan_requested_at
              ? <span className="text-zinc-500">Scanning… refresh in a minute</span>
              : <button className="btn">↻ Scan now</button>}
          </form>
          <form action={setPaused.bind(null, !s.submissions_paused)}>
            {s.submissions_paused
              ? <button className="btn border-amber-400 text-amber-700">⏸ Submissions paused · Resume</button>
              : <button className="btn-danger">⏸ Pause submissions</button>}
          </form>
          <form action={logout}><button className="text-zinc-500 underline">Log out</button></form>
        </div>
      </div>
    </header>
  );
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const authed = await isAuthed();
  return (
    <html lang="en">
      <body>
        {authed && <Header />}
        <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
      </body>
    </html>
  );
}
