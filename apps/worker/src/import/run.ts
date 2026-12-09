/** Runs queued profile imports (Profile → Import). The result waits on the Profile page for you to merge. */
import { db } from '@autopilot/core';
import type { ProfileFragment } from '@autopilot/core/profile-import';
import { extractorFromEnv, toFragment, type Extractor } from './extract.ts';
import { fetchReadme, fetchRepos, githubUser, pickRepos, reposToFragment } from './github.ts';
import { crawlPortfolio } from './portfolio.ts';

export interface ImportResult { fragment: ProfileFragment; notes: string[] }

export async function importGithub(input: string, extract: Extractor | null, fetchFn = fetch): Promise<ImportResult> {
  const user = githubUser(input);
  const repos = await fetchRepos(user, fetchFn);
  const fragment = reposToFragment(user, repos);
  const notes = [`${repos.length} public repos, ${fragment.projects?.length ?? 0} with a description used as projects (forks and archived skipped).`];
  if (extract) {
    // Add README facts as extra bullets for the top repos.
    for (const r of pickRepos(repos, 4)) {
      const readme = await fetchReadme(user, r.name, fetchFn);
      if (readme.length < 200) continue;
      const { fragment: f, dropped } = toFragment(await extract(`GitHub README of ${r.name}`, readme), readme);
      const proj = fragment.projects?.find((p) => p.link === r.html_url);
      const extra = f.projects?.flatMap((p) => p.bullets) ?? [];
      if (proj && extra.length) proj.bullets.push(...extra.slice(0, 3));
      if (dropped.length) notes.push(`${r.name}: dropped ${dropped.length} README bullet(s) whose numbers weren't in the README.`);
    }
  } else notes.push('Set ANTHROPIC_API_KEY to also pull bullets from each README.');
  return { fragment, notes };
}

export async function importPortfolio(url: string, extract: Extractor | null, fetchFn = fetch): Promise<ImportResult> {
  const site = await crawlPortfolio(url, fetchFn);
  const notes = [`Read ${site.pages.length} page(s): ${site.pages.join(', ')}`];
  if (!extract) {
    notes.push('No ANTHROPIC_API_KEY: only links were imported. The page text is below for you to copy from.');
    return { fragment: { links: { ...site.links, portfolio: url } }, notes: [...notes, site.text.slice(0, 4000)] };
  }
  const { fragment, dropped } = toFragment(await extract('personal portfolio website', site.text), site.text);
  fragment.links = { ...site.links, ...fragment.links, portfolio: url };
  if (dropped.length) notes.push(`Dropped ${dropped.length} bullet(s) whose numbers weren't on the site.`);
  return { fragment, notes };
}

export async function importLinkedInPaste(text: string, extract: Extractor | null): Promise<ImportResult> {
  if (!extract) throw new Error('Pasted LinkedIn text needs ANTHROPIC_API_KEY to read. Use the LinkedIn data export ZIP instead (works without a key).');
  const { fragment, dropped } = toFragment(await extract('LinkedIn profile text pasted by the student', text), text);
  return { fragment, notes: dropped.length ? [`Dropped ${dropped.length} bullet(s) whose numbers weren't in the pasted text.`] : [] };
}

/** Worker sweep step: one pending import at a time. */
export async function runPendingImports(): Promise<number> {
  const { rows } = await db().query(`select id, source, input from profile_imports where status = 'pending' order by created_at limit 2`);
  const extract = extractorFromEnv();
  for (const r of rows) {
    try {
      const out = r.source === 'github' ? await importGithub(r.input, extract)
        : r.source === 'portfolio' ? await importPortfolio(r.input, extract)
        : r.source === 'linkedin_paste' ? await importLinkedInPaste(r.input, extract)
        : null;
      if (!out) throw new Error(`Unknown import source ${r.source}`);
      await db().query(`update profile_imports set status = 'ready', fragment = $2, notes = $3, finished_at = now(), input = case when source = 'linkedin_paste' then '' else input end where id = $1`,
        [r.id, out.fragment, out.notes]);
    } catch (e: any) {
      await db().query(`update profile_imports set status = 'failed', error = $2, finished_at = now() where id = $1`, [r.id, String(e?.message ?? e)]);
    }
  }
  return rows.length;
}
