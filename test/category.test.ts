import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildCandidate, categoryAffinity, categoryInterestFrom, categoryMatch, jobCategory, type Profile } from '@autopilot/core';
import { parseSimplify } from '../apps/worker/src/ingest/simplify.ts';

const hw = JSON.parse(readFileSync(new URL('./fixtures/hardware-profile.json', import.meta.url), 'utf8')) as Profile;

describe('jobCategory', () => {
  it('reads the category from the title', () => {
    expect(jobCategory('FPGA Design Intern')).toBe('hardware');
    expect(jobCategory('Firmware Engineering Intern')).toBe('embedded');
    expect(jobCategory('Robotics Software Intern')).toBe('robotics');
    expect(jobCategory('Machine Learning Engineer Intern')).toBe('ai');
    expect(jobCategory('Software Engineer Intern')).toBe('swe');
    expect(jobCategory('Quantitative Developer Intern')).toBe('quant');
    expect(jobCategory('RF Engineering Intern')).toBe('rf');
    expect(jobCategory('Robotics & Physical AI Intern')).toBe('robotics');
    expect(jobCategory('Robotic Process Automation Intern')).toBe('swe');
    expect(jobCategory('Quantum Software Intern')).not.toBe('quant');
    expect(jobCategory('Valuation Product Controls Analyst Co-op Intern')).toBe('other');
    expect(jobCategory('Quantitative Analyst Intern - AI')).toBe('quant');
  });
  it("falls back to the list's own category for generic titles", () => {
    expect(jobCategory('Engineering Intern', 'Hardware')).toBe('hardware');
    expect(jobCategory('Engineering Intern', 'AI/ML/Data')).toBe('ai');
    expect(jobCategory('Engineering Intern', null)).toBe('other');
    expect(jobCategory('Validation Engineer Intern', 'Software')).toBe('swe');
    expect(jobCategory('Hardware Validation Engineer Intern', 'Software')).toBe('hardware');
  });
  it('tags every SimplifyJobs fixture row', () => {
    const listings = JSON.parse(readFileSync(new URL('./fixtures/simplify-listings.json', import.meta.url), 'utf8'));
    for (const r of parseSimplify(listings)) expect(jobCategory(r.role, r.category)).toBeTruthy();
  });
});

describe('categoryAffinity', () => {
  it('scores a hardware/embedded profile high on hardware and embedded, low on quant and security', () => {
    const a = categoryAffinity(buildCandidate(hw));
    expect(Math.max(...Object.values(a))).toBe(100);
    for (const c of ['hardware', 'embedded'] as const) {
      expect(a[c]).toBeGreaterThan(a.quant);
      expect(a[c]).toBeGreaterThan(a.security);
      expect(a[c]).toBeGreaterThan(a.rf);
    }
  });
  it('blends profile and interest; hardware beats software by default for this profile', () => {
    const a = categoryAffinity(buildCandidate(hw));
    const i = categoryInterestFrom(undefined);
    expect(categoryMatch(a, i, 'hardware')).toBeGreaterThan(categoryMatch(a, i, 'swe'));
    expect(categoryInterestFrom({ swe: '100', quant: 'x', ai: 250 })).toMatchObject({ swe: 100, quant: 30, ai: 100 });
  });
  it('is neutral with an empty profile', () => {
    const a = categoryAffinity(buildCandidate(null));
    expect(a.hardware).toBe(50);
  });
});
