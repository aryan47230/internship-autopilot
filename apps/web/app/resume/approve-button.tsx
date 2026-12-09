'use client';
import { useEffect, useState } from 'react';

const KEY = 'autopilot.overleafOnApprove';

/**
 * A submit button for "Approve & apply" / "I applied myself" that, in the same click, also creates
 * the approved resume as a NEW Overleaf project by submitting the hidden "Open in Overleaf" form
 * (`overleafFormId`) in a new tab. Overleaf only lets your signed-in browser create projects, so this
 * happens here rather than in the background. The checkbox choice is remembered on this device.
 */
export function ApproveButton({ overleafFormId, className, title, children }:
  { overleafFormId?: string | null; className?: string; title?: string; children: React.ReactNode }) {
  const [on, setOn] = useState(true);
  useEffect(() => { setOn(localStorage.getItem(KEY) !== 'off'); }, []);
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button className={className} title={title} onClick={() => {
        if (!on || !overleafFormId) return;
        (document.getElementById(overleafFormId) as HTMLFormElement | null)?.submit();
      }}>{children}</button>
      {overleafFormId && (
        <label className="flex items-center gap-1 text-xs text-zinc-500" title="Creates a new Overleaf project with this resume in a new tab. Your other Overleaf projects are not changed.">
          <input type="checkbox" checked={on} onChange={(e) => { setOn(e.target.checked); localStorage.setItem(KEY, e.target.checked ? 'on' : 'off'); }} />
          Also add it to Overleaf
        </label>)}
    </span>
  );
}

/** "Open in Overleaf" for a place that sits inside another form: submits the hidden form by id. */
export function OverleafButton({ formId, className = 'btn' }: { formId: string; className?: string }) {
  return <button type="button" className={className} title="Creates a new Overleaf project with this resume. Your existing projects are not changed."
    onClick={() => (document.getElementById(formId) as HTMLFormElement | null)?.submit()}>Open in Overleaf ↗</button>;
}
