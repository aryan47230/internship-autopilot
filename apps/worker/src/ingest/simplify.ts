/**
 * SimplifyJobs' public internship list (github.com/SimplifyJobs/Summer2027-Internships).
 * The repo publishes its data as one JSON file with structured fields the README tables don't
 * have: terms ("Summer 2027", "Fall 2027", ...), eligible degrees ("Bachelor's", "PhD", ...),
 * category and sponsorship. Public, unauthenticated GitHub content: no scraping of job sites.
 */
import type { JobInput } from '@autopilot/core';

export const SIMPLIFY_SOURCE = {
  source: 'github-simplify',
  url: 'https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json',
};

export interface SimplifyListing {
  id: string; company_name: string; title: string; url: string; locations?: string[]; terms?: string[]; degrees?: string[];
  active?: boolean; is_visible?: boolean; date_posted?: number; sponsorship?: string; category?: string;
}

/**
 * Open listings for the terms you want (all terms when `terms` is empty). Hidden and closed
 * entries are dropped; a job you already have from this list is closed when it drops out (closeMissing).
 */
export function parseSimplify(listings: SimplifyListing[], opts: { terms?: string[] } = {}): JobInput[] {
  const wanted = new Set(opts.terms ?? []);
  const out: JobInput[] = [];
  for (const l of Array.isArray(listings) ? listings : []) {
    if (l?.is_visible === false || l?.active === false || !l.company_name || !l.title) continue;
    const terms = (l.terms ?? []).filter((t) => t && t !== 'N/A');
    if (wanted.size && !terms.some((t) => wanted.has(t))) continue;
    const sp = (l.sponsorship ?? '').toLowerCase();
    out.push({
      company: l.company_name.trim(),
      role: l.title.trim(),
      location: (l.locations ?? []).join('; ') || null,
      season: terms.join(', ') || null,
      terms,
      degrees: l.degrees?.length ? l.degrees : null,
      category: l.category ?? null,
      apply_url: l.url || null,
      source: SIMPLIFY_SOURCE.source,
      date_posted: l.date_posted ? new Date(l.date_posted * 1000).toISOString().slice(0, 10) : null,
      is_closed: false,
      no_sponsorship: sp.includes('does not offer'),
      citizenship_required: sp.includes('citizenship'),
      external_id: `simplify:${l.id}`,
    });
  }
  return out;
}
