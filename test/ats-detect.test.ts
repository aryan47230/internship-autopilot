import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import type { Profile } from '@autopilot/core';
import { chooseOption, detectForm, detectPlatform, findGreenhouseBoard, isUsLocation, makeReadOnly, mapFields, workAuthAnswer, type Field } from '../packages/ats/src/index.ts';
import example from '../profile.example.json' with { type: 'json' };

const profile = example as unknown as Profile;
const f1: Profile = { ...profile, work_authorization: { authorized_us: true, needs_sponsorship_now: false, needs_sponsorship_future: true } };
const field = (label: string, o: Partial<Field> = {}): Field =>
  ({ key: 'q', label, type: 'select', required: true, options: ['Yes', 'No'], section: 'question', selector: '#q', seenIn: 'both', ...o });
const mapOne = (f: Field, p = profile, location = 'Austin, TX') => mapFields({ fields: [f], profile: p, location, hasResume: true })[0];

describe('platform from URL', () => {
  it.each([
    ['https://job-boards.greenhouse.io/acme/jobs/123', 'greenhouse', 'acme', '123'],
    ['https://boards.greenhouse.io/embed/job_app?for=acme&token=123', 'greenhouse', 'acme', '123'],
    ['https://careers.acme.com/jobs?gh_jid=123', 'greenhouse', null, '123'],
    ['https://jobs.lever.co/acme/abc-1/apply', 'lever', 'acme', 'abc-1'],
    ['https://jobs.ashbyhq.com/acme/abc-1', 'ashby', 'acme', 'abc-1'],
    ['https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/NYC/Intern_R1', 'workday', 'acme', 'Intern_R1'],
    ['https://example.com/jobs/1', 'other', null, null],
  ])('%s', (url, platform, board, jobId) => expect(detectPlatform(url)).toMatchObject({ platform, board, jobId }));
  it('is not fooled by lookalike hosts, and rejects other schemes', () => {
    expect(detectPlatform('https://notgreenhouse.io/acme/jobs/1').platform).toBe('other');
    expect(() => detectPlatform('file:///etc/passwd')).toThrow(/http/);
  });
  it('finds the board on a company page', () => {
    expect(findGreenhouseBoard('<script src="https://boards.greenhouse.io/embed/job_board/js?for=acme"></script>')).toBe('acme');
    expect(findGreenhouseBoard('<p>Careers</p>')).toBeNull();
  });
});

describe('answers', () => {
  it('counts later sponsorship as a yes unless the question is only about today', () => {
    expect(workAuthAnswer('Will you, at any point, require employer sponsorship?', 'Austin, TX', f1)).toMatchObject({ value: 'Yes' });
    expect(workAuthAnswer('Do you require sponsorship?', 'Austin, TX', f1)).toHaveProperty('ask');
  });
  it('reads "authorized without sponsorship" as one question', () => {
    const q = 'Are you authorized to work in the US without sponsorship?';
    expect(workAuthAnswer(q, null, profile)).toMatchObject({ value: 'Yes' });
    expect(workAuthAnswer(q, null, f1)).toMatchObject({ value: 'No' });
  });
  it('never claims authorization outside the US', () => {
    const q = 'Are you legally authorized to work in the country where the job is located?';
    expect(mapOne(field(q), profile, 'Doha, Qatar').decision).toBe('needs_you');
    expect(mapOne(field(q), profile, 'Austin, TX')).toMatchObject({ decision: 'fill', value: 'Yes' });
  });
  it('treats mixed or Canadian locations as not US', () => {
    expect(isUsLocation('Foster City, CA / Boston, MA')).toBe(true);
    expect(isUsLocation('New York, NY; London')).toBe(false);
    expect(isUsLocation('Toronto, ON, CA')).toBe(false);
  });
  it('picks a choice only when one clearly matches', () => {
    expect(chooseOption(['Female', 'Male'], 'Male')).toBe('Male');
    expect(chooseOption(['Yes, now', 'Yes, later', 'No'], 'Yes')).toBeNull();
    expect(chooseOption(['Male', "I don't wish to answer"], 'Decline to self-identify')).toBe("I don't wish to answer");
  });
  it('leaves consents and unseen fields to the person', () => {
    expect(mapOne(field('I confirm my availability for Summer 2027')).decision).toBe('needs_you');
    expect(mapOne(field('School', { type: 'combobox', options: null, selector: null })).decision).toBe('needs_you');
    expect(mapOne(field('How do you pronounce your name?', { type: 'text', options: null, required: false })).why).toBe('no saved answer');
  });
});

const GREENHOUSE = `<form><label for="first_name">First Name*</label><input id="first_name" aria-required="true">
  <div role="group" aria-labelledby="up" aria-required="true"><div id="up">Resume/CV*</div><label for="resume">Attach</label><input id="resume" type="file" style="display:none"></div>
  <label id="q1l">Need sponsorship?</label><input id="question_1" role="combobox" aria-labelledby="q1l">
  <label for="school--0">School</label><input id="school--0" role="combobox"><button>Submit</button></form>
  <script>fetch('/track', { method: 'POST' }).catch(() => {})</script>`;
