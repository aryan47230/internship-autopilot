/**
 * intern-list.com. Its job table is a page on jobright.ai, one per category, with the newest 50 rows in the page itself.
 * The data request behind the table is off limits in the site's robots.txt, so only the pages are read.
 * A row links to jobright.ai, not to the employer, so match it to a job we already have by company and role.
 */
export const INTERN_LIST_PAGES = ['swe', 'ml_ai', 'data_analysis', 'engineering_development', 'cyber_security']
  .map((category) => ({ category, url: `https://jobright.ai/minisites-jobs/intern/us/${category}` }));

export interface InternListRow { id: string; company: string; role: string; location: string | null; url: string; posted_at: string | null; qualifications: string | null }

/**
 * The site's own dates can't be trusted: some jobs it calls new were months old at the employer. A row's id starts
 * with the time the record was made, which matched the employer's date in those cases, so that is the date used.
 * It is still a guess, so a job known only from here is never called new, curated or worth an alert.
 */
function madeAt(id: string, now: Date): string | null {
  const t = /^[0-9a-f]{24}$/i.test(id) ? Number.parseInt(id.slice(0, 8), 16) * 1000 : NaN;
  return t > Date.UTC(2020, 0) && t <= +now ? new Date(t).toISOString() : null;
}

/** Its "H1B sponsored" column is about the company's past, not the job, so it is ignored. */
export function parseInternList(html: string, now = new Date()): InternListRow[] {
  const data = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!data) throw new Error('intern-list.com: no job data in the page. It may have changed its format.');
  const jobs = JSON.parse(data)?.props?.pageProps?.initialJobs;
  if (!Array.isArray(jobs) || !jobs.length) throw new Error('intern-list.com: no rows found. It may have changed its format.');
  return jobs.filter((j) => j?.id && j.title && j.company).map((j) => ({
    id: String(j.id), company: String(j.company).trim(), role: String(j.title).trim(), location: j.location || null,
    url: `https://jobright.ai/jobs/info/${encodeURIComponent(j.id)}`,
    posted_at: madeAt(String(j.id), now),
    qualifications: j.qualifications || null,
  }));
}
