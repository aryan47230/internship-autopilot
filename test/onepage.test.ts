import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Profile } from '@autopilot/core';
import { buildModel, fitResume, renderTex, tex } from '../apps/worker/src/packet/onepage.ts';

const profile = JSON.parse(readFileSync(new URL('./fixtures/hardware-profile.json', import.meta.url), 'utf8')) as Profile;
const fpga = { company: 'Acme', role: 'FPGA Engineering Intern', jd_text: 'FPGA design verification intern: SystemVerilog, timing closure, Vivado, Python golden models, I2C, UART' };

let hasLatex = false;
try { execFileSync('pdflatex', ['--version'], { stdio: 'ignore' }); hasLatex = true; } catch { /* not installed */ }
const pdflatex = async (t: string) => {
  const d = mkdtempSync(join(tmpdir(), 'onepage-'));
  writeFileSync(join(d, 'r.tex'), t);
  execFileSync('pdflatex', ['-interaction=nonstopmode', '-halt-on-error', 'r.tex'], { cwd: d, stdio: 'ignore', timeout: 60_000 });
  return readFileSync(join(d, 'r.pdf'));
};

describe('one-page LaTeX resume: content', () => {
  it('escapes LaTeX special characters', () => {
    expect(tex('R&D 100% $5 #1 a_b ~ ^ {x} \\')).toBe('R\\&D 100\\% \\$5 \\#1 a\\_b \\textasciitilde{} \\textasciicircum{} \\{x\\} \\textbackslash{}');
  });

  it('puts the most relevant project first and the most relevant bullet first', () => {
    const m = buildModel({ profile, job: fpga });
    expect(m.projects[0].name).toBe('FPGA Motion-Controlled Bowling');
    expect(m.projects.at(-1)!.name).toBe('Personal Website');
    // Skills the job names lead their group.
    expect(m.skills.find((s) => s.label === 'Digital Design')!.items.startsWith('SystemVerilog')).toBe(true);
  });

  it('uses only Profile text, with AI rewrites swapped in only for real bullets', () => {
    const real = profile.projects[0].bullets[2];
    const m = buildModel({ profile, job: fpga, rewrites: [{ original: real, tailored: 'Closed timing (rewritten)' }, { original: 'invented', tailored: 'Invented line' }] });
    const t = renderTex(m, new Set());
    expect(t).toContain('Closed timing (rewritten)');
    expect(t).not.toContain('Invented line');
    for (const b of profile.experience.flatMap((e) => e.bullets)) expect(t).toContain(tex(b));
  });

  it('never drops an entry\'s top bullet', () => {
    const m = buildModel({ profile, job: fpga });
    const top = m.experience.map((e) => e.bullets[0].id);
    expect(m.optional.map((u) => u.id)).not.toEqual(expect.arrayContaining([top[0]]));
  });
});

describe.runIf(hasLatex)('one-page LaTeX resume: fitting (real pdflatex)', () => {
  it('fills exactly one page with everything when it fits', async () => {
    const r = await fitResume({ profile, job: fpga }, pdflatex);
    expect(r.compiles).toBe(1);
    expect(r.dropped).toEqual([]);
    expect(r.fill).toBeGreaterThan(0.85);
    expect(r.fill).toBeLessThanOrEqual(1);
  }, 60_000);

  it('drops the least relevant lines when there is too much, and still fills the page', async () => {
    const big: Profile = structuredClone(profile);
    for (const e of big.experience) e.bullets.push(...e.bullets.map((b) => `${b} (repeat)`));
    big.projects.push(...big.projects.map((p) => ({ ...p, name: `${p.name} II` })));
    const r = await fitResume({ profile: big, job: fpga }, pdflatex);
    expect(r.dropped.length).toBeGreaterThan(0);
    expect(r.compiles).toBeLessThanOrEqual(3);
    expect(r.fill).toBeGreaterThan(0.9);
    expect(r.fill).toBeLessThanOrEqual(1);
    expect(r.tex).toContain('FPGA Motion-Controlled Bowling'); // the most relevant project survives
  }, 120_000);
});
