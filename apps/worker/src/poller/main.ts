/**
 * npm run poller                              check boards and lists until you stop it (Ctrl+C)
 * npm run poller -- once                      check everything once, then stop
 * npm run poller -- alerts                    show the ntfy topic to subscribe to, and send a test alert
 * npm run poller -- resume hardware my.pdf    set the ready-made resume for software, hardware or systems
 * npm run poller -- status                    boards, matches, and how quickly jobs were found
 *
 * No browser, no AI and no Postgres, so it runs on a small Linux server as well as this computer.
 */
import { dbPath, getSetting, openDb, setSetting, sourceRace, utc, type BoardPlatform, type Db } from '@autopilot/db';
import { makeTopic, ntfy, ntfyServer, sendAlerts, setBaseResume } from './alerts.ts';
import { crawlBoards } from './common-crawl.ts';
import { loadRules, rejudge, RULES_VERSION, type Track } from './filter.ts';
import { shareLimits } from './visa.ts';
import { Lane, sleep } from './http.ts';
import { readLists } from './lists.ts';
import { readPages } from './pages.ts';
import { HOT_SECONDS, pollLoop, QUIET_SECONDS, type LoopStats } from './poll.ts';

const LIST_MINUTES = 5;
const CRAWL_DAYS = 7;
/** Requests per second. None of the three publishes a limit for these feeds, so stay modest and obey any "slow down". */
const PACE: Record<BoardPlatform, number> = { greenhouse: 8, ashby: 5, lever: 4 };
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()}  ${m}`);

async function run(db: Db, once: boolean) {
  const beat = getSetting<number>(db, 'poller_heartbeat', 0);
  if (Date.now() - beat < 30_000) throw new Error('The poller is already running (or stopped less than 30 seconds ago).');
  let stopping = false;
  const stop = () => stopping;
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { if (stopping) process.exit(1); stopping = true; log('Stopping after the current checks'); });
  const heart = setInterval(() => setSetting(db, 'poller_heartbeat', Date.now()), 10_000);
  setSetting(db, 'poller_heartbeat', Date.now());

  const topic = makeTopic(db);
  const push = ntfy(topic);
  log(`Alerts go to ${ntfyServer()}/${topic}`);
  let sending: Promise<unknown> = Promise.resolve();
  const flush = () => (sending = sending.then(() => sendAlerts(db, push)).then((n) => { if (n) log(`Sent ${n} alert(s)`); }).catch((e) => log(`Alerts: ${e.message}`)));

  let rules = loadRules(db);
  const refresh = async () => {
    const next = loadRules(db);
    const print = JSON.stringify({ ...next, version: RULES_VERSION });
    if (print !== getSetting(db, 'rules_used', '')) { // new rules: read every board and list again in full
      db.exec('update boards set etag = null; update feeds set etag = null;');
      const hidden = await rejudge(db, next);
      setSetting(db, 'rules_used', print); // last, so a stop halfway starts over
      if (hidden) log(`Your rules hide ${hidden} jobs that were saved earlier`);
    }
    rules = next;
    const shared = shareLimits(db, next);
    if (shared) log(`Hid ${shared} more copies of jobs with visa limits`);
  };
  await refresh();
  let reading = false;
  const lists = async () => {
    if (reading) return;
    reading = true;
    try { if (await readLists(db, rules, log)) flush(); } finally { reading = false; }
  };
  const crawl = async () => {
    const last = getSetting<number>(db, 'last_crawl', 0);
    if (Date.now() - last < CRAWL_DAYS * 86_400_000) return;
    try { await crawlBoards(db, log, last ? 1 : 3, stop); if (!stopping) setSetting(db, 'last_crawl', Date.now()); }
    catch (e: any) { log(`Common Crawl: ${e.message}. Trying again in an hour.`); }
  };
  /** Workday and company pages have no feed, so read the new ones themselves: real date, description, still open. */
  const pages = async () => {
    while (!stopping) {
      try { const r = await readPages(db, () => rules, { stop }); if (r.read) log(`Read ${r.read} job pages: ${r.described} descriptions, ${r.dated} employer dates, ${r.closed} closed`); }
      catch (e: any) { log(`Job pages: ${e.message}`); }
      for (let i = 0; i < 120 && !stopping; i++) await sleep(500);
    }
  };
  const every = async (ms: number, job: () => unknown) => {
    let next = Date.now() + ms;
    while (!stopping) { if (Date.now() >= next) { await job(); next = Date.now() + ms; } await sleep(500); }
  };

  try {
    const known = (db.prepare('select count(*) as n from boards').get() as { n: number }).n;
    if (once || !known) await lists(); // a new database has no boards until the lists are read
    if (once) await crawl();
    const started = utc();
    const loops = Promise.all((Object.keys(PACE) as BoardPlatform[]).map(async (p) => [p, await pollLoop(db, p, () => rules, new Lane(p, PACE[p]), { stop, once, onAlert: flush, log, workers: 6 })] as [string, LoopStats]));
    if (!once) await Promise.all([loops, crawl(), known ? lists() : null, every(LIST_MINUTES * 60_000, lists), every(3_600_000, crawl), every(15_000, flush), pages(), every(60_000, refresh)]);
    for (const [p, s] of await loops) log(`${p}: ${s.polls} checks, ${s.unchanged} unchanged, ${s.errors} errors, ${s.alerts} alerts, ${s.closed} jobs closed`);
    if (!getSetting(db, 'watching_since', '')) setSetting(db, 'watching_since', started);
    await flush();
  } finally { clearInterval(heart); setSetting(db, 'poller_heartbeat', 0); }
}

function status(db: Db) {
  const all = (q: string, ...a: unknown[]) => db.prepare(q).all(...a);
  console.log(`Database: ${dbPath()}`);
  console.table(all(`select platform, count(*) as boards, sum(active) as active, sum(active and tier = 'hot') as every_minute, sum(active and tier = 'quiet') as every_15_min, sum(active and tier = 'new') as not_read_yet,
    round((julianday('now') - julianday(min(case when active and tier = 'hot' then last_polled_at end))) * 86400) as slowest_hot_s,
    round((julianday('now') - julianday(min(case when active and tier = 'quiet' then last_polled_at end))) * 1440) as slowest_quiet_min from boards group by platform`));
  console.log(`Targets: ${HOT_SECONDS} s for active boards, ${QUIET_SECONDS / 60} min for quiet ones`);
  console.table(all(`select coalesce(hidden_reason, 'MATCH') as result, count(*) as open_jobs from jobs where closed_at is null group by 1 order by 2 desc limit 12`));
  console.table(all(`select j.company, substr(j.role, 1, 60) as role, j.posted_at, j.found_at, a.sent_at, round((julianday(a.sent_at) - julianday(j.posted_at)) * 1440) as minutes_after_posting
    from alerts a join jobs j on j.id = a.job_id order by a.created_at desc limit 15`));
  const since = getSetting(db, 'watching_since', '');
  if (since) { console.log(`Which source saw jobs first, since ${since} UTC`); console.table(sourceRace(db, since)); }
}

async function main() {
  const [cmd = 'run', a, b] = process.argv.slice(2);
  const db = openDb();
  try {
    if (cmd === 'run' || cmd === 'once') await run(db, cmd === 'once');
    else if (cmd === 'status') status(db);
    else if (cmd === 'alerts') {
      const topic = makeTopic(db);
      console.log(`In the ntfy app, subscribe to this topic. Keep it private: anyone who has it can read your alerts.\n\n  ${topic}\n`);
      await ntfy(topic)({ title: 'Alerts are working', message: 'New internships will show up here.', tags: ['white_check_mark'] });
      console.log('Sent a test alert.');
    } else if (cmd === 'resume' && ['software', 'hardware', 'systems'].includes(a) && b) console.log(`Saved ${setBaseResume(db, a as Track, b)}`);
    else { console.log('Usage: npm run poller -- [run | once | alerts | status | resume <software|hardware|systems> <file.pdf>]'); process.exitCode = 1; }
  } finally { db.close(); }
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; });
