import type pg from 'pg';
import { boardFromUrl, canonicalUrl, detectAts } from './ats.ts';
import { dedupeKey, estimateCompetition, scoreQuality, SOURCE_TIERS } from './quality.ts';
import type { JobInput, Tier } from './types.ts';

export interface UpsertResult { id: string; isNew: boolean; reopened: boolean; closedNow: boolean }

async function tierOverrides(c: pg.PoolClient | pg.Pool): Promise<Record<string, Tier>> {
  const { rows } = await c.query(`select id, user_tier from sources where user_tier is not null`);
  return Object.fromEntries(rows.map((r) => [r.id, r.user_tier]));
}

/**
 * Merge one sighting of a job into the DB (spec 3.1):
 * one row per role across sources; best-tier link becomes the apply link;
 * every source recorded; closed when a source marks it 🔒.
 */
export async function upsertJob(c: pg.PoolClient | pg.Pool, j: JobInput, now = new Date()): Promise<UpsertResult> {
  const key = dedupeKey(j.company, j.role, j.location);
  const overrides = await tierOverrides(c);
  const tierOf = (s: string) => overrides[s] ?? SOURCE_TIERS[s] ?? 3;
  const applyUrl = j.apply_url ? canonicalUrl(j.apply_url) : null;

  const { rows: [existing] } = await c.query(`select * from jobs where dedupe_key = $1 for update`, [key]);

  if (!existing) {
    const sources = [j.source];
    const q = scoreQuality({ ...j, apply_url: applyUrl }, sources, { tierOverrides: overrides, now });
    const firstSeen = now;
    const comp = estimateCompetition({ company: j.company, role: j.role, location: j.location, first_seen_anywhere: firstSeen }, sources, now);
    const { rows: [row] } = await c.query(
      `insert into jobs (company, role, location, season, apply_url, ats, jd_text, pay, source, all_sources,
         source_tier, quality_score, is_direct_link, date_posted, first_seen_anywhere, competition_score,
         is_closed, dedupe_key, board_ref, no_sponsorship, citizenship_required, last_seen, hidden_reason,
         source_last_seen, external_ids, terms, degrees, category)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$15,$22,$23,$24,$25,$26,$27)
       returning id`,
      [j.company, j.role, j.location ?? null, j.season ?? null, applyUrl, detectAts(applyUrl), j.jd_text ?? null,
       j.pay ?? null, j.source, sources, q.tier, q.score, q.isDirect, j.date_posted ?? null, firstSeen, comp,
       j.is_closed ?? false, key, boardRef(applyUrl), j.no_sponsorship ?? false, j.citizenship_required ?? false,
       q.hiddenReason, { [j.source]: now.toISOString() }, j.external_id ? { [j.source]: j.external_id } : {},
       j.terms?.length ? j.terms : null, j.degrees?.length ? j.degrees : null, j.category ?? null],
    );
    await discoverBoard(c, applyUrl, j.company);
    return { id: row.id, isNew: true, reopened: false, closedNow: !!j.is_closed };
  }

  const sources: string[] = Array.from(new Set([...(existing.all_sources ?? []), j.source]));
  // Best-tier source's link wins; ties keep the existing link unless it is missing.
  const incomingBetter = applyUrl && (!existing.apply_url || tierOf(j.source) < tierOf(existing.source)
    || (tierOf(j.source) === tierOf(existing.source) && detectAts(existing.apply_url) === 'other' && detectAts(applyUrl) !== 'other'));
  const best = incomingBetter ? { url: applyUrl, source: j.source } : { url: existing.apply_url, source: existing.source };
  const merged = {
    company: existing.company,
    apply_url: best.url,
    jd_text: (j.jd_text?.length ?? 0) > (existing.jd_text?.length ?? 0) ? j.jd_text : existing.jd_text,
    pay: existing.pay ?? j.pay ?? null,
    date_posted: existing.date_posted ?? j.date_posted ?? null,
  };
  const q = scoreQuality(merged, sources, { tierOverrides: overrides, now });
  const firstSeen: Date = existing.first_seen_anywhere;
  const comp = estimateCompetition({ company: existing.company, role: existing.role, location: existing.location, first_seen_anywhere: firstSeen }, sources, now);

  // Closed handling: the job's *primary* source decides open/closed.
  const isPrimary = best.source === j.source;
  let isClosed: boolean = existing.is_closed;
  if (j.is_closed !== undefined && isPrimary) isClosed = j.is_closed;
  else if (j.is_closed === false && existing.is_closed) isClosed = false; // re-listed open anywhere → reopen

  await c.query(
    `update jobs set apply_url=$2, ats=$3, jd_text=$4, pay=$5, source=$6, all_sources=$7, source_tier=$8,
       quality_score=$9, is_direct_link=$10, date_posted=$11, competition_score=$12, is_closed=$13,
       board_ref=coalesce(board_ref,$14), no_sponsorship = no_sponsorship or $15,
       citizenship_required = citizenship_required or $16, last_seen=$17, hidden_reason=coalesce($18, hidden_reason),
       source_last_seen = source_last_seen || $19::jsonb,
       external_ids = external_ids || $20::jsonb,
       terms = coalesce($21, terms), degrees = coalesce($22, degrees), category = coalesce(category, $23),
       season = coalesce(season, $24)
     where id=$1`,
    [existing.id, best.url, detectAts(best.url), merged.jd_text, merged.pay, best.source, sources, q.tier, q.score,
     q.isDirect, merged.date_posted, comp, isClosed, boardRef(best.url), j.no_sponsorship ?? false,
     j.citizenship_required ?? false, now, q.hiddenReason, { [j.source]: now.toISOString() },
     j.external_id ? { [j.source]: j.external_id } : {},
     j.terms?.length ? j.terms : null, j.degrees?.length ? j.degrees : null, j.category ?? null, j.season ?? null],
  );
  await discoverBoard(c, applyUrl, j.company);
  return { id: existing.id, isNew: false, reopened: existing.is_closed && !isClosed, closedNow: !existing.is_closed && isClosed };
}

function boardRef(url: string | null): string | null {
  const b = boardFromUrl(url);
  return b ? `${b.ats}:${b.board}` : null;
}

/** Auto-discovery (3.1): any company seen with a known ATS board gets that board watched. */
async function discoverBoard(c: pg.PoolClient | pg.Pool, url: string | null, company: string) {
  const b = boardFromUrl(url);
  if (!b) return;
  await c.query(
    `insert into watch_boards (ats, board, company, added_by) values ($1,$2,$3,'auto-discovery')
     on conflict (ats, board) do nothing`,
    [b.ats, b.board, company],
  );
}

/**
 * Jobs whose primary source is `source` and that this run did not see are now closed
 * ("Mark previously-seen roles closed when they … disappear"). Only call after a run
 * that returned a plausible number of rows, so a broken parser doesn't close everything.
 */
export async function closeMissing(c: pg.PoolClient | pg.Pool, source: string, runStartedAt: Date, extraWhere = '', extraParams: unknown[] = []): Promise<number> {
  const { rowCount } = await c.query(
    `update jobs set is_closed = true
      where source = $1 and not is_closed
        and coalesce((source_last_seen->>$1)::timestamptz, 'epoch') < $2 ${extraWhere}`,
    [source, runStartedAt, ...extraParams],
  );
  return rowCount ?? 0;
}
