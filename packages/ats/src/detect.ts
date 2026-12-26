import type { Page } from 'playwright';
import { formFingerprint } from '@autopilot/core';
import { greenhouseSchemaUrl, mergeGreenhouse, parseGreenhouseSchema } from './greenhouse.ts';
import { mergeLever, readLeverTemplates } from './lever.ts';
import { scanControls } from './page.ts';
import { detectPlatform, findGreenhouseBoard, greenhouseTarget } from './platform.ts';
import type { DetectedForm, Field } from './types.ts';

export type FetchJson = (url: string) => Promise<any>;
const fetchJson: FetchJson = async (url) => {
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).hostname}`);
  return res.json();
};

/** Try the company's own name as the board, and accept it only if Greenhouse says that job lives on this site. */
async function guessBoard(url: string, jobId: string, getJson: FetchJson): Promise<string | null> {
  const site = (u: string) => new URL(u).hostname.split('.').slice(-2).join('.').toLowerCase();
  const name = site(url).split('.')[0];
  for (const board of new Set([name, name.replace(/^(with|join|get|go|at)(?=\w{3})/, '')])) {
    const job = await getJson(greenhouseSchemaUrl(board, jobId)).catch(() => null);
    try { if (job && site(job.absolute_url) === site(url)) return board; } catch { /* no usable link */ }
  }
  return null;
}

/** Look for the Greenhouse embed on the company's page. A page that refuses us is left alone. */
async function boardFromPage(page: Page, url: string): Promise<string | null> {
  let board: string | null = null;
  const watch = (r: { url(): string }) => { board ??= findGreenhouseBoard(r.url()); };
  page.on('request', watch);
  const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  for (let i = 0; i < 16 && !board && (res?.status() ?? 0) < 400; i++) {
    board = findGreenhouseBoard(await page.content().catch(() => ''));
    if (!board) await page.waitForTimeout(500);
  }
  page.off('request', watch);
  return board;
}

/** Open a posting's form and list its fields. Never types, clicks or submits. */
export async function detectForm(page: Page, url: string, getJson: FetchJson = fetchJson): Promise<DetectedForm> {
  let target = detectPlatform(url);
  const warnings: string[] = [];
  const open = (u: string) => page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30_000 });

  if (target.platform === 'greenhouse' && target.jobId && !target.board) {
    const board = await guessBoard(url, target.jobId, getJson) ?? await boardFromPage(page, url);
    if (!board) throw new Error("This company page doesn't show its Greenhouse board name. Paste the greenhouse.io link instead.");
    target = greenhouseTarget(board, target.jobId);
  }
  if (target.platform !== 'greenhouse' && target.platform !== 'lever') throw new Error(`The prototype covers Greenhouse and Lever, not ${target.platform}.`);
  if (!target.jobId || !target.board) throw new Error('That link is a job board, not a single posting.');

  // Read the schema first: a closed Greenhouse posting fails here with a clear error.
  let schema: any = null;
  if (target.platform === 'greenhouse') {
    try { schema = await getJson(greenhouseSchemaUrl(target.board, target.jobId)); }
    catch (e: any) { warnings.push(`Question schema unavailable (${e.message}); using the page alone.`); }
  }
  await open(target.formUrl);
  await page.locator('form').first().waitFor({ timeout: 15_000 }).catch(() => { throw new Error('No application form on the page. The posting may be closed.'); });

  let fields: Field[];
  let title: string | null = schema?.title?.trim() ?? null;
  let location: string | null = schema?.location?.name?.trim() ?? null;
  if (target.platform === 'greenhouse') {
    await page.locator('#first_name').waitFor({ timeout: 10_000 }).catch(() => {});
    fields = mergeGreenhouse(schema ? parseGreenhouseSchema(schema) : [], await scanControls(page));
  } else {
    const { templates, unreadable } = await readLeverTemplates(page);
    if (unreadable) warnings.push(`${unreadable} Lever question block(s) could not be read.`);
    fields = mergeLever(templates, await scanControls(page));
    title = (await page.locator('.posting-header h2, .posting-headline h2').first().textContent({ timeout: 2_000 }).catch(() => null))?.trim() ?? null;
    location = (await page.locator('.posting-categories .location').first().textContent({ timeout: 2_000 }).catch(() => null))?.replace(/\/\s*$/, '').trim() ?? null;
  }
  const missing = fields.filter((f) => f.required && !f.selector);
  if (missing.length) warnings.push(`Required but not found on the page: ${missing.map((f) => f.label).join('; ')}`);
  const fingerprint = await formFingerprint(fields.map((f) => ({ label: f.label, type: f.type, required: f.required, options: f.options ?? undefined })));
  return { target, title, location, fields, fingerprint, warnings };
}
