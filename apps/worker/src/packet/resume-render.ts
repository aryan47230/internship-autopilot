/** Tailored resume PDF (spec 3.3): your Profile, with tailored bullets swapped in, rendered HTML → PDF. */
import type { Profile } from '@autopilot/core';
import type { Browser } from 'playwright';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function resumeHtml(p: Profile, tailored: { original: string; tailored: string }[] = []): string {
  const swap = new Map(tailored.map((t) => [t.original.trim(), t.tailored]));
  const b = (s: string) => `<li>${esc(swap.get(s.trim()) ?? s)}</li>`;
  const links = [p.email, p.phone, p.links.linkedin, p.links.github, p.links.portfolio].filter(Boolean).map((x) => esc(x!.replace(/^https?:\/\/(www\.)?/, ''))).join(' · ');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  @page { size: Letter; margin: 0.5in; }
  body { font: 10.5pt/1.3 "Helvetica Neue", Arial, sans-serif; color: #111; }
  h1 { font-size: 18pt; margin: 0; } .c { color: #444; margin: 2px 0 8px; }
  h2 { font-size: 11pt; text-transform: uppercase; letter-spacing: .05em; border-bottom: 1px solid #999; margin: 10px 0 4px; }
  .row { display: flex; justify-content: space-between; font-weight: 600; } .sub { font-style: italic; }
  ul { margin: 2px 0 6px 18px; padding: 0; } li { margin: 1px 0; }
  </style></head><body>
  <h1>${esc(`${p.name.preferred ?? p.name.first} ${p.name.last}`)}</h1><div class="c">${links}</div>
  <h2>Education</h2>${p.education.map((e) => `<div class="row"><span>${esc(e.school)}</span><span>${esc(`${e.grad_month} ${e.grad_year}`)}</span></div>
    <div class="sub">${esc(`${e.degree} in ${e.major}${e.minor ? `, minor in ${e.minor}` : ''}${e.gpa ? ` · GPA ${e.gpa}` : ''}`)}</div>
    ${e.coursework?.length ? `<div>Coursework: ${esc(e.coursework.join(', '))}</div>` : ''}`).join('')}
  ${p.experience.length ? `<h2>Experience</h2>${p.experience.map((x) => `<div class="row"><span>${esc(x.title)}, ${esc(x.org)}</span><span>${esc(`${x.start} – ${x.end}`)}</span></div><ul>${x.bullets.map(b).join('')}</ul>`).join('')}` : ''}
  ${p.projects.length ? `<h2>Projects</h2>${p.projects.map((x) => `<div class="row"><span>${esc(x.name)}${x.tech?.length ? ` <span class="sub">(${esc(x.tech.join(', '))})</span>` : ''}</span></div><ul>${x.bullets.map(b).join('')}</ul>`).join('')}` : ''}
  <h2>Skills</h2><div>${esc([...p.skills.languages, ...(p.skills.frameworks ?? []), ...(p.skills.tools ?? [])].join(', '))}</div>
  </body></html>`;
}

export async function renderResumePdf(browser: Browser, html: string): Promise<Buffer> {
  const page = await browser.newPage();
  try {
    await page.setContent(html, { waitUntil: 'load' });
    return await page.pdf({ format: 'Letter', printBackground: true });
  } finally {
    await page.close();
  }
}
