import type { Target } from './types.ts';

const other = (url: string): Target => ({ platform: 'other', board: null, jobId: null, formUrl: url });

/** Which platform a job URL belongs to, and where its form lives. Works from the URL alone. */
export function detectPlatform(raw: string): Target {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`Not a URL: ${raw}`); }
  if (!/^https?:$/.test(u.protocol)) throw new Error(`Only http(s) links are supported: ${raw}`);
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);

  if (host === 'greenhouse.io' || host.endsWith('.greenhouse.io')) {
    const board = u.searchParams.get('for') ?? (parts[0] !== 'embed' ? parts[0] : null) ?? null;
    const jobId = u.searchParams.get('token') ?? parts[parts.indexOf('jobs') + 1] ?? null;
    if (!board || !jobId || !/^\d+$/.test(jobId)) return { ...other(raw), platform: 'greenhouse', board };
    return greenhouseTarget(board, jobId);
  }
  if (/^jobs\.(eu\.)?lever\.co$/.test(host)) {
    const [board, jobId] = parts;
    return { platform: 'lever', board: board ?? null, jobId: jobId ?? null, formUrl: board && jobId ? `https://${host}/${board}/${jobId}/apply` : raw };
  }
  if (host === 'jobs.ashbyhq.com') {
    const [board, jobId] = parts;
    return { platform: 'ashby', board: board ?? null, jobId: jobId ?? null, formUrl: board && jobId ? `https://${host}/${board}/${jobId}/application` : raw };
  }
  if (host.endsWith('.myworkdayjobs.com')) {
    return { platform: 'workday', board: host.split('.')[0], jobId: parts.at(-1) ?? null, formUrl: raw };
  }
  // Greenhouse forms embedded in a company's own site: ?gh_jid=123. The board name comes from the page.
  const jid = u.searchParams.get('gh_jid');
  if (jid && /^\d+$/.test(jid)) return { platform: 'greenhouse', board: null, jobId: jid, formUrl: raw };
  return other(raw);
}

export function greenhouseTarget(board: string, jobId: string): Target {
  const formUrl = `https://boards.greenhouse.io/embed/job_app?for=${encodeURIComponent(board)}&token=${jobId}`;
  return { platform: 'greenhouse', board, jobId, formUrl };
}

/** The board name in a company page's HTML that embeds Greenhouse. */
export function findGreenhouseBoard(html: string): string | null {
  const m = html.match(/greenhouse\.io\/embed\/job_(?:board|app)(?:\/js)?\?(?:[^"'\s]*?&(?:amp;)?)?for=([\w-]+)/i)
    ?? html.match(/boards-api\.greenhouse\.io\/v1\/boards\/([\w-]+)/i)
    ?? html.match(/(?:job-)?boards\.greenhouse\.io\/(?!embed\b)([\w-]+)\/jobs\/\d+/i);
  return m?.[1] ?? null;
}
