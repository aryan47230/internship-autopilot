/** Pure mapping from the old Postgres rows to the new tables, so it can be tested without a database. */
import { canonicalUrl, sponsorshipSignals, type Profile } from '@autopilot/core';
import type { Sponsorship } from './jobs.ts';
import { normSlug, postingOf, type Posting } from './boards.ts';

/** Old statuses to new ones. Half-finished work goes back to "queued", because it needs a new form check and approval. */
const STATUS: Record<string, string> = {
  new: 'queued', shortlisted: 'queued', packet_drafted: 'queued', ready_for_review: 'queued', dry_run_ok: 'queued', approved: 'queued',
  needs_input: 'needs_you', submitting: 'needs_you', submitted: 'submitted', submit_failed: 'failed', heard_back: 'submitted',
  oa: 'assessment', interviewing: 'interview', offer: 'offer', rejected: 'rejected', ghosted: 'submitted', withdrawn: 'withdrawn', skipped: 'withdrawn',
};
export function mapStatus(old: string): string {
  const s = STATUS[old];
  if (!s) throw new Error(`Unknown application status in the old database: ${old}`);
  return s;
}
/** Kept in notes when the new status says less than the old one. */
export const statusNote = (old: string): string | null => ({
  skipped: 'You skipped this one in the old app. It was never submitted.',
  ghosted: 'Marked as ghosted in the old app.', heard_back: 'The company had replied, per the old app.',
  submitting: 'The old app was in the middle of submitting this. Check whether it went through.',
} as Record<string, string>)[old] ?? null;

/** How far along an application is, for the rare case where two old rows are the same posting. */
export const PROGRESS = ['withdrawn', 'queued', 'needs_you', 'failed', 'submitted', 'assessment', 'interview', 'rejected', 'offer'];

const SOURCES: Record<string, string> = {
  'greenhouse-api': 'ats_direct', 'lever-api': 'ats_direct', 'ashby-api': 'ats_direct', 'github-vanshb03': 'github_intern',
  'github-vanshb03-offseason': 'github_intern', 'github-simplify': 'github_intern',
};
export const mapSource = (old: string) => SOURCES[old] ?? old;

/** The posting's identity: platform, board and id, from the employer feed's id or the link itself. */
export function identity(url: string | null, externalIds: Record<string, string> = {}): Posting {
  for (const [source, id] of Object.entries(externalIds)) {
    if (SOURCES[source] !== 'ats_direct') continue;
    const m = String(id).match(/^(greenhouse|lever|ashby):(.+):([^:]+)$/);
    if (m) return { platform: m[1], board: normSlug(m[1], m[2]), external_id: m[3] };
  }
  return url ? postingOf(url) : { platform: 'other', board: null, external_id: null };
}

export function sponsorshipOf(j: { no_sponsorship?: boolean | null; citizenship_required?: boolean | null; jd_text?: string | null }): { sponsorship: Sponsorship; quote: string | null } {
  const sig = sponsorshipSignals(j.jd_text);
  if (sig.citizenship || j.citizenship_required) {
    return { sponsorship: /clearance/i.test(sig.quote ?? '') ? 'clearance' : 'citizens_only', quote: sig.quote ?? null };
  }
  if (sig.noSponsorship || j.no_sponsorship) return { sponsorship: 'refuses', quote: sig.quote ?? null };
  return { sponsorship: sig.offers ? 'offers' : 'unknown', quote: null };
}

/** Old rows with no link at all (closed list entries) keep a value that no browser or form filler can open. */
export const linkFor = (j: { id: string; apply_url: string | null }) => (j.apply_url ? canonicalUrl(j.apply_url) : `no-link:${j.id}`);
export const sameRole = (a: string, b: string) => normRole(a) === normRole(b);
const normRole = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export interface Entry { kind: 'experience' | 'project' | 'skill_group'; title: string; org: string | null; location: string | null; start: string | null; end: string | null; bullets: { text: string; keywords: string[] }[] }

export function resumeEntries(p: Profile): Entry[] {
  const skills = p.skills?.groups?.length ? p.skills.groups
    : ([['Languages', p.skills?.languages], ['Frameworks', p.skills?.frameworks], ['Tools', p.skills?.tools]] as const)
      .filter(([, items]) => items?.length).map(([label, items]) => ({ label, items: [...items!] }));
  return [
    ...(p.experience ?? []).map((e): Entry => ({ kind: 'experience', title: e.title, org: e.org, location: e.location ?? null, start: e.start ?? null, end: e.end ?? null, bullets: e.bullets.map((text) => ({ text, keywords: [] })) })),
    ...(p.projects ?? []).map((e): Entry => ({ kind: 'project', title: e.name, org: e.link ?? null, location: null, start: null, end: null, bullets: e.bullets.map((text) => ({ text, keywords: e.tech ?? [] })) })),
    ...skills.map((g): Entry => ({ kind: 'skill_group', title: g.label, org: null, location: null, start: null, end: null, bullets: [{ text: g.items.join(', '), keywords: g.items }] })),
  ];
}

export function profileRow(p: Profile) {
  const eeo = p.eeo_defaults ?? {};
  return {
    contact: { name: p.name, email: p.email, phone: p.phone ?? null, location: p.location ?? null, links: p.links ?? {} },
    education: p.education ?? [],
    work_auth: { US: p.work_authorization },
    demographics: { ...Object.fromEntries(['gender', 'race_ethnicity', 'hispanic_latino', 'veteran', 'disability', 'transgender', 'sexual_orientation'].map((k) => [k, 'Decline to self-identify'])), ...eeo },
    availability: { start: p.start_availability ?? null, willing_to_relocate: p.willing_to_relocate ?? null },
  };
}
