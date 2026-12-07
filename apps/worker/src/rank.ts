/**
 * After every scan: hide jobs outside ECE/CS (classifyRole) and score the rest against
 * your portfolio's resume data (data/resume.json + data/keywords.json, the same files the
 * LaTeX resume compiler uses). profile_fit (0-100) feeds the "Best match" sort.
 */
import { classifyRole, db, FIELD_TO_ROLE, type Profile } from '@autopilot/core';
import { loadCompiler } from './packet/latex-resume.ts';

type Compiler = NonNullable<Awaited<ReturnType<typeof loadCompiler>>>;

export function makeScorer(c: Compiler | null) {
  const order: string[] = c?.data?.role_order ?? [];
  const resumeText = c ? JSON.stringify({ ...c.data, roles: undefined, role_order: undefined }) : '';
  const has = new Map<string, boolean>();
  const hasTerm = (t: any) => {
    if (!has.has(t.term)) has.set(t.term, t.res.some((re: RegExp) => re.test(resumeText)));
    return has.get(t.term)!;
  };
  return (job: { role: string; jd_text?: string | null }) => {
    const cls = classifyRole(job.role);
    if (!cls.keep) return { hidden: cls.reason!, fit: null as number | null };
    const role = FIELD_TO_ROLE[cls.field!];
    const i = order.indexOf(role);
    const fieldW = cls.field === 'engineering' ? 0.55 : i < 0 ? 0.75 : 1 - 0.08 * i;
    let hit = 0, miss = 0;
    if (c) {
      const { terms } = c.engine.jdTerms(`${job.role}\n${job.jd_text ?? ''}`, c.taxonomy);
      for (const t of terms) { if (hasTerm(t)) hit += t.weight; else if (t.weight >= 2) miss += t.weight; }
    }
    const fit = Math.round(30 + 40 * fieldW + Math.min(25, 4 * hit) - Math.min(15, 3 * miss));
    return { hidden: null, fit: Math.max(0, Math.min(100, fit)) };
  };
}

export async function rescoreJobs() {
  const { rows: [prof] } = await db().query(`select data from profile order by updated_at desc limit 1`);
  const compiler = await loadCompiler((prof?.data as Profile | undefined)?.links?.portfolio).catch(() => null);
  const score = makeScorer(compiler);
  const { rows } = await db().query(`select id, role, jd_text from jobs where not is_closed`);
  const ids: string[] = [], hidden: (string | null)[] = [], fits: (number | null)[] = [];
  for (const r of rows) { const s = score(r); ids.push(r.id); hidden.push(s.hidden); fits.push(s.fit); }
  for (let k = 0; k < ids.length; k += 1000) {
    await db().query(
      `update jobs j set hidden_reason = u.h, profile_fit = u.f
         from unnest($1::uuid[], $2::text[], $3::int[]) as u(id, h, f)
        where j.id = u.id and (j.hidden_reason is distinct from u.h or j.profile_fit is distinct from u.f)`,
      [ids.slice(k, k + 1000), hidden.slice(k, k + 1000), fits.slice(k, k + 1000)]);
  }
  return { scored: rows.length, hidden: hidden.filter(Boolean).length, usedPortfolio: !!compiler };
}
