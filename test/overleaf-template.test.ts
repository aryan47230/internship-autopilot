import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDb, db, tx, upsertJob } from '@autopilot/core';
import { freshDb, hasDb } from './helpers.ts';
import { PDFDocument } from 'pdf-lib';
import { unzip } from '../packages/core/src/profile-import.ts';
import {
  compileProject, findMainFile, overleafProjectId, pickEngine, readProjectZip, safePath, zipFiles, type Files,
} from '../apps/worker/src/templates/project.ts';
import { runPendingBuilds, runPendingTemplates, tailorProject } from '../apps/worker/src/templates/run.ts';
import { findBullets, planTailoring, plainText, renderTailored } from '../apps/worker/src/templates/tailor.ts';

const fx = (f: string) => readFileSync(new URL(`./fixtures/overleaf-resume/${f}`, import.meta.url));
const project = (): Files => new Map([['main.tex', fx('main.tex')], ['projects.tex', fx('projects.tex')]]);
const main = fx('main.tex').toString('utf8');
const fpgaJob = { company: 'Chipco', role: 'FPGA Verification Intern',
  jd_text: 'Write SystemVerilog testbenches and verify RTL on FPGA boards. Python scripting for timing reports. Verilog, UART, SPI.' };

async function pdfWithPages(n: number) {
  const d = await PDFDocument.create();
  for (let i = 0; i < n; i++) d.addPage();
  return Buffer.from(await d.save());
}

describe('Overleaf template bullets', () => {
  it('finds \\resumeItem bullets in the body, not their definitions or headings', () => {
    const groups = findBullets(main);
    expect(groups.map((g) => g.bullets.length)).toEqual([3, 2]); // 2 experience lists; the skills \item wraps unbalanced braces, so it is left alone
    expect(groups[0].bullets[0].plain).toMatch(/^Organized weekly reading group/);
    expect(groups[0].bullets.every((b) => b.tailorable && b.section === 'Experience')).toBe(true);
    // Bullets under other headings are found but never moved or left out.
    const other = findBullets(main.replace('\\section{Projects}', '').replace('\\section{Experience}', '\\section{Honors}'));
    expect(other[0].bullets[0].tailorable).toBe(false);
  });

  it('finds plain \\item bullets in an \\input file', () => {
    const [g] = findBullets(fx('projects.tex').toString('utf8'), 'projects.tex');
    expect(g.bullets.map((b) => b.plain.slice(0, 12))).toEqual(['Built a web ', 'Designed a U', 'Trained a sm']);
    expect(g.bullets[0].tailorable).toBe(true);
  });

  it('puts the most relevant bullets first and keeps every line unchanged', () => {
    const plan = planTailoring(main, fpgaJob, { vocab: ['SystemVerilog', 'Python', 'FPGA'] });
    const out = renderTailored(main, plan, new Set());
    const items = [...out.matchAll(/\\resumeItem\{([^}]*)\}/g)].map((m) => m[1]);
    expect(items[0]).toMatch(/^(Wrote SystemVerilog|Built a Python)/);
    expect(items.indexOf('Organized weekly reading group meetings and wrote meeting notes for 12 members')).toBe(2);
    // Same lines, same count: only the order changed.
    expect([...items].sort()).toEqual([...main.matchAll(/\\resumeItem\{([^}]*)\}/g)].map((m) => m[1]).filter((x) => x !== '#1').sort());
    expect(out).toContain('\\newcommand{\\resumeItem}[1]{\\item\\small{{#1 \\vspace{-2pt}}}}');
    expect(out.slice(out.indexOf('\\section{Technical Skills}'))).toBe(main.slice(main.indexOf('\\section{Technical Skills}')));
  });

  it('leaves out the least relevant bullet first, and each list keeps one', () => {
    const plan = planTailoring(main, fpgaJob, { vocab: ['SystemVerilog', 'Python', 'FPGA'] });
    expect(plainText(main.slice(...(() => { const b = plan.groups[0].bullets.find((x) => x.id === plan.optional[0])!; return [b.start, b.end]; })())))
      .toMatch(/reading group/);
    const all = renderTailored(main, plan, new Set(plan.optional));
    expect(all.match(/\\resumeItem\{/g)!.length).toBe(2); // one per experience list
  });

  it('uses an AI rewrite only when it matches one of your bullets word for word', () => {
    const plan = planTailoring(main, fpgaJob, { rewrites: [
      { original: 'Built a Python tool that parses 2 GB of FPGA timing reports into dashboards', tailored: 'Automated FPGA timing-report analysis (2 GB) in Python & dashboards' },
      { original: 'Invented bullet', tailored: 'Should never appear' },
    ] });
    const out = renderTailored(main, plan, new Set());
    expect(out).toContain('\\resumeItem{Automated FPGA timing-report analysis (2 GB) in Python \\& dashboards}');
    expect(out).not.toContain('Should never appear');
  });
});

