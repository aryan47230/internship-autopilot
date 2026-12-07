import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { buildLatexResume, pageCount } from '../apps/worker/src/packet/latex-resume.ts';

async function pdfWithPages(n: number) {
  const d = await PDFDocument.create();
  for (let i = 0; i < n; i++) d.addPage();
  return Buffer.from(await d.save());
}

// A stand-in for the portfolio's compiler/engine.mjs: resume with n units = "tex" of length n.
function fakeCompiler() {
  const units = Array.from({ length: 10 }, (_, i) => i);
  const engine = {
    jdTerms: (jd: string) => ({ reqs: [], terms: /fpga/i.test(jd) ? [{ term: 'FPGA', roles: ['hw'] }] : [] }),
    postingPlan: () => ({ plan: { units }, ctx: {}, role: 'hw', terms: [{ term: 'SystemVerilog' }] }),
    presetPlan: (_d: unknown, role: string) => ({ units, role }),
    presetCtx: () => ({}),
    buildResume: (_d: unknown, _p: unknown, n: number) => n,
    toTex: (n: number) => `units=${n}`,
    guessUnits: () => 4,
    fitUnits: async (p: { units: number[] }, start: number, compile: (k: number) => Promise<number>) => {
      let n = start; while (n < p.units.length && (await compile(n + 1)) === 1) n++; return { n };
    },
  };
  return { base: 'x', engine, data: { role_order: ['swe', 'hw'] }, taxonomy: {}, loadedAt: Date.now() };
}
// 7 units still fit on one page; 8 spill to two.
const compile = async (tex: string) => pdfWithPages(Number(tex.split('=')[1]) > 7 ? 2 : 1);

describe('LaTeX resume', () => {
  it('counts PDF pages', async () => { expect(await pageCount(await pdfWithPages(3))).toBe(3); });

  it('uses the job description when there is one and fills exactly one page', async () => {
    const r = await buildLatexResume(fakeCompiler(), { company: 'A', role: 'Intern', jd_text: 'x'.repeat(300) }, compile);
    expect(r.role).toBe('hw'); expect(r.units).toBe(7); expect(r.tex).toBe('units=7'); expect(r.matched).toEqual(['SystemVerilog']);
  });

  it('picks a preset from the title when there is no description', async () => {
    expect((await buildLatexResume(fakeCompiler(), { company: 'A', role: 'FPGA Intern' }, compile)).role).toBe('hw');
    expect((await buildLatexResume(fakeCompiler(), { company: 'A', role: 'Software Engineer Intern' }, compile)).role).toBe('swe');
  });
});
