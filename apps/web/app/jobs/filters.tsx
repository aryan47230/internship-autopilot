'use client';
import { useRouter } from 'next/navigation';
import { createContext, useContext, useRef, useTransition } from 'react';

const Pending = createContext(false);

/**
 * The Jobs search + filter form. Changing a dropdown or checkbox re-runs the search right away
 * (no full page reload); the search box runs on Enter or "Apply filters". While the new list
 * loads, the buttons say so.
 */
export function FilterForm({ children, className }: { children: React.ReactNode; className?: string }) {
  const router = useRouter();
  const ref = useRef<HTMLFormElement>(null);
  const [pending, start] = useTransition();
  const go = () => {
    const form = ref.current;
    if (!form) return;
    const q = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (typeof v === 'string' && v !== '') q.append(k, v);
    start(() => router.push(`/jobs?${q}`, { scroll: false }));
  };
  return (
    <Pending.Provider value={pending}>
      <form ref={ref} action="/jobs" className={className} aria-busy={pending}
        onSubmit={(e) => { e.preventDefault(); go(); }}
        onChange={(e) => { const t = e.target as HTMLElement; if (t.tagName === 'SELECT' || (t as HTMLInputElement).type === 'checkbox') go(); }}>
        {children}
      </form>
    </Pending.Provider>
  );
}

export function SubmitButton({ children, className = 'btn-primary' }: { children: React.ReactNode; className?: string }) {
  const pending = useContext(Pending);
  return <button className={`${className} ${pending ? 'opacity-70' : ''}`} disabled={pending}>{pending ? 'Updating…' : children}</button>;
}

/** "Updating the list…" while a new search loads. */
export function PendingNote() {
  const pending = useContext(Pending);
  return pending ? <span className="text-xs text-zinc-500" role="status">Updating the list…</span> : null;
}
