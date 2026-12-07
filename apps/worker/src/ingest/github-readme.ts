/**
 * Curated GitHub list ingest (spec 3.1, Tier 1).
 * Source: vanshb03/Summer2027-Internships, branch `dev`
 *   README.md          → Summer 2027
 *   OFFSEASON_README.md → off-season (Fall/Spring/Winter)
 * Table: | Company | Role | Location | Application/Link | Date Posted |
 *   🔒 in the link column = closed, ↳ = same company as the row above,
 *   🛂 = no sponsorship, 🇺🇸 = U.S. citizenship required, </br> separates locations.
 * Apply links are go.vansh.nyc short links; we resolve them to the employer's ATS URL.
 */
import type { JobInput } from '@autopilot/core';

export const VANSH_SOURCES = [
  {
    source: 'github-vanshb03',
    url: 'https://raw.githubusercontent.com/vanshb03/Summer2027-Internships/dev/README.md',
    season: 'Summer 2027',
  },
  {
    source: 'github-vanshb03-offseason',
    url: 'https://raw.githubusercontent.com/vanshb03/Summer2027-Internships/dev/OFFSEASON_README.md',
    season: 'Off-season 2027',
  },
] as const;

export interface ParsedRow extends JobInput { raw_link: string | null }

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** "Dec 06" has no year; pick the most recent year that is not in the future. */
export function parsePostedDate(s: string, now = new Date()): string | null {
  const m = s.trim().match(/^([A-Za-z]{3})\w*\s+(\d{1,2})$/);
  if (!m) return null;
  const month = MONTHS[m[1].toLowerCase()];
  if (month === undefined) return null;
  const day = Number(m[2]);
  let year = now.getUTCFullYear();
  const candidate = Date.UTC(year, month, day);
  if (candidate > now.getTime() + 2 * 86_400_000) year -= 1;
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

function stripMd(s: string): string {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/\*\*|__/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseVanshReadme(md: string, source: string, season: string, now = new Date()): ParsedRow[] {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => /TABLE_START/.test(l));
  const end = lines.findIndex((l, i) => i > start && /TABLE_END/.test(l));
  const body = lines.slice(start >= 0 ? start : 0, end > start ? end : undefined);
  const rows: ParsedRow[] = [];
  let lastCompany = '';
  for (const line of body) {
    if (!line.startsWith('|')) continue;
    let cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 5) continue;
    if (/^company$/i.test(cells[0]) || /^-+$/.test(cells[0])) continue;
    // Extra "|" inside a cell (e.g. "Stealth Startup | Enterprise AI") → fold into company
    if (cells.length > 5) cells = [cells.slice(0, cells.length - 4).join(' | '), ...cells.slice(-4)];
    const [companyCell, roleCell, locCell, linkCell, dateCell] = cells;

    let company = stripMd(companyCell);
    if (company === '↳' || company === '') company = lastCompany;
    else lastCompany = company;

    const no_sponsorship = roleCell.includes('🛂');
    const citizenship_required = roleCell.includes('🇺🇸');
    const role = stripMd(roleCell.replace(/🛂|🇺🇸|🔒/g, ''));
    const location = locCell.split(/<\/?br\s*\/?>/i).map(stripMd).filter(Boolean).join('; ');
    const is_closed = linkCell.includes('🔒');
    const hrefs = [...linkCell.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    // Prefer a non-Simplify link if several are present
    const raw_link = hrefs.find((h) => !/simplify\.jobs/.test(h)) ?? hrefs[0] ?? null;

    rows.push({
      company, role, location, season,
      apply_url: raw_link, raw_link,
      source, is_closed, no_sponsorship, citizenship_required,
      date_posted: parsePostedDate(stripMd(dateCell), now),
      external_id: raw_link ?? `${company}|${role}|${location}`,
    });
  }
  return rows;
}

/**
 * Follow a short link to its destination without loading the page.
 * Returns null if it can't be resolved (the short link is kept as the apply URL).
 */
export async function resolveShortLink(url: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    let res: Response;
    try {
      res = await fetchImpl(current, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'internship-autopilot/0.1 (personal job tracker)' } });
    } catch { return hop ? current : null; }
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) { current = new URL(loc, current).toString(); continue; }
    return hop ? current : null;
  }
  return current;
}
