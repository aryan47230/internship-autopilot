'use client';
import { useActionState } from 'react';
import { login } from '@/lib/actions';

export default function Login() {
  const [state, action, pending] = useActionState(login, null);
  return (
    <form action={action} className="card mx-auto mt-24 max-w-sm space-y-3">
      <h1 className="text-lg font-semibold">🎯 Internship Autopilot</h1>
      <input name="password" type="password" placeholder="Password" className="input" autoFocus required />
      {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
      <button className="btn-primary w-full" disabled={pending}>Sign in</button>
    </form>
  );
}
