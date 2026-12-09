/**
 * Find recruiters and hiring managers at a company. Sources, all optional and all within their
 * terms of use (the app never logs in to or scrapes LinkedIn):
 *  - the job description itself (named recruiters, recruiting emails): always on, free
 *  - Hunter.io domain search (HUNTER_API_KEY): names, titles, work emails with a confidence score
 *  - Brave Search API (BRAVE_SEARCH_API_KEY): public search results for LinkedIn profiles
 *    ("Jane Doe - University Recruiter - Acme | LinkedIn"); only the search engine is queried
 * Everything found is saved as a draft contact for you to check. Nothing is ever sent.
 */
import { classifyRole } from '@autopilot/core/field';

export type ContactType = 'recruiter' | 'hiring_manager' | 'engineer' | 'other';

export interface FoundContact {
  name: string; title: string; company: string; type: ContactType;
  email?: string; email_confidence?: number; linkedin_url?: string;
  source: 'job_description' | 'hunter' | 'search' | 'manual'; source_url?: string; relevance: number;
}

export function contactType(title: string): ContactType {
  const t = title.toLowerCase();
  if (/recruit|talent|university (relations|programs)|campus|early[- ]career|emerging talent|internship (program|coordinator)|people (partner|operations)|\bhr\b|human resources|sourc(er|ing)/.test(t)) return 'recruiter';
  if (/manager|director|\bhead of|\blead\b|team lead|principal|vp\b|vice president|supervisor|chief|cto\b/.test(t)) return 'hiring_manager';
  if (/engineer|developer|scientist|designer|architect|technician|researcher/.test(t)) return 'engineer';
  return 'other';
}

/**
 * How useful this person is for this application, 0-100.
 * University/early-career recruiters and managers in the role's field rank highest.
 */
export function relevance(c: { title: string; type: ContactType }, role = ''): number {
  const t = c.title.toLowerCase();
  const jobField = classifyRole(role).field;
  const theirField = classifyRole(c.title).field;
  let s = { recruiter: 55, hiring_manager: 50, engineer: 30, other: 10 }[c.type];
  if (c.type === 'recruiter' && /university|campus|early[- ]career|intern|emerging|new grad|student/.test(t)) s += 35;
  else if (c.type === 'recruiter' && /technical|engineering|hardware|software/.test(t)) s += 20;
  if (jobField && theirField && jobField === theirField && jobField !== 'engineering') s += c.type === 'hiring_manager' ? 40 : 25;
  if (c.type === 'hiring_manager' && /director|vp|vice president|chief|head of/.test(t)) s -= 15; // usually too senior to reply
  return Math.max(0, Math.min(100, s));
}

const NAME = /^[A-Z][A-Za-z'’.-]+(?:\s+[A-Z][A-Za-z'’.-]+){1,3}$/;

/** Recruiter names and emails written into the posting ("Recruiter: Jane Doe", "questions to jobs@acme.com"). */
export function fromJobDescription(jd: string, company: string, role = ''): FoundContact[] {
  const out: FoundContact[] = [];
  for (const m of jd.matchAll(/\b([Rr]ecruiter|[Rr]ecruiting [Cc]ontact|[Hh]iring [Mm]anager|[Tt]alent [Pp]artner|[Cc]ontact)[ \t]*[:\-–][ \t]*([A-Z][\w'’.-]+(?:[ \t]+[A-Z][\w'’.-]+){1,2})/g)) {
    const title = /hiring manager/i.test(m[1]) ? 'Hiring Manager' : 'Recruiter';
    const type = contactType(title);
    out.push({ name: m[2].trim(), title, company, type, source: 'job_description', relevance: relevance({ title, type }, role) + 10 });
  }
  const seen = new Set<string>();
  for (const m of jd.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
    const email = m[0].toLowerCase().replace(/\.$/, '');
    if (seen.has(email) || /noreply|no-reply|privacy|accommodat|accessib|eeo|benefits|legal|security/.test(email)) continue;
    seen.add(email);
    const local = email.split('@')[0];
    const team = /recruit|talent|career|jobs|intern|university|campus|hr/.test(local);
    out.push({
      name: team ? `${company} Recruiting` : local.replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      title: team ? 'Recruiting team inbox' : 'Contact listed in the posting', company, type: team ? 'recruiter' : 'other',
      email, source: 'job_description', relevance: team ? 60 : 40,
    });
  }
  return out;
}

// ---------- Hunter.io ----------

interface HunterEmail { value: string; first_name: string | null; last_name: string | null; position: string | null; department: string | null; linkedin: string | null; confidence: number }

export function parseHunter(json: any, company: string, role = ''): FoundContact[] {
  const emails: HunterEmail[] = json?.data?.emails ?? [];
  return emails.filter((e) => e.first_name && e.last_name && e.position).map((e) => {
    const title = e.position!;
    const type = contactType(title);
    return {
      name: `${e.first_name} ${e.last_name}`, title, company, type,
      email: e.value, email_confidence: e.confidence,
      linkedin_url: e.linkedin ? (/^https?:/.test(e.linkedin) ? e.linkedin : `https://www.linkedin.com/in/${e.linkedin}`) : undefined,
      source: 'hunter' as const, source_url: `https://hunter.io/search/${json?.data?.domain ?? ''}`, relevance: relevance({ title, type }, role),
    };
  });
}

