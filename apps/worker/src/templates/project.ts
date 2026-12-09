/**
 * Overleaf projects as files: read a project's source ZIP (Overleaf → Menu → Download → Source),
 * clone one read-only with Overleaf's Git integration, write a ZIP back out (for "Open in Overleaf",
 * which makes a NEW project), and compile a multi-file project to PDF.
 *
 * Nothing here ever writes to Overleaf: Git is clone-only and the .git folder is deleted right after.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { crc32, deflateRawSync } from 'node:zlib';
import { unzip } from '@autopilot/core/profile-import';
import { pageCount } from '../packet/latex-resume.ts';

const run = promisify(execFile);
export type Files = Map<string, Buffer>;
const MAX_FILES = 300, MAX_BYTES = 60_000_000;
const LATEX_API = 'https://latex.ytotech.com/builds/sync';

/** A project-relative path that can't escape the project folder; null for junk entries. */
export function safePath(name: string): string | null {
  const p = name.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.startsWith('/') || /^[a-z]:/i.test(p) || p.split('/').some((s) => s === '..' || s === '')) return null;
  if (/(^|\/)(__MACOSX|\.git)(\/|$)|(^|\/)\.DS_Store$/.test(p)) return null;
  return p;
}

/** Overleaf's ZIP sometimes wraps everything in one folder; strip it so main.tex is at the top. */
function stripCommonFolder(files: Files): Files {
  const names = [...files.keys()];
  const top = names[0]?.split('/')[0];
  if (!top || names.some((n) => !n.startsWith(`${top}/`))) return files;
  return new Map([...files].map(([k, v]) => [k.slice(top.length + 1), v]));
}

export function readProjectZip(buf: Buffer): Files {
  const out: Files = new Map();
  let bytes = 0;
  for (const [name, data] of unzip(buf)) {
    const p = safePath(name);
    if (!p) continue;
    bytes += data.length;
    if (out.size >= MAX_FILES || bytes > MAX_BYTES) throw new Error('Project is too large (300 files / 60 MB max)');
    out.set(p, data);
  }
  if (!out.size) throw new Error('The ZIP has no files');
  return stripCommonFolder(out);
}

/** The file Overleaf compiles: main.tex if it is a full document, else the .tex with \documentclass. */
export function findMainFile(files: Files): string {
  const docs = [...files.keys()].filter((k) => /\.tex$/i.test(k))
    .filter((k) => /^[^%\n]*\\documentclass/m.test(files.get(k)!.toString('utf8')) && /\\begin\s*\{document\}/.test(files.get(k)!.toString('utf8')));
  if (!docs.length) throw new Error('No .tex file with \\documentclass and \\begin{document} in this project');
  return docs.find((k) => /(^|\/)main\.tex$/i.test(k)) ?? docs.sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length)[0];
}

/** pdflatex unless the source asks for XeLaTeX/LuaLaTeX (magic comment, fontspec, or a resume class that needs it). */
export function pickEngine(tex: string): 'pdflatex' | 'xelatex' | 'lualatex' {
  const magic = /^%\s*!\s*TEX\s+(?:TS-)?program\s*=\s*(\w+)/im.exec(tex)?.[1]?.toLowerCase();
  if (magic === 'xelatex' || magic === 'lualatex') return magic;
  if (magic === 'pdflatex') return 'pdflatex';
  return /\\usepackage(\[[^\]]*\])?\{[^}]*\b(fontspec|unicode-math|polyglossia)\b/.test(tex) ? 'xelatex' : 'pdflatex';
}

/** The Overleaf project id from a project link, a Git URL, or the bare id. */
export function overleafProjectId(input: string): string | null {
  const m = /(?:overleaf\.com\/(?:project|read)\/|git\.overleaf\.com\/|^)([0-9a-f]{24})\b/i.exec(input.trim());
  return m ? m[1].toLowerCase() : null;
}

/** Minimal ZIP writer (deflate). */
export function zipFiles(files: Files): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const n = Buffer.from(name, 'utf8');
    const z = deflateRawSync(data);
    const crc = crc32(data) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(0x00210000, 10); // 1980-01-01 00:00 (stable output)
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(z.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(0x00210000, 12); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(z.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, z); centrals.push(ch, n);
    offset += lh.length + n.length + z.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.size, 8); end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export async function readDir(dir: string): Promise<Files> {
  const out: Files = new Map();
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const abs = join(d, e.name);
      const rel = relative(dir, abs).split(sep).join('/');
      if (!safePath(rel)) continue;
      if (e.isDirectory()) await walk(abs);
      else if (e.isFile()) { if (out.size >= MAX_FILES) throw new Error('Project has too many files'); out.set(rel, await readFile(abs)); }
    }
  };
  await walk(dir);
  return out;
}

