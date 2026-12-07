import type { Ats } from './types.ts';

const RULES: [RegExp, Ats][] = [
  [/(^|\.)greenhouse\.io$/i, 'greenhouse'],
  [/(^|\.)lever\.co$/i, 'lever'],
  [/(^|\.)ashbyhq\.com$/i, 'ashby'],
  [/(^|\.)myworkdayjobs\.com$|(^|\.)myworkday\.com$|(^|\.)workday\.com$/i, 'workday'],
  [/(^|\.)smartrecruiters\.com$/i, 'smartrecruiters'],
  [/(^|\.)linkedin\.com$/i, 'linkedin'],
  [/(^|\.)joinhandshake\.com$/i, 'handshake'],
];

export function detectAts(url: string | null | undefined): Ats {
  if (!url) return 'other';
  let u: URL;
  try { u = new URL(url); } catch { return 'other'; }
  for (const [re, ats] of RULES) if (re.test(u.hostname)) return ats;
  // Greenhouse embeds on company domains: ?gh_jid=123
  if (u.searchParams.has('gh_jid')) return 'greenhouse';
  return 'other';
}

/**
 * The ATS board a URL belongs to, used for auto-discovery
 * ("every company that shows up gets its board added to the watch list").
 */
export function boardFromUrl(url: string | null | undefined): { ats: 'greenhouse' | 'lever' | 'ashby'; board: string } | null {
  if (!url) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const parts = u.pathname.split('/').filter(Boolean);
  const host = u.hostname.toLowerCase();
  if (host.endsWith('greenhouse.io')) {
    // boards.greenhouse.io/{board}/jobs/{id}, job-boards.greenhouse.io/{board}/jobs/{id},
    // boards.greenhouse.io/embed/job_app?for={board}&token=...
    const forParam = u.searchParams.get('for');
    if (forParam) return { ats: 'greenhouse', board: forParam.toLowerCase() };
    if (parts[0] && parts[0] !== 'embed') return { ats: 'greenhouse', board: parts[0].toLowerCase() };
    return null;
  }
  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
    return parts[0] ? { ats: 'lever', board: parts[0].toLowerCase() } : null;
  }
  if (host === 'jobs.ashbyhq.com') {
    return parts[0] ? { ats: 'ashby', board: decodeURIComponent(parts[0]) } : null;
  }
  return null;
}

/** The ATSs whose apply forms Phase 1 can fill. */
export const SUPPORTED_APPLY_ATS: Ats[] = ['greenhouse', 'lever', 'ashby'];

/** Known ATS / employer-owned hosts count as "direct". Aggregators don't. */
const AGGREGATOR_HOSTS = /(go\.vansh\.nyc|simplify\.jobs|indeed|glassdoor|ziprecruiter|simplyhired|builtin|monster|careerbuilder|linkedin|handshake|wellfound|talent\.com|jooble|adzuna)\./i;
export function isDirectLink(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return !AGGREGATOR_HOSTS.test(host + '.');
  } catch { return false; }
}

/** Strip tracking params so the same posting from two sources compares equal. */
export function canonicalUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|ref$|source$|src$|s$|gh_src$|lever-source|lever-origin)/i.test(k)) u.searchParams.delete(k);
    }
    u.hash = '';
    return u.toString().replace(/\/$/, '');
  } catch { return url; }
}
