/**
 * npm run detect -- <job-url> [more urls] [--profile my-profile.json] [--json]
 * Lists each form's fields and what your profile would put in them. Reads only.
 */
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import type { Profile } from '@autopilot/core';
import { detectForm, makeReadOnly, mapFields } from './index.ts';

const args = process.argv.slice(2);
const at = args.indexOf('--profile');
const profilePath = at >= 0 ? args.splice(at, 2)[1] : 'profile.example.json';
const asJson = args.includes('--json');
const urls = args.filter((a) => !a.startsWith('--'));
if (!urls.length || !profilePath) { console.error('Usage: npm run detect -- <job-url> [--profile file.json] [--json]'); process.exit(2); }
const profile = JSON.parse(readFileSync(profilePath, 'utf8')) as Profile;

const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || undefined });
try {
  const results = await Promise.all(urls.map(async (url) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 1600 } });
    try {
      await makeReadOnly(ctx);
      const form = await detectForm(await ctx.newPage(), url);
      return { url, form, mapped: mapFields({ fields: form.fields, profile, location: form.location, hasResume: true }) };
    } catch (e: any) { return { url, error: String(e?.message ?? e).split('\n')[0] }; }
    finally { await ctx.close(); }
  }));
  if (asJson) console.log(JSON.stringify(results, null, 2));
  else for (const r of results) {
    if (!r.form) { console.log(`\n${r.url}\n  FAILED: ${r.error}`); continue; }
    const { form, mapped } = r;
    const count = (d: string) => mapped.filter((m) => m.decision === d).length;
    console.log(`\n${form.title ?? '(untitled)'} · ${form.location ?? 'location unknown'} · ${form.target.platform}/${form.target.board}`);
    console.log(`  ${mapped.length} fields: ${count('fill')} filled from profile, ${count('needs_you')} need you, ${count('leave_blank')} left blank · form ${form.fingerprint.slice(0, 8)}`);
    for (const m of mapped) {
      const mark = { fill: 'FILL ', needs_you: 'ASK  ', leave_blank: '  -  ' }[m.decision];
      console.log(`  ${mark}${m.field.required ? '*' : ' '} [${m.field.type}] ${m.field.label.slice(0, 80)}${m.value ? ` = ${m.value}` : ''}  (${m.why})`);
    }
    for (const w of form.warnings) console.log(`  WARNING: ${w}`);
  }
  if (results.some((r) => r.error)) process.exitCode = 1;
} finally { await browser.close(); }
