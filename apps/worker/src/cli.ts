/** One-off commands: `npm run ingest`, `tsx apps/worker/src/cli.ts add <url>`, `... watch greenhouse stripe`. */
import { closeDb, db } from '@autopilot/core';
import { ingestBoards, ingestGithub, manualAdd } from './ingest/index.ts';
import { rescoreJobs } from './rank.ts';
import { syncSheet } from './sheets/mirror.ts';

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'ingest') {
    console.log(await ingestGithub());
    console.log(await ingestBoards());
    console.log(await rescoreJobs());
  } else if (cmd === 'rank') console.log(await rescoreJobs());
  else if (cmd === 'sheets') console.log(await syncSheet()); else if (cmd === 'ingest-github') console.log(await ingestGithub());
  else if (cmd === 'add' && args[0]) console.log(await manualAdd(args[0]));
  else if (cmd === 'watch' && args[1]) {
    await db().query(`insert into watch_boards (ats, board, company, added_by) values ($1,$2,$3,'manual') on conflict do nothing`, [args[0], args[1], args[2] ?? null]);
    console.log('watching', args[0], args[1]);
  } else {
    console.log('usage: cli.ts ingest | rank | sheets | ingest-github | add <url> | watch <greenhouse|lever|ashby> <board> [Company]');
  }
} finally {
  await closeDb();
}
