/**
 * GitHub lists. They name companies we don't know yet (every board link becomes a board to poll), and they
 * cover Workday, iCIMS and company sites that have no public feed.
 * Lists: vanshb03, SimplifyJobs, Zapply (github.com/zapplyjobs, free to use with credit), and intern-list.com.
 */
import { canonicalUrl } from '@autopilot/core';
import { addBoards, boardOf, findDirect, findJob, fromUtc, postingOf, saveJob, saveSighting, utc, type BoardRef, type Db, type Source } from '@autopilot/db';
import { parseVanshReadme, resolveShortLink } from '../ingest/github-readme.ts';
import { INTERN_LIST_PAGES, parseInternList } from '../ingest/intern-list.ts';
import { parseSimplify, type SimplifyListing } from '../ingest/simplify.ts';
import { queueAlert } from './alerts.ts';
import { jobUrl, listUrl, onePosting, readList } from './feeds.ts';
import { isInternRole, judge, type Rules } from './filter.ts';
import { get, type Get } from './http.ts';

export interface Row {
  company: string; role: string; location: string | null; url: string; posted_at: string | null; closed: boolean;
  terms?: string[] | null; season?: string | null; degrees?: string[] | null; no_sponsorship?: boolean; citizenship_required?: boolean; meta?: string;
  /** The part of the requirements the list shows: enough to rule a job out, too little to clear it. */
  excerpt?: string | null;
}
/** `minutes`: read it only this often. `indirect`: for finding jobs only. Its links lead to its own pages, so match jobs by name, and its dates are not the employer's. */
interface List { name: string; url: string; source: Source; minutes?: number; indirect?: boolean; read: (text: string, rules: Rules, now: Date) => Row[] }

const raw = (repo: string, path: string, branch = 'dev') => `https://raw.githubusercontent.com/${repo}/${branch}/${path}`;
const day = (d?: string | null) => (d ? `${d} 00:00:00` : null);

/** Zapply's table: | **Company** | Role | Location | Posted | Visa | [Apply](link) |. Its visa column is an estimate, so it is ignored. */
export function parseZapply(md: string, now = new Date()): Row[] {
  const rows: Row[] = [];
  for (const line of md.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
    const url = cells.at(-1)?.match(/\]\((https?:\/\/[^\s)]+)\)\s*$/)?.[1];
    if (cells.length < 5 || !url) continue;
    const plain = (s: string) => s.replace(/\*\*|\\(?=\|)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim();
    rows.push({ company: plain(cells[0]), role: plain(cells[1]), location: plain(cells[2]) || null, url, posted_at: age(cells[3], now), closed: false });
  }
  return rows;
}
/** "12m", "22h", "3d", "First seen 2w": how long ago, as a time. */
function age(s: string, now: Date): string | null {
  const m = s.match(/(\d+)\s*(mo|m|h|d|w)\b/i);
  if (!m) return null;
  const minutes = { m: 1, h: 60, d: 1440, w: 10_080, mo: 43_200 }[m[2].toLowerCase()]!;
  return utc(+now - Number(m[1]) * minutes * 60_000);
}

const vansh = (season: string) => (text: string, _: Rules, now: Date): Row[] => parseVanshReadme(text, 'github_intern', season, now).filter((r) => r.raw_link)
  .map((r) => ({ company: r.company, role: r.role, location: r.location ?? null, url: r.raw_link!, posted_at: day(r.date_posted), closed: !!r.is_closed, season, no_sponsorship: r.no_sponsorship, citizenship_required: r.citizenship_required }));
const simplify = (allTerms: boolean) => (text: string, rules: Rules): Row[] => parseSimplify(JSON.parse(text) as SimplifyListing[], { terms: allTerms ? [] : rules.prefs.terms }).filter((r) => r.apply_url)
  .map((r) => ({ company: r.company, role: r.role, location: r.location ?? null, url: r.apply_url!, posted_at: day(r.date_posted), closed: false, terms: r.terms, degrees: r.degrees, no_sponsorship: r.no_sponsorship, citizenship_required: r.citizenship_required }));
const zapply = (text: string, _: Rules, now: Date) => parseZapply(text, now);
const internList = (text: string, _: Rules, now: Date): Row[] => parseInternList(text, now)
  .map((r) => ({ company: r.company, role: r.role, location: r.location, url: r.url, posted_at: r.posted_at && utc(r.posted_at), closed: false, meta: 'intern', excerpt: r.qualifications }));

