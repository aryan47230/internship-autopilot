import { describe, expect, it } from 'vitest';
import { inMyFields, OTHER_FIELD } from '../apps/worker/src/poller/fields.ts';
import { judge, loadRules, rejudge } from '../apps/worker/src/poller/filter.ts';
import { openDb, saveJob } from '../packages/db/src/index.ts';

const FILL = 'You will join a friendly team for twelve weeks and present your work at the end of the summer to everyone. '.repeat(4);

describe('jobs in your fields', () => {
  it.each(['Software Engineer Intern', 'AI Intern', 'Machine Learning Engineer Intern', 'Robotics Intern', 'Intern, Robot Hardware', 'FPGA Engineer Intern', 'ASIC Design Verification Intern', 'Silicon Engineering Intern', 'RISC-V CPU Intern', 'SoC Intern',
    'Firmware Intern', 'QA Engineer Intern', 'Quality Assurance Intern', 'Data Science Intern', 'Data Engineer Intern', 'Data Analyst Intern', 'Medical Imaging Software Engineer Intern', 'AI Intern, IT Health Digital Solutions', 'Electronics Design Engineer Intern', 'Web Design/Development Intern', 'IT Intern', 'Information Technology Intern', 'Cybersecurity Intern', 'Security Engineer Intern', 'SOC Analyst Intern', 'Quantitative Research Intern', 'Quant Trader Intern'])('keeps %s', (t) => { expect(inMyFields(t)).toBe(true); });
  it.each(['CT Technologist Intern', 'Imaging Intern', 'Radiology Student', 'Nursing Intern', 'Mechanical Engineering Intern', 'Manufacturing Engineering Intern', 'Facilities Engineering Intern', 'GIS Technical Assistant Intern', 'Program Operations Intern, Global Security', 'Brand Protection & Security Intelligence Intern',
    'Procurement Analytics Intern', 'AI Creator Operations Intern', 'Data Center Technician Intern'])('drops %s', (t) => { expect(inMyFields(t, FILL)).toBe(false); });
  it('settles a vague title by its description, and waits when there is none', () => {
    expect(inMyFields('Engineering Intern')).toBeNull();
    expect(inMyFields('Engineering Intern', `${FILL} Build software engineering tools in Python with Git.`)).toBe(true);
    expect(inMyFields('Engineering Intern', `${FILL} Python is a plus. Inspect pumps and valves.`)).toBe(false);
    expect(inMyFields('Security Intern', `${FILL} Patrol the campus and check badges.`)).toBe(false);
    expect(inMyFields('Security Intern', `${FILL} Triage SIEM alerts, script in Python, tune firewalls.`)).toBe(true);
    expect(inMyFields('Electrical Engineering Intern', `${FILL} Lay out PCBs in Altium.`)).toBe(true);
    expect(inMyFields('Electrical Engineering Intern', `${FILL} Size cables for substations.`)).toBe(false);
  });
  it('leaves out quality assurance at food and drug plants', () => { expect(inMyFields('Quality Assurance Intern', `${FILL} Follow HACCP and food safety plans.`)).toBe(false); });
  it('hides them before an alert, and brings a job back if the rule changes its mind', async () => {
    const db = openDb(':memory:'), rules = loadRules(db);
    expect(judge({ role: 'CT Technologist Intern', location: 'Murfreesboro, TN' }, rules).hidden).toBe(OTHER_FIELD);
    const add = (role: string, hidden: string | null) => saveJob(db, { company: 'A', role, location: 'Austin, TX', apply_url: `https://a.example/${encodeURIComponent(role)}`, platform: 'other', source: 'github_intern', hidden_reason: hidden }).id;
    const imaging = add('Imaging Intern', null), chip = add('ASIC Intern', OTHER_FIELD), other = add('Software Intern', 'closed by you');
    await rejudge(db, rules);
    const why = (id: number) => (db.prepare('select hidden_reason h from jobs where id = ?').get(id) as { h: string | null }).h;
    expect([why(imaging), why(chip), why(other)]).toEqual([OTHER_FIELD, null, 'closed by you']);
  });
});