const SCHEMA = {
  title: 'SWE Intern', location: { name: 'Austin, TX' }, questions: [
    { label: 'First Name', required: true, fields: [{ name: 'first_name', type: 'input_text', values: [] }] },
    { label: 'Resume/CV', required: true, fields: [{ name: 'resume', type: 'input_file', values: [] }, { name: 'resume_text', type: 'textarea', values: [] }] },
    { label: 'Will you now or in the future require sponsorship?', required: true, fields: [{ name: 'question_1', type: 'multi_value_single_select', values: [{ label: 'Yes', value: 1 }, { label: 'No', value: 0 }] }] },
  ],
};
const template = JSON.stringify({ text: 'Internship', fields: [
  { type: 'multiple-choice', text: 'Are you authorized to work in the United States?', required: true, options: [{ text: 'Yes' }, { text: 'No' }] },
  { type: 'university', text: 'Which school do you attend?', required: true },
] }).replace(/"/g, '&quot;');
const LEVER = `<meta charset="utf-8"><div class="posting-header"><h2>SWE Intern</h2></div><form>
  <li class="application-question"><label><div class="application-label">Resume/CV ✱</div><input type="file" name="resume" required></label></li>
  <input type="hidden" name="cards[a1][baseTemplate]" value="${template}">
  <li class="application-question"><label><input type="radio" name="cards[a1][field0]" value="Yes">Yes</label><label><input type="radio" name="cards[a1][field0]" value="No">No</label></li>
  <li class="application-question"><input role="combobox" placeholder="Select a university or college"></li></form>`;

describe.runIf(existsSync(chromium.executablePath()))('detection in a real browser', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); }, 30_000);
  afterAll(() => browser?.close());

  async function detect(url: string, html: string, getJson: () => Promise<any>) {
    const ctx = await browser.newContext();
    const sent: string[] = [];
    await ctx.route('**/*', (r) => { sent.push(r.request().method()); return r.fulfill({ contentType: 'text/html', body: html }); });
    // Registered last, so it runs first; allowed requests fall through to the fixture above.
    const guard = await makeReadOnly({ route: (p: any, h: any) => ctx.route(p, (r) => h(Object.assign(Object.create(r), {
      request: () => r.request(), continue: () => r.fallback(), abort: () => r.abort() }))) } as any);
    const page = await ctx.newPage();
    const form = await detectForm(page, url, getJson);
    await page.waitForTimeout(200);
    await ctx.close();
    return { form, sent, blocked: guard.blocked, get: (key: string) => form.fields.find((f) => f.key === key) };
  }

  it('Greenhouse: schema wording and choices, page selectors, and nothing sent', async () => {
    const r = await detect('https://job-boards.greenhouse.io/acme/jobs/1', GREENHOUSE, async () => SCHEMA);
    expect(r.get('resume')).toMatchObject({ label: 'Resume/CV', required: true, selector: '#resume', seenIn: 'both' });
    expect(r.get('question_1')).toMatchObject({ options: ['Yes', 'No'], required: true });
    expect(r.get('school--0')).toMatchObject({ section: 'education', seenIn: 'page' });
    expect(r.sent).not.toContain('POST');
    expect(r.blocked).toEqual(['POST boards.greenhouse.io']);
  });
  it('Greenhouse: still labels the resume upload when the schema is down', async () => {
    const r = await detect('https://job-boards.greenhouse.io/acme/jobs/1', GREENHOUSE, async () => { throw new Error('503'); });
    expect(r.get('resume')).toMatchObject({ label: 'Resume/CV', required: true });
    expect(r.form.warnings[0]).toMatch(/503/);
  });
  it('Greenhouse on a company site: accepts a guessed board only when the job links back to that site', async () => {
    const job = (site: string) => async () => ({ ...SCHEMA, absolute_url: `https://${site}/jobs?gh_jid=1` });
    const r = await detect('https://careers.withacme.com/jobs?gh_jid=1', GREENHOUSE, job('careers.withacme.com'));
    expect(r.form.target.board).toBe('withacme');
    await expect(detect('https://careers.withacme.com/jobs?gh_jid=1', '<p>Careers</p>', job('other.com'))).rejects.toThrow(/board name/);
  }, 20_000);
  it('Lever: real question wording instead of cards[...] names', async () => {
    const r = await detect('https://jobs.lever.co/acme/1', LEVER, async () => ({}));
    expect(r.form.title).toBe('SWE Intern');
    expect(r.get('cards[a1][field0]')).toMatchObject({ label: 'Are you authorized to work in the United States?', type: 'radio', options: ['Yes', 'No'], required: true });
    expect(r.get('cards[a1][field1]')).toMatchObject({ label: 'Which school do you attend?', seenIn: 'both' });
    expect(r.get('resume')).toMatchObject({ label: 'Resume/CV', required: true });
  });
});
