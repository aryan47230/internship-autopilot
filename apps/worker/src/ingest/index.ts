import { boardFromUrl, closeMissing, db, detectAts, prefsFrom, tx, upsertJob, type JobInput } from '@autopilot/core';
import { fetchBoard, htmlToText, isTargetRole, parseAshby, parseGreenhouse, parseLever, type BoardAts } from './ats-boards.ts';
import { parseVanshReadme, resolveShortLink, VANSH_SOURCES } from './github-readme.ts';
import { parseSimplify, SIMPLIFY_SOURCE, type SimplifyListing } from './simplify.ts';

export interface IngestStats { source: string; rows_seen: number; jobs_new: number; jobs_closed: number; error?: string }

async function logRun<T extends IngestStats>(source: string, fn: () => Promise<T>): Promise<IngestStats> {
  const { rows: [run] } = await db().query(`insert into ingest_runs (source) values ($1) returning id`, [source]);
  try {
    const s = await fn();
    await db().query(`update ingest_runs set finished_at=now(), rows_seen=$2, jobs_new=$3, jobs_closed=$4 where id=$1`,
      [run.id, s.rows_seen, s.jobs_new, s.jobs_closed]);
    await db().query(`update sources set last_ingested=now(), jobs_found=coalesce(jobs_found,0)+$2 where id=$1`, [source, s.jobs_new]);
    return s;
  } catch (e: any) {
    await db().query(`update ingest_runs set finished_at=now(), error=$2 where id=$1`, [run.id, String(e?.message ?? e)]);
    return { source, rows_seen: 0, jobs_new: 0, jobs_closed: 0, error: String(e?.message ?? e) };
  }
}

async function upsertAll(rows: JobInput[]): Promise<{ jobs_new: number; jobs_closed: number }> {
  let jobs_new = 0, jobs_closed = 0;
  for (const r of rows) {
    const res = await tx('system', (c) => upsertJob(c, r));
    if (res.isNew) jobs_new++;
    if (res.closedNow) jobs_closed++;
  }
  return { jobs_new, jobs_closed };
}

