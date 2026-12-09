import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { aiTailor, checkBody, flattenMain, numbersIn, pickTemplate, splitDocument, type ResumeModel } from '../apps/worker/src/templates/ai-tailor.ts';
import { tailorForJob, type ReadyTemplate } from '../apps/worker/src/templates/run.ts';
import type { Files } from '../apps/worker/src/templates/project.ts';

const fx = (f: string) => readFileSync(new URL(`./fixtures/overleaf-resume/${f}`, import.meta.url));
const project = (): Files => new Map([['main.tex', fx('main.tex')], ['projects.tex', fx('projects.tex')]]);
const hwJob = { company: 'Rivet', role: 'Hardware Engineering Intern',
  jd_text: 'Develop, test, and debug hardware modules. Electrical engineering, RF, sensors, FPGA, lab work, SystemVerilog verification.' };
const swResume = String.raw`\documentclass{article}\begin{document}
\section{Experience}\begin{itemize}\item Built React dashboards for 40 agents and Playwright regression tests\item Wrote Selenium smoke tests for a web app\end{itemize}
\end{document}`;
const pdf = async (n: number) => { const d = await PDFDocument.create(); for (let i = 0; i < n; i++) d.addPage(); return Buffer.from(await d.save()); };
const onePage = async () => ({ pdf: await pdf(1), pages: 1 });

describe('Claude resume rewrite guard rails', () => {
  it('inlines \\input files and splits the document', () => {
    const flat = flattenMain(project(), 'main.tex');
    expect(flat).toContain('Designed a UART and SPI controller');
    expect(flat).not.toMatch(/\\input\{projects\}/);
    const { preamble, body } = splitDocument(flat);
    expect(preamble).toContain('\\newcommand{\\resumeItem}');
    expect(body).toContain('\\section{Experience}');
  });

  it('flags numbers that are not in the fact bank, but not LaTeX lengths', () => {
    expect([...numbersIn('Cut latency by 35\\% for 3,084 SKUs \\vspace{-2pt} 0.97\\textwidth')].sort()).toEqual(['3084', '35']);
    const facts = 'Reduced Postgres query latency by 35% by adding covering indexes';
    expect(checkBody('\\section{X}\\begin{itemize}\\item Reduced query latency by 35\\% with indexes ' + 'x'.repeat(200) + '\\end{itemize}', facts)).toEqual([]);
    expect(checkBody('\\item Reduced latency by 60\\% ' + 'x'.repeat(200), facts)[0]).toMatch(/60/);
    expect(checkBody('\\textbf{oops ' + 'x'.repeat(200), facts)).toContain('unbalanced braces');
    expect(checkBody('\\usepackage{x} ' + 'x'.repeat(200), facts)).toContain('preamble commands in the body');
  });

  it('picks the resume that matches the posting', () => {
    const templates = [
      { id: 'sw', name: 'Software QA', text: swResume, isDefault: true },
      { id: 'hw', name: 'Hardware', text: flattenMain(project(), 'main.tex'), isDefault: false },
    ];
    expect(pickTemplate(templates, hwJob, ['FPGA', 'SystemVerilog'])!.id).toBe('hw');
    expect(pickTemplate(templates, { company: 'A', role: 'QA Automation Intern', jd_text: 'Selenium and Playwright regression tests for web dashboards' })!.id).toBe('sw');
  });

  it('retries once when Claude invents a number, then refuses to use it', async () => {
    const calls: string[] = [];
    const liar: ResumeModel = async (_s, u) => { calls.push(u); return { body: `\\section{Experience}\\begin{itemize}\\item Led a team of 99 engineers ${'x'.repeat(220)}\\end{itemize}`, changes: [] }; };
    await expect(aiTailor(project(), 'main.tex', hwJob, { model: liar })).rejects.toThrow(/99/);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatch(/PREVIOUS ANSWER HAD PROBLEMS: numbers not in your resumes or profile: 99/);
  });

  it('uses a facts-only rewrite: brings in a project from another resume, keeps the preamble', async () => {
    const other = { name: 'Software QA', text: swResume };
    let prompt = '';
    const model: ResumeModel = async (_s, u) => {
      prompt = u;
      const body = splitDocument(flattenMain(project(), 'main.tex')).body
        .replace('Organized weekly reading group meetings and wrote meeting notes for 12 members', 'Wrote Selenium smoke tests for a web app');
      return { body, changes: ['Swapped the reading group bullet for testing work'] };
    };
    const r = await aiTailor(project(), 'main.tex', hwJob, { model, otherResumes: [other] });
    expect(prompt).toContain('Another resume of theirs: Software QA');
    const main = r.files.get('main.tex')!.toString();
    expect(main).toContain('\\newcommand{\\resumeItem}');
    expect(main).toContain('Wrote Selenium smoke tests for a web app');
    expect(main).not.toContain('\\input{projects}');
    expect(r.changes).toEqual(['Swapped the reading group bullet for testing work']);
  });

  const chosen = (): ReadyTemplate => ({ id: 'hw', name: 'Hardware', main_file: 'main.tex', dir: 'x', files: project(), text: flattenMain(project(), 'main.tex'), isDefault: true });

  it('falls back to local tailoring, with a warning, when Claude fails', async () => {
    const broken: ResumeModel = async () => { throw new Error('rate limited'); };
    const t = await tailorForJob({ chosen: chosen(), others: [] }, hwJob, { model: broken, compile: onePage });
    expect(t.ai).toBe(false);
    expect(t.warnings[0]).toMatch(/Claude's version wasn't used \(rate limited\)/);
  });

  it('says what a key would add when there is none', async () => {
    const t = await tailorForJob({ chosen: chosen(), others: [] }, hwJob, { model: null, compile: onePage });
    expect(t.warnings[0]).toMatch(/ANTHROPIC_API_KEY/);
  });

  let hasPdflatex = false;
  try { execFileSync('pdflatex', ['--version'], { stdio: 'ignore' }); hasPdflatex = true; } catch { /* not installed */ }
  it.skipIf(!hasPdflatex)('compiles Claude\'s body with the template preamble to one page', async () => {
    process.env.LATEX_COMPILER = 'local';
    const model: ResumeModel = async () => ({ body: splitDocument(flattenMain(project(), 'main.tex')).body.replace('\\section{Projects}', '\\section{Hardware Projects}'), changes: ['Renamed Projects'] });
    const t = await tailorForJob({ chosen: chosen(), others: [] }, hwJob, { model });
    expect(t.ai).toBe(true);
    expect((await PDFDocument.load(t.pdf)).getPageCount()).toBe(1);
    expect(t.tex).toContain('\\section{Hardware Projects}');
  }, 120_000);
});
