'use client';
import { useActionState } from 'react';
import { login } from '@/lib/actions';

export default function Login() {
  const [state, action, pending] = useActionState(login, null);
  return (
    <form action={action} className="panel mx-auto mt-24 max-w-sm space-y-4 p-6">
      <div className="flex items-center gap-2">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-emerald-600 text-sm font-bold text-white">IA</span>
        <h1 className="text-lg font-semibold">Internship Autopilot</h1>
      </div>
      <input name="password" type="password" placeholder="Password" className="input" autoFocus required />
      {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
      <button className="btn-primary w-full" disabled={pending}>Sign in</button>
    </form>
  );
}
