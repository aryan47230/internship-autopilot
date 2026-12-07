import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

const COOKIE = 'ap_session';
const secret = () => {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error('SESSION_SECRET must be set (32+ random characters)');
  return s;
};
const sign = (v: string) => createHmac('sha256', secret()).update(v).digest('base64url');

export function checkPassword(pw: string): boolean {
  const want = process.env.APP_PASSWORD;
  if (!want) throw new Error('APP_PASSWORD is not set');
  const a = Buffer.from(sign(`pw:${pw}`)), b = Buffer.from(sign(`pw:${want}`));
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function startSession() {
  const exp = Date.now() + 30 * 86_400_000;
  (await cookies()).set(COOKIE, `${exp}.${sign(String(exp))}`, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 30 * 86_400 });
}

export async function isAuthed(): Promise<boolean> {
  const v = (await cookies()).get(COOKIE)?.value;
  if (!v) return false;
  const [exp, sig] = v.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const a = Buffer.from(sig), b = Buffer.from(sign(exp));
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Call at the top of every page / action / route. */
export async function requireAuth() {
  if (!(await isAuthed())) redirect('/login');
}

export async function endSession() { (await cookies()).delete(COOKIE); }