export const LISTS: List[] = [
  { name: 'vanshb03 internships', url: raw('vanshb03/Summer2027-Internships', 'README.md'), source: 'github_intern', read: vansh('Summer 2027') },
  { name: 'vanshb03 off-season', url: raw('vanshb03/Summer2027-Internships', 'OFFSEASON_README.md'), source: 'github_intern', read: vansh('Off-season 2027') },
  { name: 'SimplifyJobs internships', url: raw('SimplifyJobs/Summer2027-Internships', '.github/scripts/listings.json'), source: 'github_intern', read: simplify(false) },
  { name: 'Zapply internships', url: raw('zapplyjobs/Internships-2027', 'README.md', 'main'), source: 'github_intern', read: zapply },
  { name: 'SimplifyJobs new grad', url: raw('SimplifyJobs/New-Grad-Positions', '.github/scripts/listings.json'), source: 'github_newgrad_filtered', read: simplify(true) },
  { name: 'vanshb03 new grad', url: raw('vanshb03/New-Grad-2027', '.github/scripts/listings.json'), source: 'github_newgrad_filtered', read: simplify(true) },
  ...['New-Grad-Hardware-Engineering-Jobs-2027', 'New-Grad-Software-Engineering-Jobs-2027', 'New-Grad-Jobs-2027', 'New-Grad-Data-Science-Jobs-2027'].map((r): List =>
    ({ name: `Zapply ${r}`, url: raw(`zapplyjobs/${r}`, 'README.md', 'main'), source: 'github_newgrad_filtered', read: zapply })),
  ...INTERN_LIST_PAGES.map((p): List => ({ name: `intern-list.com ${p.category}`, url: p.url, source: 'intern_list', minutes: 10, indirect: true, read: internList })),
];