export async function hunterSearch(company: string, domain: string | null, role: string, key: string, fetchFn = fetch): Promise<FoundContact[]> {
  const q = new URLSearchParams({ api_key: key, limit: '10', type: 'personal', ...(domain ? { domain } : { company }) });
  const r = await fetchFn(`https://api.hunter.io/v2/domain-search?${q}`, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`Hunter: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return parseHunter(await r.json(), company, role);
}

// ---------- Brave Search (public search results only) ----------

/** Manager titles worth searching for, by the job's field. */
export function managerTitles(role: string): string[] {
  const f = classifyRole(role).field;
  return {
    hardware: ['hardware engineering manager', 'FPGA engineering manager', 'design verification manager'],
    rf: ['RF engineering manager', 'hardware engineering manager'],
    embedded: ['embedded software manager', 'firmware engineering manager'],
    ai: ['machine learning manager', 'ML engineering manager'],
    robotics: ['robotics engineering manager', 'autonomy engineering manager'],
    security: ['security engineering manager'],
    swe: ['software engineering manager'],
    engineering: ['engineering manager'],
  }[f ?? 'engineering'];
}

export function searchQueries(company: string, role: string): string[] {
  return [
    `site:linkedin.com/in "${company}" ("university recruiter" OR "campus recruiter" OR "early career recruiter" OR "technical recruiter")`,
    `site:linkedin.com/in "${company}" (${managerTitles(role).map((t) => `"${t}"`).join(' OR ')})`,
  ];
}

/** "Jane Doe - University Recruiter - Acme | LinkedIn" → contact, if it's really at that company. */
export function parseSearchResult(r: { title: string; url: string; description?: string }, company: string, role = ''): FoundContact | null {
  if (!/^https:\/\/([a-z]+\.)?linkedin\.com\/in\/[^/?#]+\/?$/i.test(r.url)) return null;
  const parts = r.title.replace(/\s*\|\s*LinkedIn.*$/i, '').split(/\s+[-–—|]\s+/).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const name = parts[0].replace(/,.*$/, '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
  if (!NAME.test(name)) return null;
  const co = company.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const rest = parts.slice(1).join(' - ');
  const where = `${rest} ${r.description ?? ''}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  if (!where.includes(co)) return null;
  // "Title at Company" or "Title - Company"
  let title = parts[1].replace(new RegExp(`\\s+(at|@)\\s+${company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*$`, 'i'), '').trim();
  if (title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === co) title = (r.description ?? '').match(/^([^.·|]{3,80})/)?.[1]?.trim() ?? '';
  if (!title) return null;
  const type = contactType(title);
  return { name, title, company, type, linkedin_url: r.url.replace(/\/$/, ''), source: 'search', source_url: r.url, relevance: relevance({ title, type }, role) };
}

export async function braveSearch(company: string, role: string, key: string, fetchFn = fetch): Promise<FoundContact[]> {
  const out: FoundContact[] = [];
  for (const q of searchQueries(company, role)) {
    const r = await fetchFn(`https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q, count: '20' })}`, {
      headers: { accept: 'application/json', 'x-subscription-token': key }, signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) throw new Error(`Brave Search: HTTP ${r.status}`);
    const j: any = await r.json();
    for (const x of j?.web?.results ?? []) { const c = parseSearchResult(x, company, role); if (c) out.push(c); }
  }
  return out;
}

/** Same person from two sources → one contact with the best fields of each. Highest relevance first. */
export function mergeContacts(list: FoundContact[]): FoundContact[] {
  const by = new Map<string, FoundContact>();
  for (const c of list) {
    const k = c.name.toLowerCase().replace(/[^a-z]+/g, ' ').trim();
    const have = by.get(k);
    if (!have) { by.set(k, { ...c }); continue; }
    have.email ??= c.email; have.email_confidence ??= c.email_confidence; have.linkedin_url ??= c.linkedin_url;
    if (c.relevance > have.relevance) { have.relevance = c.relevance; have.title = c.title; have.type = c.type; }
  }
  return [...by.values()].sort((a, b) => b.relevance - a.relevance);
}

/** Manual search links (always available, open in your own browser). */
export function searchLinks(company: string, role: string, school?: string): Record<string, string> {
  const li = (q: string) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`;
  return {
    'University recruiters': li(`${company} university recruiter`),
    'Hiring managers': li(`${company} ${managerTitles(role)[0]}`),
    ...(school ? { Alumni: li(`${company} ${school}`) } : {}),
    'Google (public profiles)': `https://www.google.com/search?q=${encodeURIComponent(searchQueries(company, role)[0])}`,
  };
}