describe('Overleaf project files', () => {
  it('round-trips a project ZIP and strips the wrapping folder', () => {
    const zip = zipFiles(new Map([...project()].map(([k, v]) => [`My Resume/${k}`, v])));
    const files = readProjectZip(zip);
    expect([...files.keys()].sort()).toEqual(['main.tex', 'projects.tex']);
    expect(unzip(zipFiles(files)).get('main.tex')!.equals(fx('main.tex'))).toBe(true);
    expect(findMainFile(files)).toBe('main.tex');
  });

  it('rejects paths that escape the project', () => {
    expect(safePath('../x.tex')).toBeNull();
    expect(safePath('/etc/passwd')).toBeNull();
    expect(safePath('__MACOSX/._main.tex')).toBeNull();
    expect(safePath('img/logo.png')).toBe('img/logo.png');
  });

  it('reads Overleaf project ids and picks the engine', () => {
    expect(overleafProjectId('https://www.overleaf.com/project/64a1b2c3d4e5f60718293a4b')).toBe('64a1b2c3d4e5f60718293a4b');
    expect(overleafProjectId('https://git.overleaf.com/64a1b2c3d4e5f60718293a4b')).toBe('64a1b2c3d4e5f60718293a4b');
    expect(overleafProjectId('https://example.com')).toBeNull();
    expect(pickEngine(main)).toBe('pdflatex');
    expect(pickEngine('\\usepackage{fontspec}')).toBe('xelatex');
    expect(pickEngine('% !TEX program = lualatex\n')).toBe('lualatex');
  });

  it('drops just enough bullets to fit one page (binary search) and never touches the original files', async () => {
    const template = project();
    const before = new Map([...template].map(([k, v]) => [k, Buffer.from(v)]));
    // Pretend more than 6 bullets don't fit on one page.
    const fake = async (files: Files) => {
      const n = [...files.values()].map((b) => b.toString('utf8')).join('\n').split(/\\resumeItem\{|\\item (?=[A-Z])/).length - 1;
      return { pdf: await pdfWithPages(n > 6 ? 2 : 1), pages: n > 6 ? 2 : 1 };
    };
    const t = await tailorProject(template, 'main.tex', fpgaJob, { compile: fake });
    expect(t.dropped).toBe(2);
    expect(t.bullets).toBe(8);
    expect(t.tex.startsWith('% Tailored to Chipco: FPGA Verification Intern')).toBe(true);
    expect(t.tex).not.toContain('reading group');
    expect(t.files.get('projects.tex')!.toString()).not.toContain('Trained a small CNN');
    expect([...template].every(([k, v]) => v.equals(before.get(k)!))).toBe(true);
    expect(unzip(t.zip).has('projects.tex')).toBe(true);
  });
});

let hasPdflatex = false;
try { execFileSync('pdflatex', ['--version'], { stdio: 'ignore' }); hasPdflatex = true; } catch { /* not installed */ }

describe.skipIf(!hasPdflatex)('Overleaf template with real pdflatex', () => {
  it('compiles the tailored multi-file project to a one-page PDF', async () => {
    process.env.LATEX_COMPILER = 'local';
    const t = await tailorProject(project(), 'main.tex', fpgaJob);
    expect(t.pdf.subarray(0, 4).toString()).toBe('%PDF');
    expect((await PDFDocument.load(t.pdf)).getPageCount()).toBe(1);
    expect(t.dropped).toBe(0);
    const pdf = await compileProject(t.files, 'main.tex');
    expect(pdf.length).toBeGreaterThan(1000);
  }, 120_000);
});

describe.runIf(hasDb)('Resumes page worker steps', () => {
  beforeAll(async () => {
    await freshDb('autopilot_test_templates');
    process.env.STORAGE_DIR = await mkdtemp(join(tmpdir(), 'tpl-storage-'));
  });
  afterAll(async () => { await closeDb(); });

  it('imports an uploaded Overleaf ZIP, then tailors a copy for a job', async () => {
    const zipRel = 'templates/uploads/x.zip';
    await mkdir(join(process.env.STORAGE_DIR!, 'templates/uploads'), { recursive: true });
    await writeFile(join(process.env.STORAGE_DIR!, zipRel), zipFiles(new Map([...project()].map(([k, v]) => [`Resume/${k}`, v]))));
    await db().query(`insert into resume_templates (name, source, upload_path) values ('Hardware resume', 'zip', $1)`, [zipRel]);
    expect(await runPendingTemplates()).toBe(1);
    const { rows: [t] } = await db().query(`select * from resume_templates`);
    expect(t).toMatchObject({ status: 'ready', main_file: 'main.tex', engine: 'pdflatex', bullets: 8, is_default: true, upload_path: null });

    const job = await tx('system', (c) => upsertJob(c, { ...fpgaJob, source: 'manual' }));
    await db().query(`insert into resume_builds (job_id, template_id) values ($1, $2)`, [job.id, t.id]);
    expect(await runPendingBuilds(async () => ({ pdf: await pdfWithPages(1), pages: 1 }))).toBe(1);
    const { rows: [b] } = await db().query(`select * from resume_builds`);
    expect(b.status).toBe('done');
    expect(b.note).toMatch(/Hardware resume.*reordered/);
    const zip = unzip(readFileSync(join(process.env.STORAGE_DIR!, b.zip_path)));
    expect([...zip.keys()].sort()).toEqual(['main.tex', 'projects.tex']);
    expect(zip.get('main.tex')!.toString()).toMatch(/^% Tailored to Chipco/);
    // The template copy itself is unchanged.
    expect(readFileSync(join(process.env.STORAGE_DIR!, t.dir, 'main.tex')).equals(fx('main.tex'))).toBe(true);
  });
});

describe('Overleaf links pasted on the Resumes page', () => {
  it('finds project ids in project links, Git URLs and commands, and bare ids', async () => {
    const { overleafIds } = await import('../packages/core/src/overleaf.ts');
    const id = '64a1b2c3d4e5f60718293a4b', id2 = '6750FFAAbbccddeeff001122';
    expect(overleafIds(`https://www.overleaf.com/project/${id}/detached?x=1#y\ngit clone https://git@git.overleaf.com/${id2}\n${id}`))
      .toEqual({ ids: [id, id2.toLowerCase()], rest: [] });
    expect(overleafIds('https://www.overleaf.com/read/abcdefghijkl  https://www.overleaf.com/1234567890abcdefghij'))
      .toEqual({ ids: [], rest: ['https://www.overleaf.com/read/abcdefghijkl', 'https://www.overleaf.com/1234567890abcdefghij'] });
  });
});
