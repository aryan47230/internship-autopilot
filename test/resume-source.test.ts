import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Profile } from '@autopilot/core';
import { keywordAudit, packetResume } from '../apps/worker/src/packet/resume-source.ts';

const profile = {
  name: { first: 'Ada', last: 'Lovelace' }, email: 'ada@example.com', phone: '555-0100',
  links: { github: 'https://github.com/ada_l' },
  education: [{ school: 'UIUC', degree: 'B.S.', major: 'Computer Engineering', grad_month: 'May', grad_year: 2028 }],
  experience: [{ org: 'R&D Lab', title: 'Intern', start: 'Jun 2026', end: 'Aug 2026', bullets: ['Cut test time 50% with Python & Playwright', 'Wrote 100% of the C_test harness'] }],
  projects: [{ name: 'FPGA bowling', tech: ['SystemVerilog'], bullets: ['Closed timing at $100 MHz'] }],
  skills: { languages: ['Python', 'C++', 'SystemVerilog'], tools: ['Git'] },
} as unknown as Profile;

describe('Overleaf .tex export', () => {
  const tex = packetResume(profile, [{ original: 'Closed timing at $100 MHz', tailored: 'Closed timing at 100 MHz on a Spartan-7 #1' }]);
  it('emits real LaTeX commands (not swallowed JS escapes)', () => {
    expect(tex).toContain('{\\LARGE\\scshape Ada Lovelace}\\par');
    expect(tex).toContain('\\end{center}');
    expect(tex).toContain('\\section{Education}');
    expect(tex).not.toMatch(/(^|[^\\])(LARGEscshape|end\{center\}|section\{Education\})/m);
  });
  it('escapes LaTeX specials and applies rewrites', () => {
    expect(tex).toContain('R\\&D Lab');
    expect(tex).toContain('50\\% with Python \\& Playwright');
    expect(tex).toContain('C\\_test');
    expect(tex).toContain('github.com/ada\\_l');
    expect(tex).toContain('Spartan-7 \\#1');
    expect(tex).not.toContain('$100');
  });
  // Needs pdflatex plus the newtx fonts (on Overleaf and MiKTeX by default).
  const pdflatex = (() => { try { return execFileSync('kpsewhich', ['newtxtext.sty']).toString().trim().length > 0; } catch { return false; } })();
  it.runIf(pdflatex)('compiles with pdflatex', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tex-'));
    writeFileSync(join(dir, 'r.tex'), tex);
    execFileSync('pdflatex', ['-interaction=nonstopmode', '-halt-on-error', 'r.tex'], { cwd: dir, stdio: 'ignore' });
    expect(existsSync(join(dir, 'r.pdf'))).toBe(true);
  });
});

describe('keyword audit', () => {
  const jd = 'You will write Python and Java test cases, use Playwright, CI/CD, and SystemVerilog. Rust is a plus.';
  it('marks each JD term as present, profile only, or verify', () => {
    const audit = Object.fromEntries(keywordAudit(jd, profile, []).map((x) => [x.term, x.status]));
    expect(audit).toMatchObject({ Python: 'present', Playwright: 'present', SystemVerilog: 'present', Java: 'verify', 'CI/CD': 'verify', 'test cases': 'verify' });
    expect(audit).not.toHaveProperty('Rust');
  });
  it('checks the actual resume text when given (LaTeX compiler)', () => {
    const audit = Object.fromEntries(keywordAudit(jd, profile, [], { resumeText: '\\textbf{Python} only', extraTerms: ['Rust'] }).map((x) => [x.term, x.status]));
    expect(audit.Python).toBe('present');
    expect(audit.SystemVerilog).toBe('profile only');
    expect(audit.Rust).toBe('verify');
  });
});
