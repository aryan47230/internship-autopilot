import { describe, expect, it } from 'vitest';
import { classifyRole } from '../packages/core/src/field.ts';
import { makeScorer } from '../apps/worker/src/rank.ts';

describe('ECE/CS role filter', () => {
  it.each([
    'Development Intern', 'Business Development Intern', 'Communications Intern', 'HR Intern', 'Marketing Intern',
    'Finance Intern', 'Product Management Intern', 'Sales Engineering Intern', 'Mechanical Engineering Intern', 'Summer 2027 Intern',
  ])('hides %s', (t) => expect(classifyRole(t).keep).toBe(false));
  it.each([
    ['RF Circuit Design Intern', 'rf'], ['Wireless Communications Engineer Intern', 'rf'], ['FPGA Engineering Intern', 'hardware'],
    ['DRAM Design Intern', 'hardware'], ['Embedded Firmware Intern', 'embedded'], ['Machine Learning Engineer Intern, Perception', 'ai'],
    ['Cybersecurity Intern', 'security'], ['Software Development Intern', 'swe'], ['Robotics Software Intern', 'robotics'],
  ])('keeps %s as %s', (t, f) => expect(classifyRole(t)).toEqual({ keep: true, field: f }));
});

describe('portfolio fit score', () => {
  const re = (s: string) => new RegExp(`\\b${s}\\b`, 'i');
  const fake: any = {
    data: { role_order: ['hw', 'embedded', 'ai', 'robotics', 'swe'], header: { skills: 'SystemVerilog Vivado Python' } },
    taxonomy: {},
    engine: {
      jdTerms: (text: string) => ({ terms: [
        { term: 'SystemVerilog', res: [re('systemverilog')], weight: 2 }, { term: 'Kubernetes', res: [re('kubernetes')], weight: 2 },
      ].filter((t) => t.res[0].test(text)) }),
    },
  };
  const score = makeScorer(fake);
  it('ranks a hardware role that uses your skills above a generic SWE role', () => {
    const hw = score({ role: 'FPGA Intern', jd_text: 'Write SystemVerilog' }).fit!;
    const swe = score({ role: 'Software Engineer Intern', jd_text: 'Run Kubernetes' }).fit!;
    expect(hw).toBeGreaterThan(swe);
  });
  it('hides out-of-field roles', () => expect(score({ role: 'Marketing Intern' })).toMatchObject({ hidden: 'not an ECE/CS role', fit: null }));
});