export async function writeDir(dir: string, files: Files) {
  for (const [rel, data] of files) {
    const abs = join(dir, ...rel.split('/'));
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, data);
  }
}

/**
 * Clones an Overleaf project with Git integration (Overleaf premium feature), read-only.
 * Username is always "git"; the password is a Git authentication token from Overleaf → Account Settings.
 * The token is passed in a header for this one command only (never saved in a git config), and the
 * .git folder is deleted afterwards, so nothing can ever be pushed back.
 */
export async function cloneOverleaf(projectId: string, token: string): Promise<Files> {
  const dir = await mkdtemp(join(tmpdir(), 'overleaf-'));
  try {
    const auth = Buffer.from(`git:${token}`).toString('base64');
    await run('git', ['-c', `http.extraHeader=Authorization: Basic ${auth}`, '-c', 'credential.helper=',
      'clone', '--depth', '1', '--quiet', `https://git.overleaf.com/${projectId}`, 'p'],
      { cwd: dir, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' } })
      .catch((e: any) => {
        const msg = String(e?.stderr ?? e?.message ?? e).replace(auth, '***');
        throw new Error(/403|401|auth/i.test(msg)
          ? 'Overleaf refused the Git token. Git integration needs an Overleaf premium plan; check the token in Account Settings → Git integration.'
          : `git clone failed: ${msg.slice(0, 300)}`);
      });
    const files = await readDir(join(dir, 'p'));
    if (!files.size) throw new Error('The Overleaf project is empty');
    return files;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function hasCmd(cmd: string) {
  try { await run(cmd, ['--version'], { timeout: 15_000 }); return true; } catch { return false; }
}

const TEXT_EXT = /\.(tex|cls|sty|bib|bst|bbx|cbx|def|cfg|clo|fd|txt|ltx|dtx|ins|lbx)$/i;

/**
 * Compiles a whole project (main file + .cls/.sty/images) to PDF.
 * LATEX_COMPILER=local → latexmk (or the engine run twice) on this machine; otherwise the free
 * LaTeX-on-HTTP service, which gets the project's files for this one compile.
 */
export async function compileProject(files: Files, main: string, engine = pickEngine(files.get(main)!.toString('utf8'))): Promise<Buffer> {
  if (process.env.LATEX_COMPILER === 'local') {
    const dir = await mkdtemp(join(tmpdir(), 'resume-'));
    try {
      await writeDir(dir, files);
      const cwd = join(dir, dirname(main));
      const file = main.split('/').pop()!;
      if (await hasCmd('latexmk')) {
        const flag = engine === 'pdflatex' ? '-pdf' : engine === 'xelatex' ? '-xelatex' : '-lualatex';
        await run('latexmk', [flag, '-interaction=nonstopmode', '-halt-on-error', '-f-', file], { cwd, timeout: 180_000 })
          .catch((e: any) => { throw new Error(`LaTeX error: ${texError(e)}`); });
      } else {
        const bin = engine === 'pdflatex' ? (process.env.PDFLATEX || 'pdflatex') : engine;
        for (let i = 0; i < 2; i++) await run(bin, ['-interaction=nonstopmode', '-halt-on-error', file], { cwd, timeout: 120_000 })
          .catch((e: any) => { throw new Error(`LaTeX error: ${texError(e)}`); });
      }
      return await readFile(join(cwd, file.replace(/\.tex$/i, '.pdf')));
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  // The service resolves paths relative to the main file's folder.
  const base = main.includes('/') ? main.slice(0, main.lastIndexOf('/') + 1) : '';
  const resources = [...files].filter(([path]) => path.startsWith(base)).map(([full, data]) => {
    const path = full.slice(base.length);
    return full === main ? { main: true, path, content: data.toString('utf8') }
      : TEXT_EXT.test(path) ? { path, content: data.toString('utf8') } : { path, file: data.toString('base64') };
  });
  const r = await fetch(LATEX_API, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ compiler: engine, resources }), signal: AbortSignal.timeout(120_000),
  });
  if (!r.ok) throw new Error(`LaTeX compile failed: HTTP ${r.status} ${(await r.text()).slice(0, 400)}`);
  return Buffer.from(await r.arrayBuffer());
}

function texError(e: any) {
  const out = String(e?.stdout ?? '') + String(e?.stderr ?? '');
  const bang = out.split('\n').findIndex((l) => l.startsWith('!'));
  return (bang >= 0 ? out.split('\n').slice(bang, bang + 3).join(' ') : out.slice(-300) || e?.message || e).toString().trim();
}

export async function compileWithPages(files: Files, main: string) {
  const pdf = await compileProject(files, main);
  return { pdf, pages: await pageCount(pdf) };
}

export async function exists(p: string) { try { await stat(p); return true; } catch { return false; } }
