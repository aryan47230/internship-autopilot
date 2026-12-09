import Link from 'next/link';
import { triage } from '@/lib/actions';
import { tailorResume } from '@/lib/resume-actions';
import { avatarCls, fitCls, initials, statusLabel } from '@/lib/format';

export function CompanyAvatar({ name, size = 'h-10 w-10 text-sm' }: { name: string | null; size?: string }) {
  return <div className={`grid shrink-0 place-items-center rounded-xl font-semibold ${size} ${avatarCls(name)}`} aria-hidden>{initials(name)}</div>;
}

export function FitBadge({ score, title }: { score: number | null; title?: string }) {
  if (score == null) return null;
  return (
    <div className={`grid h-11 w-11 shrink-0 place-items-center rounded-full text-sm font-semibold ring-1 ${fitCls(score)}`} title={title ?? 'Fit score (0 to 100)'}>
      <span className="leading-none">{score}<span className="block text-center text-[9px] font-medium uppercase tracking-wide opacity-70">fit</span></span>
    </div>
  );
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end">
      <div className="min-w-0 flex-1">
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="subtle mt-1">{subtitle}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export function Tabs({ tabs }: { tabs: { href: string; label: string; on: boolean; count?: number | string }[] }) {
  return (
    <div className="mb-4 flex gap-5 overflow-x-auto border-b border-zinc-200 dark:border-zinc-800">
      {tabs.map((t) => (
        <Link key={t.href} href={t.href} className={`tab ${t.on ? 'tab-on' : ''}`}>
          {t.label}{t.count != null && <span className="count">{t.count}</span>}
        </Link>))}
    </div>
  );
}

/** Jobs and Top picks share one place in the nav: these tabs switch between them. */
export function JobTabs({ current }: { current: 'picks' | 'untriaged' | 'shortlisted' | 'skipped' | 'all' }) {
  return <Tabs tabs={[
    { href: '/picks', label: 'Top picks', on: current === 'picks' },
    { href: '/jobs', label: 'New', on: current === 'untriaged' },
    { href: '/jobs?view=shortlisted', label: 'Shortlisted', on: current === 'shortlisted' },
    { href: '/jobs?view=skipped', label: 'Skipped', on: current === 'skipped' },
    { href: '/jobs?view=all', label: 'All', on: current === 'all' },
  ]} />;
}

/** Skip / ★ / Shortlist for a job not triaged yet, or a link to its application once it has one. */
export function JobActions({ jobId, appId, appStatus, applyUrl }: { jobId: string; appId: string | null; appStatus: string | null; applyUrl: string | null }) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {applyUrl && <a className="btn-ghost" href={applyUrl} target="_blank" rel="noreferrer noopener" title="Open the posting">View ↗</a>}
      <form action={tailorResume.bind(null, jobId)}><button className="btn-ghost" title="Copy your Overleaf resume and tailor it to this job (one page, PDF)">Tailor resume</button></form>
      {appId && appStatus && !['new', 'skipped'].includes(appStatus) ? (
        <Link className="btn" href={`/review/${appId}`}>{statusLabel(appStatus)} →</Link>
      ) : (<>
        {appStatus !== 'skipped' && <form action={triage.bind(null, jobId, 'skip')}><button className="btn-ghost" title="Hide this job">Skip</button></form>}
        <form action={triage.bind(null, jobId, 'priority')}><button className="btn-ghost" title="Mark as high priority">★</button></form>
        <form action={triage.bind(null, jobId, 'shortlist')}><button className="btn-primary" title="Builds a tailored resume and answers, then does a dry run. Nothing is sent without your approval.">Shortlist</button></form>
      </>)}
    </div>
  );
}
