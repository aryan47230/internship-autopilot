'use client';

/**
 * A page that failed to load. The sidebar stays, so you can go elsewhere. In production Next hides the
 * message; the same error id is in the website's log (storage\logs\web.err.log on Windows).
 */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="panel mx-auto max-w-xl space-y-3 p-6">
      <h1 className="text-lg font-semibold">This page couldn&apos;t load</h1>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        The rest of the app still works. If it keeps happening after an update, run <code>npm run db:migrate</code> (or use the
        {' '}<b>Restart Internship Autopilot</b> shortcut), then reload.
        {error.digest && <> The details are in <code>storage\logs\web.err.log</code> next to error id <code>{error.digest}</code>.</>}
      </p>
      {process.env.NODE_ENV !== 'production' && <pre className="whitespace-pre-wrap text-xs text-red-600">{error.message}</pre>}
      <button className="btn" onClick={reset}>Try again</button>
    </div>
  );
}