/** Every Greenhouse, Lever and Ashby board linked anywhere in some text, open or long closed. */
export function boardsIn(text: string): BoardRef[] {
  const found = new Map<string, BoardRef>();
  for (const [url] of text.matchAll(/https?:\/\/[^\s"'<>)\\|]*(?:greenhouse\.io|lever\.co|ashbyhq\.com)\/[^\s"'<>)\\|]+/g)) {
    const b = boardOf(url.replace(/&amp;/g, '&'));
    if (b) found.set(`${b.platform}:${b.slug}`, b);
  }
  return [...found.values()];
}

/** Follow a list's short link once and remember where it went. */
async function direct(db: Db, url: string, budget: { left: number }): Promise<string | null> {
  if (!/^https?:\/\/go\.vansh\.nyc\//.test(url)) return url;
  const known = db.prepare('select target from links where url = ?').get(url) as { target: string } | undefined;
  if (known) return known.target;
  if (budget.left-- <= 0) return null;
  const target = await resolveShortLink(url);
  if (target && target !== url) db.prepare('insert into links (url, target) values (?, ?) on conflict do nothing').run(url, target);
  return target ?? url;
}

/**
 * A company page that wraps a Greenhouse form (?gh_jid=123) is the same posting as the one on its board.
 * Greenhouse job numbers are unique, so a job we already have settles it; otherwise the company's site does.
 */
export function unwrap(db: Db, url: string) {
  const p = postingOf(url);
  if (p.platform !== 'greenhouse' || p.board || !p.external_id) return p;
  const byJob = db.prepare(`select board from jobs where platform = 'greenhouse' and external_id = ? and board is not null`).get(p.external_id) as { board: string } | undefined;
  const host = new URL(url).hostname.replace(/^www\./, '');
  const bySite = byJob ?? (db.prepare(`select slug as board from boards where platform = 'greenhouse' and site = ?`).get(host) as { board: string } | undefined);
  return bySite ? { ...p, board: bySite.board } : p;
}

const RECENT_DAYS = 3;

/** Read one list if it changed. Returns null when it hasn't. */
export async function readOneList(db: Db, list: List, rules: Rules, budget: { left: number }, fetcher: Get = get, now = new Date()) {
  const feed = db.prepare('select etag, first_read_at, last_read_at from feeds where name = ?').get(list.name) as { etag: string | null; first_read_at: string | null; last_read_at: string | null } | undefined;
  if (list.minutes && feed?.last_read_at && +now - +fromUtc(feed.last_read_at) < (list.minutes - 1) * 60_000) return null;
  const res = await fetcher(list.url, { etag: feed?.etag, timeout: 120_000 });
  if (res.status === 304) return null;
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  const boards = addBoards(db, boardsIn(res.text), 'github');
  const rows = list.read(res.text, rules, now);
  if (!rows.length) throw new Error('No rows found. The list may have changed its format.');
  let saved = 0, alerts = 0, skipped = 0;
  for (const r of rows) {
    if (r.closed || !isInternRole(r.role, r.meta)) continue;
    const link = await direct(db, r.url, budget);
    if (!link) { skipped++; continue; }
    const url = canonicalUrl(link);
    const who = unwrap(db, url);
    if (list.indirect && findJob(db, { ...who, apply_url: url }) === null) {
      const direct = findDirect(db, r); // the employer's own link is better, so only note that the list has it too
      if (direct !== null) { saveSighting(db, direct, list.source, now); continue; }
    }
    const board = who.board && ['greenhouse', 'lever', 'ashby'].includes(who.platform) ? { platform: who.platform, slug: who.board, company: r.company } as BoardRef : null;
    if (board) addBoards(db, [board], 'job_link');
    const known = findJob(db, { ...who, apply_url: url }) !== null;
    const recent = r.posted_at !== null && +now - Date.parse(`${r.posted_at.replace(' ', 'T')}Z`) < RECENT_DAYS * 86_400_000;
    const tell = !known && !!feed?.first_read_at && recent && !list.indirect; // an indirect list's dates can't show a job is new
    // Read the employer's own description before alerting, so a visa or graduation rule can still stop it.
    const own = tell && board && who.external_id ? await employerPosting(board, who.external_id, fetcher) : null;
    if (own === 'gone') continue;
    const v = judge({ ...r, description: own?.description ?? r.excerpt, location: own?.location ?? r.location }, rules);
    const { id } = saveJob(db, { company: r.company, role: r.role, location: r.location, terms: v.terms, apply_url: url, ...who, description: own?.description, sponsorship: v.sponsorship,
      sponsorship_quote: v.quote, hidden_reason: v.hidden, posted_at: own?.posted_at ?? r.posted_at, source: list.source }, now);
    if (!known) saved++;
    if (tell && !v.hidden && queueAlert(db, id, v.track, now)) alerts++;
  }
  // Short links left for next time mean the list isn't fully read yet, so don't remember this version as done.
  db.prepare(`insert into feeds (name, etag, first_read_at, last_read_at) values (@name, @etag, @first, @now)
    on conflict (name) do update set etag = @etag, first_read_at = coalesce(first_read_at, @first), last_read_at = @now, error = null`)
    .run({ name: list.name, etag: skipped ? null : res.etag, first: skipped ? null : utc(now), now: utc(now) });
  return { list: list.name, rows: rows.length, saved, boards, alerts, linksLeft: skipped };
}

async function employerPosting(b: BoardRef, id: string, fetcher: Get) {
  const url = b.platform === 'greenhouse' ? jobUrl(b.slug, id) : listUrl(b.platform, b.slug);
  const res = await fetcher(url).catch(() => null);
  if (res?.status === 404) return 'gone' as const;
  if (res?.status !== 200) return null;
  const json = JSON.parse(res.text);
  if (b.platform === 'greenhouse') return onePosting('greenhouse', b.slug, json);
  return readList(b.platform, b.slug, json, () => true).picked.find((p) => p.external_id === id) ?? 'gone' as const;
}

export async function readLists(db: Db, rules: Rules, log: (m: string) => void, linkBudget = 150): Promise<number> {
  const budget = { left: linkBudget };
  let alerts = 0;
  for (const list of LISTS) {
    try {
      const r = await readOneList(db, list, rules, budget);
      if (r) { alerts += r.alerts; log(`${r.list}: ${r.rows} rows, ${r.saved} new jobs, ${r.boards} new boards${r.linksLeft ? `, ${r.linksLeft} links still to follow` : ''}`); }
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      log(`${list.name}: ${msg}`);
      db.prepare('insert into feeds (name, error) values (?, ?) on conflict (name) do update set error = excluded.error').run(list.name, msg.slice(0, 300));
    }
  }
  return alerts;
}
