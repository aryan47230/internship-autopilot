/**
 * npm run dashboard      open http://localhost:3001
 *
 * A small web server with no build step, so it can share a 1 GB machine with the job checker. It listens on
 * this computer only. It records what you decide; it never sends an application.
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { getSetting, openDb, type Db } from '@autopilot/db';
import { loadRules, rejudge } from '../../worker/src/poller/filter.ts';
import { checker, Curator, Fits, jobDetail, listJobs, setStatus, setTriage, undoStatus, type Sent } from './jobs.ts';

const PORT = Number(process.env.DASHBOARD_PORT || 3001);
const PUBLIC = new URL('../public/', import.meta.url);
const FILES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/view.js': ['view.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'], '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const HEADERS = {
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-cache',
};

/** Only this computer's own addresses, or your private Tailscale one. Stops another website from reaching the page through your browser. */
export const allowedHost = (host = '') => /^(localhost|127\.0\.0\.1|[\w-]+\.[\w-]+\.ts\.net)(:\d+)?$/i.test(host);

function send(req: IncomingMessage, res: ServerResponse, status: number, type: string, body: string | Buffer) {
  const etag = `"${createHash('sha1').update(body).digest('base64url')}"`;
  if (status === 200 && req.headers['if-none-match'] === etag) { res.writeHead(304, { ...HEADERS, etag }).end(); return; }
  const zip = body.length > 1400 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
  res.writeHead(status, { ...HEADERS, etag, 'content-type': type.startsWith('text') || type.endsWith('json') ? `${type}; charset=utf-8` : type, vary: 'accept-encoding', ...(zip ? { 'content-encoding': 'gzip' } : {}) });
  res.end(zip ? gzipSync(body, { level: 4 }) : body);
}

async function readBody(req: IncomingMessage): Promise<any> {
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > 10_000) throw new Error('Too much data'); }
  return JSON.parse(text);
}

export function createDashboard(db: Db, fits: Fits, curator = new Curator(db)): Server {
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const json = (status: number, data: unknown) => send(req, res, status, 'application/json', JSON.stringify(data));
    if (!allowedHost(req.headers.host)) return json(403, { error: 'Open this page at http://localhost:' + PORT });
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    const job = /^\/api\/jobs\/(\d+)$/.exec(pathname);
    if (req.method === 'GET') {
      if (FILES[pathname]) return send(req, res, 200, FILES[pathname][1], readFileSync(new URL(FILES[pathname][0], PUBLIC)));
      if (pathname === '/api/jobs') return json(200, { fits: fits.known, jobs: listJobs(db, fits, curator) });
      if (pathname === '/api/checker') return json(200, checker(db));
      if (job) { const d = jobDetail(db, fits, Number(job[1])); return d ? json(200, d) : json(404, { error: 'No such job' }); }
      const track = /^\/resume\/(software|hardware|systems)$/.exec(pathname)?.[1];
      const pdf = track && getSetting<Record<string, { path: string }>>(db, 'base_resumes', {})[track]?.path;
      if (pdf) { res.setHeader('content-disposition', `inline; filename="${basename(pdf)}"`); return send(req, res, 200, 'application/pdf', readFileSync(pdf)); }
      return json(404, { error: 'Not found' });
    }
    if (req.method !== 'POST' || !job) return json(405, { error: 'Not allowed' });
    // A page on another site can't send this content type here without the browser asking first, and this server never says yes.
    const from = req.headers.origin;
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '') || (from && new URL(from).host !== req.headers.host)) return json(403, { error: 'Not allowed' });
    try {
      const { action, value } = await readBody(req);
      const id = Number(job[1]);
      if (action === 'triage' && ['new', 'saved', 'skipped'].includes(value)) setTriage(db, id, value);
      else if (action === 'status') setStatus(db, id, value as Sent);
      else if (action === 'undo-status') undoStatus(db, id);
      else return json(400, { error: 'Unknown action' });
      return json(200, { ok: true });
    } catch (e: any) { return json(400, { error: String(e?.message ?? e) }); }
  }
  return createServer((req, res) => { handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) res.writeHead(500, HEADERS); res.end('{"error":"Something went wrong. The details are in the dashboard window."}'); }); });
}

function main() {
  const db = openDb();
  const fits = new Fits(db);
  const curator = new Curator(db);
  const server = createDashboard(db, fits, curator);
  server.on('error', (e: NodeJS.ErrnoException) => { console.error(e.code === 'EADDRINUSE' ? `Something is already using port ${PORT}. The dashboard may already be open at http://localhost:${PORT}` : e.message); process.exit(1); });
  server.listen(PORT, '127.0.0.1', () => console.log(`Dashboard: http://localhost:${PORT}  (Ctrl+C to stop)`));
  let busy = false;
  const work = async (first = false) => {
    if (busy) return;
    busy = true;
    try {
      if (first) await rejudge(db, loadRules(db)); // imported jobs follow the current rules even before the checker's first run
      await curator.update();
      await fits.update();
    } catch (e: any) { console.error(`Scoring: ${e.message}`); } finally { busy = false; }
  };
  work(true);
  const timer = setInterval(work, 20_000);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { clearInterval(timer); server.close(); server.closeAllConnections(); db.close(); process.exit(0); });
}
if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) main();
