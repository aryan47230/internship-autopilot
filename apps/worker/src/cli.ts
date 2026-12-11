/** One-off commands: `npm run ingest`, `tsx apps/worker/src/cli.ts add <url>`, `... watch greenhouse stripe`. */
import { closeDb, db, recordInboxEvents, tx } from '@autopilot/core';
import { ingestBoards, ingestGithub, ingestSimplify, manualAdd } from './ingest/index.ts';
import { rescoreJobs } from './rank.ts';
import { fillMissingJds } from './ingest/jd-fetch.ts';
import { runDailyPicks } from './picks/run.ts';
import { syncSheet } from './sheets/mirror.ts';
import { readFile, writeFile } from 'node:fs/promises';
import type { Profile } from '@autopilot/core';
import { parseLinkedInExport, unzip, mergeFragment } from '@autopilot/core/profile-import';
import { findContacts, runPendingDrafts, saveContacts } from './contacts/run.ts';
import { extractorFromEnv } from './import/extract.ts';
import { importGithub, importPortfolio } from './import/run.ts';
import { compileTex } from './packet/latex-resume.ts';
import { fitResume } from './packet/onepage.ts';

const latestProfile = async () => (await db().query(`select data from profile order by updated_at desc limit 1`)).rows[0]?.data as Profile | undefined;
const queueImport = async (source: string, input: string, fragment: unknown, notes: string[]) =>
  db().query(`insert into profile_imports (source, input, status, fragment, notes, finished_at) values ($1,$2,'ready',$3,$4,now())`, [source, input, fragment, notes]);

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'ingest') {
    console.log(await ingestGithub());
    console.log(await ingestSimplify());
    console.log(await fillMissingJds());
    console.log(await ingestBoards());
    console.log(await rescoreJobs());
  } else if (cmd === 'rank') console.log(await rescoreJobs());
  else if (cmd === 'picks') { console.log(await rescoreJobs()); console.log(await runDailyPicks()); }
  else if (cmd === 'jds') { console.log(await fillMissingJds({ limit: Number(args[0] ?? 500) })); console.log(await rescoreJobs()); }
  else if (cmd === 'sheets') console.log(await syncSheet()); else if (cmd === 'ingest-github') console.log(await ingestGithub());
  else if (cmd === 'add' && args[0]) console.log(await manualAdd(args[0]));
  else if (cmd === 'watch' && args[1]) {
    await db().query(`insert into watch_boards (ats, board, company, added_by) values ($1,$2,$3,'manual') on conflict do nothing`, [args[0], args[1], args[2] ?? null]);
    console.log('watching', args[0], args[1]);
  } else if (cmd === 'contacts' && args[0]) {
    // contacts "<Company>" [domain] [role]: find, save, and draft (prints JSON; sends nothing)
    const { contacts, notes } = await findContacts({ company: args[0], domain: args[1] || null, role: args[2] || null });
    console.log(JSON.stringify({ saved: await saveContacts(contacts, null), drafted: await runPendingDrafts(), notes, contacts }, null, 2));
  } else if (cmd === 'drafts') console.log({ drafted: await runPendingDrafts(undefined, 100) });
  else if (cmd === 'import' && args[1]) {
    // import github <user> | portfolio <url> | linkedin <export.zip>: saved for review on the Profile page
    const extract = extractorFromEnv();
    const out = args[0] === 'github' ? await importGithub(args[1], extract)
      : args[0] === 'portfolio' ? await importPortfolio(args[1], extract)
      : args[0] === 'linkedin' ? { fragment: parseLinkedInExport(unzip(await readFile(args[1]), (n) => n.endsWith('.csv'))), notes: [] }
      : null;
    if (!out) throw new Error('import github <user> | portfolio <url> | linkedin <export.zip>');
    await queueImport(args[0] === 'linkedin' ? 'linkedin_export' : args[0], args[0] === 'linkedin' ? 'export.zip' : args[1], out.fragment, out.notes);
    const prof = await latestProfile();
    console.log(JSON.stringify({ notes: out.notes, would_add: prof ? mergeFragment(prof, out.fragment).changes : out.fragment }, null, 2));
    console.log('Review and merge it on the Profile page.');
  } else if (cmd === 'inbox' && args[0]) {
    // inbox <events.json> [--dry-run]: record application emails (applied / oa / interview / rejected / offer)
    const events = JSON.parse(await readFile(args[0], 'utf8'));
    if (!Array.isArray(events)) throw new Error('events.json must be a JSON array (see docs/agents.md)');
    const dryRun = args.includes('--dry-run');
    const results = await tx('inbox', (c) => recordInboxEvents(c, events, { dryRun }));
    for (const r of results) {
      console.log([r.outcome.padEnd(9), r.event?.kind?.padEnd(9), r.company ?? r.event?.company, '·', r.role ?? r.event?.role ?? '?',
        r.to_status ? `${r.from_status ?? '(new)'} → ${r.to_status}` : '', r.note ?? ''].join(' '));
    }
    if (!dryRun && results.some((r) => r.outcome === 'added' || r.outcome === 'updated')) {
      console.log('Sheet:', await syncSheet().catch((e) => `not synced (${e.message}); the worker retries within 15 minutes`));
    }
  } else if (cmd === 'resume' && args[0]) {
    // resume "<Role>" [jd.txt] [out.pdf]: one-page LaTeX resume from your Profile
    const prof = await latestProfile();
    if (!prof) throw new Error('Save your profile first');
    const jd = args[1] ? await readFile(args[1], 'utf8') : '';
    const r = await fitResume({ profile: prof, job: { company: args[3] ?? 'target company', role: args[0], jd_text: jd } }, compileTex);
    const out = args[2] ?? 'resume.pdf';
    await writeFile(out, r.pdf); await writeFile(out.replace(/\.pdf$/, '') + '.tex', r.tex);
    console.log({ out, fontSize: r.fontSize, fill: Math.round(r.fill * 100) + '%', dropped: r.dropped, warnings: r.warnings });
  } else {
    console.log('usage: cli.ts ingest | rank | picks | sheets | ingest-github | add <url> | watch <greenhouse|lever|ashby> <board> [Company]\n'
      + '       contacts "<Company>" [domain] [role] | drafts | import github <user>|portfolio <url>|linkedin <export.zip> | resume "<Role>" [jd.txt] [out.pdf] [Company]\n'
      + '       inbox <events.json> [--dry-run]');
  }
} finally {
  await closeDb();
}
