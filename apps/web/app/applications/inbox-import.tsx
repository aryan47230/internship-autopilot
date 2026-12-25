'use client';
import { useActionState } from 'react';
import { importInbox } from '@/lib/actions';

const EXAMPLE = `[
  { "kind": "applied", "company": "Acme", "role": "Firmware Intern", "date": "2026-12-15",
    "subject": "Thanks for applying to Acme", "message_id": "optional-mailbox-id" }
]`;

const OUTCOME_CLS: Record<string, string> = {
  added: 'text-emerald-700', updated: 'text-sky-700', unchanged: 'text-zinc-500',
  duplicate: 'text-zinc-500', needs_role: 'text-amber-700', invalid: 'text-red-600',
};

/** Log applications (and later replies) from your inbox: paste the events, preview, then import. */
export function InboxImport() {
  const [state, action, pending] = useActionState(importInbox, null);
  return (
    <details className="panel mb-4 p-4" open={!!state}>
      <summary className="cursor-pointer font-medium">Import from inbox</summary>
      <p className="subtle mt-2 text-sm">
        Paste application emails as JSON: kind <code>applied</code>, <code>oa</code>, <code>interview</code>, <code>rejected</code> or <code>offer</code>,
        plus company, role and the email&apos;s date. The email&apos;s date becomes the applied date, each email is counted once, and statuses only move forward.
        Preview first; nothing is saved until you press Import.
      </p>
      <form action={action} className="mt-3 space-y-3">
        <textarea key={state?.raw ?? ''} name="events" rows={8} className="input w-full font-mono text-xs" placeholder={EXAMPLE} defaultValue={state?.raw ?? ''} required />
        <div className="flex gap-2">
          <button name="mode" value="preview" className="btn" disabled={pending}>Preview</button>
          <button name="mode" value="import" className="btn-primary" disabled={pending}>Import</button>
        </div>
      </form>
      {state?.error && <p className="mt-3 text-sm text-red-600">{state.error}</p>}
      {state?.rows && (
        <div className="mt-3 overflow-x-auto">
          <p className="text-sm font-medium">{state.dryRun ? 'Preview (nothing saved yet)' : 'Imported'}: {state.rows.length} event(s)</p>
          <table className="mt-2 w-full text-sm">
            <thead><tr><th>Result</th><th>Email</th><th>Job</th><th>Status</th><th>Note</th></tr></thead>
            <tbody className="divide">{state.rows.map((r, i) => (
              <tr key={i}>
                <td className={OUTCOME_CLS[r.outcome] ?? ''}>{r.outcome}</td>
                <td>{r.kind}</td>
                <td><span className="font-medium">{r.role || '?'}</span> <span className="text-zinc-500">· {r.company}</span></td>
                <td className="whitespace-nowrap">{r.change}</td>
                <td className="text-xs text-zinc-500">{r.note}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
