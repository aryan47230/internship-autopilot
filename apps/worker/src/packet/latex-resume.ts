/**
 * One-page LaTeX resume per job, built by the resume compiler on your portfolio site
 * (compiler/engine.mjs + data/resume.json + data/keywords.json). The engine only picks,
 * orders and fits lines you already wrote; it never writes new ones.
 *
 * Where the compiler comes from: RESUME_COMPILER_URL, else your Profile's portfolio link
 * (used only if it serves compiler/engine.mjs). Neither → the plain HTML resume is used.
 * PDFs are compiled with pdflatex on LaTeX-on-HTTP (free), or locally with
 * LATEX_COMPILER=local (needs pdflatex, e.g. MiKTeX).
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { PDFDocument } from 'pdf-lib';
import { storageRoot } from '../storage.ts';

const LATEX_API = 'https://latex.ytotech.com/builds/sync';
const MAX_COMPILES = 6;

type Engine = any;
interface Compiler { base: string; engine: Engine; data: any; taxonomy: any; loadedAt: number }
let cached: Compiler | null = null;
const misses = new Map<string, number>();

async function get(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}

/** Loads (and caches for an hour) the compiler from the site, or returns null. */
export async function loadCompiler(portfolio?: string): Promise<Compiler | null> {
  const base = (process.env.RESUME_COMPILER_URL || portfolio || '').trim().replace(/\/+$/, '');
  if (!base || !/^https?:\/\//.test(base)) return null;
  if (cached?.base === base && Date.now() - cached.loadedAt < 3_600_000) return cached;
  if (Date.now() - (misses.get(base) ?? 0) < 3_600_000) return null;
  try {
    const [src, data, taxonomy] = await Promise.all([
      get(`${base}/compiler/engine.mjs`), get(`${base}/data/resume.json`), get(`${base}/data/keywords.json`)]);
    // engine.mjs is a self-contained module; save it and import the copy.
    const dir = join(storageRoot(), 'resume-compiler');
    await mkdir(dir, { recursive: true });
    const file = join(dir, `engine-${Date.now()}.mjs`);
    await writeFile(file, src);
    const engine = await import(pathToFileURL(file).href);
    for (const fn of ['postingPlan', 'presetPlan', 'presetCtx', 'buildResume', 'toTex', 'guessUnits', 'fitUnits', 'jdTerms'])
      if (typeof engine[fn] !== 'function') throw new Error(`engine.mjs has no ${fn}()`);
    cached = { base, engine, data: JSON.parse(data), taxonomy: JSON.parse(taxonomy), loadedAt: Date.now() };
    return cached;
  } catch (e: any) {
    if (process.env.RESUME_COMPILER_URL) throw new Error(`Resume compiler: ${e?.message ?? e}`);
    misses.set(base, Date.now()); // portfolio without a compiler: quietly use the HTML resume
    return null;
  }
}

export async function pageCount(pdf: Uint8Array) {
  return (await PDFDocument.load(pdf, { ignoreEncryption: true })).getPageCount();
}

export async function compileTex(tex: string): Promise<Buffer> {
  if (process.env.LATEX_COMPILER === 'local') {
    const dir = await mkdtemp(join(tmpdir(), 'resume-'));
    try {
      await writeFile(join(dir, 'r.tex'), tex);
      await promisify(execFile)(process.env.PDFLATEX || 'pdflatex', ['-interaction=nonstopmode', '-halt-on-error', 'r.tex'], { cwd: dir, timeout: 120_000 });
      return await readFile(join(dir, 'r.pdf'));
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  const r = await fetch(LATEX_API, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ compiler: 'pdflatex', resources: [{ main: true, content: tex }] }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!r.ok) throw new Error(`LaTeX compile failed: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
  return Buffer.from(await r.arrayBuffer());
}

export interface LatexResume { tex: string; pdf: Buffer; role: string; matched: string[]; units: number }

/**
 * Builds the resume for one job. With a job description, lines are ranked by its keywords;
 * without one, the title picks the closest preset (swe / hw / embedded / ai / robotics).
 */
export async function buildLatexResume(c: Compiler, job: { company: string; role: string; jd_text?: string | null },
  compile: (tex: string) => Promise<Buffer> = compileTex): Promise<LatexResume> {
  const { engine: E, data, taxonomy } = c;
  const jd = (job.jd_text ?? '').trim();
  let plan: any, ctx: any, role: string, matched: string[] = [];
  if (jd.length >= 200) {
    const t = E.postingPlan(data, taxonomy, `${job.role}\n${jd}`);
    ({ plan, ctx, role } = t);
    matched = t.terms.map((x: any) => x.term);
  } else {
    const { terms } = E.jdTerms(job.role, taxonomy);
    const score = Object.fromEntries(data.role_order.map((r: string) => [r, terms.filter((t: any) => t.roles?.includes(r)).length]));
    role = /software|swe|full[- ]?stack|backend|frontend|web/i.test(job.role) ? 'swe'
      : data.role_order.slice().sort((a: string, b: string) => score[b] - score[a])[0];
    if (!score[role] && !/software|swe|full|backend|frontend|web/i.test(job.role)) role = data.role_order.includes('swe') ? 'swe' : data.role_order[0];
    plan = E.presetPlan(data, role); ctx = E.presetCtx(data, role);
    matched = terms.map((x: any) => x.term);
  }
  const note = `Tailored to ${job.company}: ${job.role}`;
  const texOf = (n: number) => E.toTex(E.buildResume(data, plan, n, ctx), note);
  const pdfs = new Map<number, Buffer>();
  let compiles = 0;
  const { n } = await E.fitUnits(plan, E.guessUnits(data, plan, ctx), async (k: number) => {
    if (++compiles > MAX_COMPILES) throw new Error('resume did not fit one page within 6 compiles');
    const pdf = await compile(texOf(k));
    pdfs.set(k, pdf);
    return pageCount(pdf);
  });
  if (n < 1 || !pdfs.has(n)) throw new Error('resume could not fit on one page');
  return { tex: texOf(n), pdf: pdfs.get(n)!, role, matched, units: n };
}