/** Curated GitHub lists. Resolves short links once per job (cached via external_ids). */
export async function ingestGithub(opts: { fetchImpl?: typeof fetch; resolve?: boolean } = {}): Promise<IngestStats[]> {
  const f = opts.fetchImpl ?? fetch;
  const out: IngestStats[] = [];
  for (const src of VANSH_SOURCES) {
    out.push(await logRun(src.source, async () => {
      const started = new Date();
      const res = await f(src.url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${src.url}`);
      const rows = parseVanshReadme(await res.text(), src.source, src.season);
      if (rows.length === 0) throw new Error('Parser returned 0 rows: README format may have changed');

      // Reuse already-resolved links; resolve the rest (open roles only).
      const { rows: known } = await db().query(
        `select external_ids->>$1 as ext, apply_url from jobs where external_ids ? $1`, [src.source]);
      const cache = new Map(known.filter((k) => k.apply_url && k.apply_url !== k.ext).map((k) => [k.ext, k.apply_url]));
      for (const r of rows) {
        if (!r.raw_link) continue;
        const hit = cache.get(r.raw_link);
        if (hit) { r.apply_url = hit; continue; }
        if (r.is_closed || opts.resolve === false) continue;
        const resolved = await resolveShortLink(r.raw_link, f);
        if (resolved) r.apply_url = resolved;
      }
      const s = await upsertAll(rows);
      // Rows that vanished from the list are closed. Guard: only if the parse looks healthy.
      const closedMissing = rows.length > 50 ? await closeMissing(db(), src.source, started) : 0;
      return { source: src.source, rows_seen: rows.length, jobs_new: s.jobs_new, jobs_closed: s.jobs_closed + closedMissing };
    }));
  }
  return out;
}

/**
 * SimplifyJobs' JSON list, only the terms in your search settings. The file is ~13 MB, so it is
 * downloaded only when GitHub says it changed (ETag).
 */
export async function ingestSimplify(opts: { fetchImpl?: typeof fetch; terms?: string[] } = {}): Promise<IngestStats> {
  const f = opts.fetchImpl ?? fetch;
  const src = SIMPLIFY_SOURCE;
  const { rows: [s] } = await db().query(`select search_prefs from settings`);
  const terms = opts.terms ?? prefsFrom(s?.search_prefs).terms;
  const { rows: [meta] } = await db().query(`select etag from sources where id = $1`, [src.source]);
  // A new term list must re-read the file even if it didn't change.
  const tag = (etag: string | null) => (etag ? `${etag}|${terms.join(',')}` : null);
  return logRun(src.source, async () => {
    const started = new Date();
    const [prevEtag, prevTerms] = String(meta?.etag ?? '').split('|');
    const headers: Record<string, string> = prevEtag && prevTerms === terms.join(',') ? { 'if-none-match': prevEtag } : {};
    const res = await f(src.url, { headers, signal: AbortSignal.timeout(120_000) });
    if (res.status === 304) return { source: src.source, rows_seen: 0, jobs_new: 0, jobs_closed: 0 }; // unchanged
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${src.url}`);
    const rows = parseSimplify(await res.json() as SimplifyListing[], { terms });
    if (rows.length === 0) throw new Error('SimplifyJobs list returned 0 rows for your terms: format may have changed');
    const st = await upsertAll(rows);
    const closedMissing = rows.length > 50 ? await closeMissing(db(), src.source, started) : 0;
    await db().query(`update sources set etag = $2 where id = $1`, [src.source, tag(res.headers.get('etag'))]);
    return { source: src.source, rows_seen: rows.length, jobs_new: st.jobs_new, jobs_closed: st.jobs_closed + closedMissing };
  });
}

/** Every enabled watch_boards row (manual + auto-discovered). */
export async function ingestBoards(opts: { fetchImpl?: typeof fetch; titleRegex?: RegExp; season?: string; limit?: number } = {}): Promise<IngestStats[]> {
  const { rows: settings } = await db().query(`select target_title_regex, target_season from settings`);
  const titleRegex = opts.titleRegex ?? new RegExp(`\\b${settings[0]?.target_title_regex ?? '(intern|co-?op)'}`, 'i');
  const season = opts.season ?? settings[0]?.target_season ?? '2027';
  const { rows: boards } = await db().query(
    `select * from watch_boards where enabled order by last_polled nulls first limit $1`, [opts.limit ?? 500]);
  const totals: Record<string, IngestStats> = {};
  for (const b of boards) {
    const source = `${b.ats}-api`;
    const t = (totals[source] ??= { source, rows_seen: 0, jobs_new: 0, jobs_closed: 0 });
    const started = new Date();
    try {
      const all = await fetchBoard(b.ats as BoardAts, b.board, b.company ?? undefined, opts.fetchImpl);
      const rows = all.filter((j) => isTargetRole(j.role, { titleRegex, season }));
      const s = await upsertAll(rows);
      // A posting that left the company's own board is closed.
      const closed = await closeMissing(db(), source, started, `and board_ref = $3`, [`${b.ats}:${b.board}`]);
      t.rows_seen += rows.length; t.jobs_new += s.jobs_new; t.jobs_closed += s.jobs_closed + closed;
      await db().query(`update watch_boards set last_polled=now(), last_error=null where ats=$1 and board=$2`, [b.ats, b.board]);
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      await db().query(`update watch_boards set last_polled=now(), last_error=$3, enabled = enabled and not $4 where ats=$1 and board=$2`,
        [b.ats, b.board, msg, msg.startsWith('Board not found')]);
    }
    await new Promise((r) => setTimeout(r, 300)); // be polite to public APIs
  }
  for (const t of Object.values(totals)) {
    await db().query(`insert into ingest_runs (source, finished_at, rows_seen, jobs_new, jobs_closed) values ($1, now(), $2, $3, $4)`,
      [t.source, t.rows_seen, t.jobs_new, t.jobs_closed]);
  }
  return Object.values(totals);
}

/** Manual add (spec 3.1): paste any URL → fetch JD, detect ATS, assign tier. */
export async function manualAdd(url: string, fetchImpl: typeof fetch = fetch): Promise<{ id: string; isNew: boolean }> {
  const ats = detectAts(url);
  const board = boardFromUrl(url);
  let job: JobInput | undefined;
  if (board) {
    const id = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '';
    const ghId = new URL(url).searchParams.get('gh_jid') ?? new URL(url).searchParams.get('token') ?? id;
    try {
      if (board.ats === 'greenhouse') {
        const r = await fetchImpl(`https://boards-api.greenhouse.io/v1/boards/${board.board}/jobs/${ghId}?content=true`);
        if (r.ok) job = parseGreenhouse({ jobs: [await r.json()] }, board.board)[0];
      } else if (board.ats === 'lever') {
        const r = await fetchImpl(`https://api.lever.co/v0/postings/${board.board}/${id}?mode=json`);
        if (r.ok) job = parseLever([await r.json()], board.board)[0];
      } else if (board.ats === 'ashby') {
        const r = await fetchImpl(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board.board)}?includeCompensation=true`);
        if (r.ok) job = parseAshby(await r.json(), board.board).find((j) => j.external_id?.endsWith(`:${id}`));
      }
    } catch { /* fall through to HTML */ }
  }
  if (!job) {
    const r = await fetchImpl(url, { headers: { 'user-agent': 'Mozilla/5.0 internship-autopilot' } });
    const html = await r.text();
    const title = htmlToText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? url);
    const og = html.match(/property="og:site_name"\s+content="([^"]+)"/i)?.[1];
    const [roleGuess, companyGuess] = title.split(/\s[-|–@]\s|\sat\s/);
    job = {
      company: og ?? companyGuess?.trim() ?? new URL(url).hostname.replace(/^www\.|^careers\.|^jobs\./, '').split('.')[0],
      role: roleGuess?.trim() || title,
      apply_url: url,
      jd_text: htmlToText(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')).slice(0, 20_000),
      source: 'manual',
    };
  }
  job.source = 'manual';
  job.apply_url = url;
  void ats;
  return tx('user', (c) => upsertJob(c, job!));
}
