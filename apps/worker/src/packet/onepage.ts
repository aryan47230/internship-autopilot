/**
 * Built-in one-page LaTeX resume, used when your portfolio doesn't serve its own resume compiler.
 *
 * Goal: exactly one page, as full as possible, with clean spacing.
 *  1. Every line comes from your Profile (or an AI rewrite of one of your own bullets). Nothing is invented.
 *  2. Bullets and projects are ranked by how well they match the job. The least relevant go first when space runs out.
 *  3. Each compile measures, inside TeX, the natural height of the resume at several font sizes and
 *     picks the largest size that fits. If none fits, it reports how far over it is and the height
 *     of every optional line, so the next try drops just enough (usually 1-2 compiles in total).
 *  4. The body is set in a box exactly one page tall whose gaps between sections, entries and
 *     bullets can stretch, so the last few points of white space are spread evenly instead of
 *     pooling at the bottom.
 */
import { PDFDocument, PDFName, PDFString, PDFHexString, PDFDict } from 'pdf-lib';
import type { Profile } from '@autopilot/core';

export const FONT_SIZES = [11, 10.5, 10] as const;
const MARGIN_IN = 0.5;
const MAX_COMPILES = 5;

const TEX_ESC: Record<string, string> = {
  '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '&': '\\&', '%': '\\%', '$': '\\$', '#': '\\#',
  '_': '\\_', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', '<': '\\textless{}', '>': '\\textgreater{}',
};
export const tex = (s: string | undefined | null) => String(s ?? '')
  .replace(/[\\{}&%$#_~^<>]/g, (c) => TEX_ESC[c]).replace(/[\r\n]+/g, ' ')
  .replace(/[–—]/g, (c) => (c === '–' ? '--' : '---')).replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
  .replace(/•/g, '\\textbullet{}');

const STOP = new Set('the and for with from that this into over using used use our are was were will your you their they have has had able work team role about such other more than also across within including strong experience knowledge ability skills intern internship summer students student year years etc per via one two all any new'.split(' '));

/** Lower-case word and phrase set used to score lines against a job. */
export function termsOf(text: string, vocab: string[] = []): Set<string> {
  const t = text.toLowerCase();
  const out = new Set<string>();
  for (const w of t.match(/[a-z0-9][a-z0-9+#./-]*[a-z0-9+#]|[a-z0-9]/g) ?? []) if (w.length > 2 && !STOP.has(w)) out.add(w);
  for (const v of vocab) if (v && new RegExp(`(^|[^a-z0-9])${v.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(t)) out.add(`#${v.toLowerCase()}`);
  return out;
}

/** Relevance of one line to the job: shared skills count 3, shared words 1. */
export function score(line: string, job: Set<string>, vocab: string[]): number {
  let s = 0;
  for (const t of termsOf(line, vocab)) if (job.has(t)) s += t.startsWith('#') ? 3 : 1;
  return s;
}

export interface OnePageInput {
  profile: Profile;
  job: { company: string; role: string; jd_text?: string | null };
  /** AI rewrites of your own bullets ({original, tailored}); originals not in Profile are ignored. */
  rewrites?: { original: string; tailored: string }[];
}

/** One optional line or block that can be dropped to save space. Lower rank = dropped first. */
interface Unit { id: string; rank: number }

interface Model {
  name: string; contact: string[];
  education: { school: string; place: string; degree: string; dates: string; coursework?: { id: string; text: string } }[];
  experience: { org: string; place: string; title: string; dates: string; bullets: { id: string; text: string }[] }[];
  projects: { id: string; name: string; tech: string; link?: string; bullets: { id: string; text: string }[] }[];
  skills: { label: string; items: string }[];
  optional: Unit[];
}

const strip = (u?: string) => (u ?? '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');

/** Ranks everything against the job and decides what's optional. Pure; no TeX involved. */
export function buildModel({ profile: p, job, rewrites = [] }: OnePageInput): Model {
  const vocab = [...p.skills.languages, ...(p.skills.frameworks ?? []), ...(p.skills.tools ?? []),
    ...(p.skills.groups ?? []).flatMap((g) => g.items)];
  const jobTerms = termsOf(`${job.role} ${job.role} ${job.jd_text ?? ''}`, vocab);
  const swap = new Map(rewrites.map((r) => [r.original.trim(), r.tailored]));
  const real = (b: string) => swap.get(b.trim()) ?? b;
  const optional: Unit[] = [];

  const education = p.education.map((e, i) => ({
    school: e.school, place: e.location ?? '',
    degree: `${e.degree} ${e.major}${e.minor ? `, Minor in ${e.minor}` : ''}${e.gpa ? ` | GPA ${e.gpa}` : ''}`,
    dates: `${e.start ? `${e.start} -- ` : ''}${e.grad_month} ${e.grad_year}`,
    coursework: e.coursework?.length ? { id: `cw${i}`, text: e.coursework.join(', ') } : undefined,
  }));
  education.forEach((e) => e.coursework && optional.push({ id: e.coursework.id, rank: 1.5 }));

  const experience = p.experience.map((x, i) => {
    const bullets = x.bullets.map((b, j) => ({ id: `e${i}b${j}`, text: real(b), s: score(real(b), jobTerms, vocab) }));
    // Within an entry, most relevant first; the top bullet always stays.
    bullets.sort((a, b) => b.s - a.s);
    bullets.slice(1).forEach((b, k) => optional.push({ id: b.id, rank: b.s - k * 0.01 }));
    return { org: x.org, place: x.location ?? '', title: x.title, dates: `${x.start} -- ${x.end}`, bullets };
  });

  const projects = p.projects.map((x, i) => {
    const bullets = x.bullets.map((b, j) => ({ id: `p${i}b${j}`, text: real(b), s: score(real(b), jobTerms, vocab) }));
    const tech = (x.tech ?? []).join(', ');
    const s = score(`${x.name} ${tech}`, jobTerms, vocab) + bullets.reduce((a, b) => a + b.s, 0);
    bullets.sort((a, b) => b.s - a.s);
    bullets.slice(1).forEach((b, k) => optional.push({ id: b.id, rank: b.s - k * 0.01 }));
    // A whole project goes only after its extra bullets are gone (rank just above its best bullet's).
    optional.push({ id: `p${i}`, rank: (bullets[0]?.s ?? 0) + 0.5 + s * 0.01 });
    return { id: `p${i}`, name: x.name, tech, link: x.link, bullets, s };
  }).sort((a, b) => b.s - a.s);

  const groups: { label: string; items: string[] }[] = p.skills.groups?.length
    ? p.skills.groups
    : [{ label: 'Languages', items: p.skills.languages }, { label: 'Frameworks', items: p.skills.frameworks ?? [] },
       { label: 'Tools', items: p.skills.tools ?? [] }].filter((g) => g.items.length);
  // Skills the job asks for come first in each group.
  const skills = groups.map((g) => ({
    label: g.label,
    items: [...g.items].sort((a, b) => Number(jobTerms.has(`#${b.toLowerCase()}`)) - Number(jobTerms.has(`#${a.toLowerCase()}`))).join(', '),
  }));

  const contact = [p.phone, p.email, strip(p.links.linkedin), strip(p.links.github), strip(p.links.portfolio)]
    .filter((x): x is string => Boolean(x));
  return { name: `${p.name.preferred ?? p.name.first} ${p.name.last}`, contact, education, experience, projects, skills, optional };
}

/** Renders the TeX for one attempt. `drop`: optional unit ids left out this time. */
export function renderTex(m: Model, drop: Set<string>, note = ''): string {
  const on = (id: string) => !drop.has(id);
  const L: string[] = [];
  const bullets = (bs: { id: string; text: string }[]) => {
    const kept = bs.filter((b) => on(b.id));
    if (!kept.length) return;
    L.push('\\begin{rbullets}', ...kept.map((b) => `\\ritem{${b.id}}{${tex(b.text)}}`), '\\end{rbullets}');
  };
  L.push(`\\rheader{${tex(m.name)}}{${m.contact.map(tex).join(' \\enspace|\\enspace ')}}`);
  L.push('\\rsection{Education}');
  m.education.forEach((e, i) => {
    if (i) L.push('\\rentrygap');
    L.push(`\\rentry{${tex(e.school)}}{${tex(e.place)}}{${tex(e.degree)}}{${tex(e.dates)}}`);
    if (e.coursework && on(e.coursework.id)) L.push(`\\rline{${e.coursework.id}}{\\textbf{Coursework:} ${tex(e.coursework.text)}}`);
  });
  if (m.experience.length) {
    L.push('\\rsection{Experience}');
    m.experience.forEach((x, i) => {
      if (i) L.push('\\rentrygap');
      L.push(`\\rentry{${tex(x.org)}}{${tex(x.place)}}{${tex(x.title)}}{${tex(x.dates)}}`);
      bullets(x.bullets);
    });
  }
  const projects = m.projects.filter((x) => on(x.id));
  if (projects.length) {
    L.push('\\rsection{Projects}');
    projects.forEach((x, i) => {
      if (i) L.push('\\rentrygap');
      L.push(`\\rproject{${tex(x.name)}}{${tex(x.tech)}}`);
      bullets(x.bullets);
    });
  }
  if (m.skills.length) {
    L.push('\\rsection{Technical Skills}', '\\begin{rskills}');
    L.push(...m.skills.map((s) => `\\rskill{${tex(s.label)}}{${tex(s.items)}}`), '\\end{rskills}');
  }
  const ids = m.optional.map((u) => u.id).filter(on);
  return PREAMBLE.replace('%NOTE%', tex(note))
    + `\\newcommand\\ResumeBody{%\n${L.join('\n')}\n}\n`
    + `\\def\\OptionalIds{${ids.join(',')}}\n`
    + FIT;
}

const SMALLEST = FONT_SIZES[FONT_SIZES.length - 1];
const sizeMacros = FONT_SIZES.map((s) => {
  const f = (x: number) => +(x).toFixed(2);
  return `\\expandafter\\def\\csname rset${s}\\endcsname{\\fontsize{${s}}{${f(s * 1.2)}}\\selectfont`
    + `\\def\\rsecfont{\\fontsize{${f(s * 1.2)}}{${f(s * 1.44)}}\\selectfont}\\def\\rsmall{\\fontsize{${f(s * 0.92)}}{${f(s * 1.1)}}\\selectfont}}`;
}).join('\n');

const PREAMBLE = String.raw`% %NOTE%
% Built by Internship Autopilot. Compiles as-is on Overleaf (pdfLaTeX).
\documentclass[letterpaper]{article}
\usepackage[letterpaper,margin=${MARGIN_IN}in]{geometry}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage{enumitem}
\usepackage[hidelinks]{hyperref}
\input{glyphtounicode}
\pdfgentounicode=1
\pagestyle{empty}
\setlength{\parindent}{0pt}
\setlength{\parskip}{0pt}
\raggedright
% Gaps that may stretch: the page-tall box at the end spreads leftover space over these.
\newskip\rsecbefore \rsecbefore=5pt plus 8pt
\newskip\rsecafter  \rsecafter=3pt plus 3pt
\newskip\rentryskip \rentryskip=3pt plus 4pt
\newskip\ritemskip  \ritemskip=0.5pt plus 1.5pt
${sizeMacros}
\def\rsetsize#1{\def\rsize{#1}\csname rset#1\endcsname}
\newcommand\rheader[2]{{\centering{\fontsize{20}{24}\selectfont\bfseries #1}\par\vspace{2pt}{\rsmall #2}\par}\vspace{1pt plus 2pt}}
\newcommand\rsection[1]{\par\vspace{\rsecbefore}{\rsecfont\scshape #1}\par\nointerlineskip\vspace{1pt}\hrule height .4pt\vspace{\rsecafter}}
\newcommand\rentry[4]{\textbf{#1}\hfill #2\par\textit{#3}\hfill\textit{#4}\par}
\newcommand\rproject[2]{\textbf{#1}\ifx&#2&\else\ \textbar\ \textit{#2}\fi\par}
\newcommand\rentrygap{\par\vspace{\rentryskip}}
\newcommand\rline[2]{{\leftskip=1em #2\par}}
\newenvironment{rbullets}{\begin{itemize}[leftmargin=1.5em,label=\textbullet,topsep=1pt,partopsep=0pt,parsep=0pt,itemsep=\ritemskip]}{\end{itemize}}
\newcommand\ritem[2]{\item #2}
\newenvironment{rskills}{\par}{\par}
\newcommand\rskill[2]{{\hangindent=1em\hangafter=1\textbf{#1:} #2\par}}
`;

const measureChain = (i = 0): string => i >= FONT_SIZES.length
  ? '\\def\\rchosen{none}'
  : `\\rmeasure{${FONT_SIZES[i]}}\\ifdim\\rnat>\\textheight ${measureChain(i + 1)}\\else\\def\\rchosen{${FONT_SIZES[i]}}\\fi`;

// Measurement + output. Writes the result into the PDF's info dictionary (read back by readFit):
//   /AutopilotFit (size=10.5;natural=702.3pt;page=720.0pt)    or (size=none;over=31.2pt;...)
//   /AutopilotUnits (cw0=12.0pt,e0b2=24.1pt,...)   heights of optional lines at the smallest size
const FIT = String.raw`\newbox\rbox \newdimen\rnat \newdimen\rtmp
\def\rmeasure#1{\setbox\rbox=\vbox{\hsize=\textwidth\linewidth=\textwidth\rsetsize{#1}\ResumeBody}\rnat=\ht\rbox\advance\rnat by \dp\rbox}
\def\rnone{none}
\begin{document}
${measureChain()}
\edef\rpage{\the\textheight}
\gdef\runits{}
\ifx\rchosen\rnone
  \rtmp=\rnat\advance\rtmp by -\textheight
  \edef\rfitinfo{size=none;over=\the\rtmp;natural=\the\rnat;page=\rpage}
  % Height of each optional line at the smallest size, so the next attempt drops just enough.
  \begingroup
  \renewenvironment{rbullets}{}{}
  \def\ritem#1#2{\setbox\rbox=\vbox{\hsize=\dimexpr\textwidth-1.5em\relax\rsetsize{${SMALLEST}}#2\par}\rtmp=\ht\rbox\advance\rtmp by\dp\rbox\advance\rtmp by 1pt\xdef\runits{\runits#1=\the\rtmp,}}
  \def\rline#1#2{\setbox\rbox=\vbox{\hsize=\dimexpr\textwidth-1em\relax\rsetsize{${SMALLEST}}#2\par}\rtmp=\ht\rbox\advance\rtmp by\dp\rbox\xdef\runits{\runits#1=\the\rtmp,}}
  \setbox\rbox=\vbox{\hsize=\textwidth\linewidth=\textwidth\rsetsize{${SMALLEST}}\ResumeBody}
  \endgroup
  \def\rchosen{${SMALLEST}}
\else
  \edef\rfitinfo{size=\rchosen;natural=\the\rnat;page=\rpage}
\fi
\pdfinfo{/AutopilotFit (\rfitinfo) /AutopilotUnits (\runits)}
\vbox to\textheight{\hsize=\textwidth\linewidth=\textwidth\rsetsize{\rchosen}\ResumeBody}
\end{document}
`;

export interface FitInfo { size: number | null; natural: number; page: number; over?: number; units: Record<string, number> }

/** Reads the measurement TeX wrote into the PDF info dictionary. */
export async function readFit(pdf: Uint8Array): Promise<FitInfo & { pages: number }> {
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false });
  const info = doc.context.lookup(doc.context.trailerInfo.Info) as PDFDict | undefined;
  const get = (k: string) => {
    const v = info?.get(PDFName.of(k));
    return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : '';
  };
  const kv = Object.fromEntries(get('AutopilotFit').split(';').filter(Boolean).map((x) => x.split('=') as [string, string]));
  if (!kv.page) throw new Error('compiled resume has no fit measurement (was it built from this template?)');
  const pt = (s?: string) => (s ? parseFloat(s) : 0);
  const units = Object.fromEntries(get('AutopilotUnits').split(',').filter(Boolean)
    .map((x) => x.split('=')).map(([k, v]) => [k, pt(v)]));
  return { size: kv.size === 'none' ? null : Number(kv.size), natural: pt(kv.natural), page: pt(kv.page), over: kv.over ? pt(kv.over) : undefined, units, pages: doc.getPageCount() };
}

export interface OnePageResume {
  tex: string; pdf: Buffer; fontSize: number; fill: number; dropped: string[]; compiles: number; warnings: string[];
}

/**
 * Builds the resume and fits it to exactly one page.
 * `compile` turns TeX into a PDF (online LaTeX service or local pdflatex).
 */
export async function fitResume(input: OnePageInput, compile: (tex: string) => Promise<Buffer>): Promise<OnePageResume> {
  const m = buildModel(input);
  const note = `Tailored to ${input.job.company}: ${input.job.role}`;
  const byRank = [...m.optional].sort((a, b) => a.rank - b.rank);
  const drop = new Set<string>();
  const warnings: string[] = [];
  for (let n = 1; n <= MAX_COMPILES; n++) {
    const t = renderTex(m, drop, note);
    const pdf = await compile(t);
    const fit = await readFit(pdf);
    if (fit.size != null && fit.pages === 1) {
      const fill = fit.natural / fit.page;
      if (fill < 0.85 && fit.size === FONT_SIZES[0])
        warnings.push(`Your profile fills only ${Math.round(fill * 100)}% of the page at ${fit.size}pt. Add bullets or projects to your Profile for a fuller page.`);
      return { tex: t, pdf, fontSize: fit.size, fill, dropped: [...drop], compiles: n, warnings };
    }
    // Too long even at the smallest size: drop the least relevant lines until the overflow is covered.
    let need = (fit.over ?? fit.natural - fit.page) + 1;
    const before = drop.size;
    for (const u of byRank) {
      if (need <= 0) break;
      if (drop.has(u.id)) continue;
      // Dropping a project removes all its bullets and header too; estimate with its bullets' sizes + one line.
      const h = fit.units[u.id] ?? (u.id.startsWith('p') && !u.id.includes('b')
        ? Object.entries(fit.units).filter(([k]) => k.startsWith(`${u.id}b`)).reduce((a, [, v]) => a + v, 0) + 14
        : 12);
      drop.add(u.id);
      need -= h;
    }
    if (drop.size === before) throw new Error('Resume does not fit on one page even with every optional line removed. Shorten your experience bullets.');
  }
  throw new Error(`Resume did not fit one page within ${MAX_COMPILES} compiles`);
}
