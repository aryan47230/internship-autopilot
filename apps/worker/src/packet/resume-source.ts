import type { Profile } from '@autopilot/core';

type Rewrite = { original: string; tailored: string };

const texMap: Record<string, string> = {
  '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '&': '\\&',
  '%': '\\%', '$': '\\$', '#': '\\#', '_': '\\_', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}',
};
const escapeTex = (value: string) => value.replace(/[\\{}&%$#_~^]/g, c => texMap[c]).replace(/[\r\n]+/g, ' ');

export function packetResume(profile: Profile, rewrites: Rewrite[]) {
  const swaps = new Map(rewrites.map(x => [x.original.trim(), x.tailored]));
  const e = escapeTex;
  const bullets = (values: string[]) => values.length
    ? ['\\begin{itemize}', ...values.map(x => '\\item ' + e(swaps.get(x.trim()) ?? x)), '\\end{itemize}'].join('\n')
    : '';
  const education = profile.education.map(x =>
    '\\textbf{' + e(x.school) + '}\\hfill ' + e(x.grad_month + ' ' + x.grad_year) +
    '\\par ' + e(x.degree + ' in ' + x.major + (x.minor ? ', Minor in ' + x.minor : '')) + '\\par');
  const experience = profile.experience.map(x =>
    '\\textbf{' + e(x.org) + '}\\hfill ' + e(x.location ?? '') + '\\par\\textit{' +
    e(x.title) + '}\\hfill ' + e(x.start + ' – ' + x.end) + '\\par\n' + bullets(x.bullets));
  const projects = profile.projects.map(x =>
    '\\textbf{' + e(x.name) + '} ' + e(x.tech?.join(', ') ?? '') + '\\par\n' + bullets(x.bullets));
  const skills = [...profile.skills.languages, ...profile.skills.frameworks ?? [], ...profile.skills.tools ?? []];
  const contact = [profile.email, profile.phone, profile.links.github, profile.links.linkedin, profile.links.portfolio]
    .filter((x): x is string => Boolean(x)).map(e).join(' \\textperiodcentered\\ ');
  return [String.raw`\documentclass[letterpaper,11pt]{article}
\usepackage[margin=0.55in]{geometry}
\usepackage[T1]{fontenc}
\usepackage{newtxtext,enumitem,titlesec}
\input{glyphtounicode}
\pdfgentounicode=1
\pagestyle{empty}
\setlength{\parindent}{0pt}
\raggedright
\setlist[itemize]{leftmargin=*,nosep}
\titleformat{\section}{\normalfont\normalsize\scshape}{}{0pt}{}[\titlerule]
\titlespacing*{\section}{0pt}{6pt}{3pt}
\begin{document}
\begin{center}`,
    '{\\LARGE\\scshape ' + e((profile.name.preferred ?? profile.name.first) + ' ' + profile.name.last) + '}\\par',
    '\\small ' + contact, '\\end{center}', '\\small', '\\section{Education}', ...education,
    ...(experience.length ? ['\\section{Work Experience}', ...experience] : []),
    ...(projects.length ? ['\\section{Projects}', ...projects] : []),
    '\\section{Skills}', e(skills.join(', ')), '\\end{document}', '',
  ].join('\n');
}

const commonQaTerms = [
  'software test plans', 'configuration changes', 'automation scripts', 'test cases',
  'test data', 'root cause analysis', 'object-oriented design', 'equivalence class partitioning',
  'black box testing', 'regression testing', 'change requests', 'software testing life cycle',
  'Selenium', 'JUnit', 'TestNG', 'Python', 'Java', 'C++', 'Playwright', 'CI/CD',
];

/**
 * Which terms from the JD appear in the resume. opts.resumeText: the actual resume text when it
 * isn't built from Profile bullets (LaTeX compiler). opts.extraTerms: more terms to check, e.g. the
 * portfolio keyword list's matches.
 */
export function keywordAudit(jd: string, profile: Profile, rewrites: Rewrite[],
  opts: { resumeText?: string; extraTerms?: string[] } = {}) {
  const skills = [...profile.skills.languages, ...profile.skills.frameworks ?? [], ...profile.skills.tools ?? []];
  const original = [...profile.experience, ...profile.projects].flatMap(x => x.bullets);
  const swaps = new Map(rewrites.map(x => [x.original.trim(), x.tailored]));
  const resume = opts.resumeText
    ? opts.resumeText.replace(/\\[a-zA-Z]+\*?/g, ' ').replace(/[{}]/g, ' ')
    : [...skills, ...original.map(x => swaps.get(x.trim()) ?? x)].join(' ');
  const normalize = (s: string) => s.toLowerCase().replace(/[\u2010-\u2015-]/g, ' ').replace(/\s+/g, ' ');
  const has = (s: string, term: string) => {
    const needle = normalize(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(?:^|[^a-z0-9])' + needle + '(?:$|[^a-z0-9])').test(normalize(s));
  };
  return [...new Map([...commonQaTerms, ...skills, ...(opts.extraTerms ?? [])].filter(Boolean).map(t => [normalize(t), t])).values()]
    .filter(term => has(jd, term))
    .map(term => ({ term, status: has(resume, term) ? 'present' :
      has([...skills, ...original].join(' '), term) ? 'profile only' : 'verify' }));
}
