import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bankFacts, loadResumeBank, skillsProblems, type ResumeBank } from '../apps/worker/src/templates/resume-bank.ts';
import { checkBody, resumePrompt } from '../apps/worker/src/templates/ai-tailor.ts';
import type { Files } from '../apps/worker/src/templates/project.ts';

const bank: ResumeBank = { entries: [
  { id: 'audio', name: 'Illini EV Concept: Embedded Software Engineer', notes: ['Board is STM32WL55, not WLJ55.'], claims: [
    { best: 'Bring up a PDM-to-PCM audio pipeline on STM32F446RE with an MP34DT06J MEMS mic', n_resumes: 6, tools: ['STM32F446RE', 'PDM'] },
    { best: 'Cross-compiled Codec2 with CMake, compressing 128 kbps voice to under 5 kbps', n_resumes: 9 },
  ] },
  { id: 'web', name: 'CS 124 Honors: Web Developer', claims: [
    { best: 'Built a QR check-in system in Next.js and Supabase for 150+ students', n_resumes: 12 },
  ] },
  { id: 'unassigned', name: 'Unassigned', claims: [{ best: 'Audio pipeline bullet that was never sorted into a role 77 times', n_resumes: 1 }] },
] };
const hwJob = { company: 'HP IQ', role: 'Electrical Engineering Intern', jd_text: 'Experience with audio, digital buses or sensors. Embedded systems, STM32, PCM audio.' };

describe('master resume bank', () => {
  it('keeps claims that match the posting, grouped by role, with notes', () => {
    const facts = bankFacts(bank, hwJob);
    expect(facts).toContain('Illini EV Concept: Embedded Software Engineer');
    expect(facts).toContain('MP34DT06J');
    expect(facts).toContain('Note: Board is STM32WL55');
    expect(facts).not.toContain('QR check-in');
    expect(facts).not.toContain('never sorted');
  });

  it('respects the size limit and handles a missing bank', () => {
    expect(bankFacts(bank, hwJob, 120).length).toBeLessThanOrEqual(120);
    expect(bankFacts(null, hwJob)).toBe('');
    expect(loadResumeBank(join(tmpdir(), 'no-such-bank.json'))).toBeNull();
    const dir = mkdtempSync(join(tmpdir(), 'bank-'));
    writeFileSync(join(dir, 'b.json'), JSON.stringify(bank));
    writeFileSync(join(dir, 'bad.json'), '{"not":"a bank"}');
    expect(loadResumeBank(join(dir, 'b.json'))?.entries).toHaveLength(3);
    expect(loadResumeBank(join(dir, 'bad.json'))).toBeNull();
  });

  it('lets numbers from bank claims through the fact check', () => {
    const template: Files = new Map([['main.tex', Buffer.from(String.raw`\documentclass{article}\begin{document}
\section{Experience}\begin{itemize}\item Built an audio pipeline on STM32 hardware for the driver radio\end{itemize}
\end{document}`)]]);
    const body = String.raw`\section{Experience}\begin{itemize}\item Cross-compiled Codec2 with CMake, compressing 128 kbps voice to under 5 kbps for the driver radio on STM32 hardware\end{itemize}`;
    const without = resumePrompt(template, 'main.tex', hwJob);
    const withBank = resumePrompt(template, 'main.tex', hwJob, { bank: bankFacts(bank, hwJob) });
    expect(checkBody(body, without.facts).join(' ')).toMatch(/numbers not in your resumes/);
    expect(checkBody(body, withBank.facts).join(' ')).not.toMatch(/numbers not in your resumes/);
    expect(withBank.user).toContain('MASTER RESUME BANK');
    expect(without.user).not.toContain('MASTER RESUME BANK');
  });
});

describe('Skills section rules', () => {
  const body = (skills: string) => String.raw`\section{Experience}\begin{itemize}
\item Wrote Python test scripts over Modbus RTU and debugged SPI and I2C buses on STM32 boards
\end{itemize}
\section{Skills}
\begin{tabular}{ll}\textbf{Languages} & ${skills} \\ \end{tabular}`;

  it('accepts technologies that the bullets use', () => {
    expect(skillsProblems(body('Python, STM32, SPI, I2C, Modbus RTU'))).toEqual([]);
  });

  it('flags concepts and items no bullet mentions', () => {
    const p = skillsProblems(body('Python, test procedures, debugging, LabVIEW, Altium'));
    expect(p.join(' ')).toMatch(/not concepts or activities: test procedures, debugging/);
    expect(p.join(' ')).toMatch(/no bullet mentions.*LabVIEW, Altium/);
  });

  it('reads a tabularx Skills block with nested column specs', () => {
    const real = String.raw`\section{Experience}\begin{itemize}\item Debugged SPI and I2C in Embedded C on STM32 boards with a Keysight oscilloscope\end{itemize}
\section{Skills}
\noindent\hspace*{\entryindent}%
\begin{tabularx}{\entrywidth}{@{}l@{\hspace{0.12in}}>{\raggedright\arraybackslash}X@{}}
  \textbf{Languages} & Embedded C \\
  \textbf{Embedded \& Buses} & STM32, SPI, I2C \\
  \textbf{Lab Equipment} & Keysight oscilloscope \\
\end{tabularx}\par`;
    expect(skillsProblems(real)).toEqual([]);
    expect(skillsProblems(real.replace('Keysight oscilloscope \\\\', 'Keysight oscilloscope, calibration, LabVIEW \\\\')).join(' '))
      .toMatch(/calibration.*LabVIEW/);
  });

  it('ignores resumes without a Skills section', () => {
    expect(skillsProblems(String.raw`\section{Experience}\begin{itemize}\item Did things\end{itemize}`)).toEqual([]);
  });
});
