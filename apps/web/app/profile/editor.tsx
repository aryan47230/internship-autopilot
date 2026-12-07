'use client';
import { useActionState } from 'react';
import { saveProfile } from '@/lib/actions';

export function ProfileEditor({ initial, isExample }: { initial: string; isExample: boolean }) {
  const [state, action, pending] = useActionState(saveProfile, null);
  return (
    <form action={action} className="space-y-2">
      {isExample && <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">This is an example. Replace it with your real details and save before shortlisting anything.</p>}
      <textarea name="profile" defaultValue={initial} className="input h-[32rem] font-mono text-xs" spellCheck={false} />
      <div className="flex items-center gap-3"><button className="btn-primary" disabled={pending}>Save profile</button>
        {state?.error && <span className="text-sm text-red-600">{state.error}</span>}{state?.ok && <span className="text-sm text-emerald-600">Saved ✓</span>}</div>
    </form>
  );
}
