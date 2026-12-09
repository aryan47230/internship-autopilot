/**
 * Tailors one of your own LaTeX resumes (an Overleaf project you imported as a template) to a job.
 *
 * It works on the template's own source, so the layout, fonts and macros stay exactly yours:
 *  1. Finds the bullet points: `\item ...` inside itemize/enumerate lists, and one-argument
 *     bullet macros such as Jake's `\resumeItem{...}` (any macro with "item" in its name).
 *  2. Only bullets under Experience / Projects / Research / Leadership-style headings are touched.
 *     Skills, Education and anything else stay exactly as written.
 *  3. Within each list, the bullets most relevant to the job move to the top. If an AI rewrite of
 *     one of your Profile bullets matches a bullet word for word, the rewrite is used.
 *  4. If the page runs over, the least relevant bullets are left out (each list keeps its best one)
 *     until it fits one page. Nothing is ever invented: every line is one you wrote.
 */
import { score, tex as escapeTex, termsOf } from '../packet/onepage.ts';

export interface Bullet {
  id: string;
  /** [start, end) of the whole bullet in the source, including the macro or `\item`. */
  start: number; end: number;
  /** [start, end) of the text that a rewrite replaces. */
  textStart: number; textEnd: number;
  plain: string;
  section: string;
  tailorable: boolean;
}
export interface Group { bullets: Bullet[]; sep: string }

const TAILOR_SECTIONS = /experience|employment|work|project|research|leadership|activit|involvement|internship|engineering/i;
const DEF_BEFORE = /\\(?:re)?newcommand\*?\s*\{?\s*$|\\def\s*$|\\(?:re)?newcommand\*?\s*$|\\let\s*$/;
const NON_BULLET = /start|end|list|heading|sub(?:heading|section)/i;

/** Plain text of a bit of TeX: commands dropped, braces removed, whitespace collapsed. */
export function plainText(s: string): string {
  return s.replace(/(?<!\\)%.*$/gm, ' ')
    .replace(/\\(?:href|url)\s*\{[^{}]*\}/g, ' ')
    .replace(/\\[a-zA-Z@]+\*?(\[[^\]]*\])?/g, ' ')
    .replace(/\\([&%$#_{}])/g, '$1').replace(/[{}~]/g, ' ').replace(/--+/g, '-')
    .replace(/\s+/g, ' ').trim();
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Index just past the balanced {...} group that starts at s[i] === '{'; -1 when unbalanced. */
function braceEnd(s: string, i: number): number {
  let depth = 0;
  for (let k = i; k < s.length; k++) {
    const c = s[k];
    if (c === '\\') { k++; continue; }
    if (c === '%') { const nl = s.indexOf('\n', k); if (nl < 0) return -1; k = nl; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return k + 1;
  }
  return -1;
}

/** True when every { in s has its } (escaped braces and comments ignored). */
function balanced(s: string) {
  let d = 0;
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '\\') { k++; continue; }
    if (s[k] === '%') { const nl = s.indexOf('\n', k); if (nl < 0) break; k = nl; continue; }
    if (s[k] === '{') d++; else if (s[k] === '}' && --d < 0) return false;
  }
  return d === 0;
}

/** Where the document body starts (after \begin{document}); 0 for an \input'ed fragment. */
export function bodyStart(src: string) {
  const m = /\\begin\s*\{document\}/.exec(src);
  return m ? m.index + m[0].length : 0;
}

/** Positions of comments, so matches inside them are skipped. */
function inComment(src: string, i: number) {
  const ls = src.lastIndexOf('\n', i - 1) + 1;
  for (let k = ls; k < i; k++) { if (src[k] === '\\') { k++; continue; } if (src[k] === '%') return true; }
  return false;
}

/** Finds every bullet in one .tex file, grouped by list. */
export function findBullets(src: string, file = 'main.tex'): Group[] {
  const from = bodyStart(src);
  const bullets: Bullet[] = [];
  // Section headings: \section{..}, \section*{..}, \cvsection{..}, \resumeSection{..} ...
  const heads: { at: number; title: string }[] = [];
  for (const m of src.matchAll(/\\[a-zA-Z]*[sS]ection\*?\s*(?:\[[^\]]*\])?\s*\{/g)) {
    const e = braceEnd(src, m.index + m[0].length - 1);
    if (e > 0 && !inComment(src, m.index)) heads.push({ at: m.index, title: plainText(src.slice(m.index + m[0].length, e - 1)) });
  }
  const sectionAt = (i: number) => { let t = ''; for (const h of heads) if (h.at < i) t = h.title; return t; };

  // 1) bullet macros with "item" in the name (\resumeItem{..}, \cvitem{..}{..}), not their definitions
  for (const m of src.matchAll(/\\([a-zA-Z]*[iI]tem[a-zA-Z]*)\b(?![@])/g)) {
    const name = m[1];
    if (name === 'item' || NON_BULLET.test(name) || m.index < from || inComment(src, m.index)) continue;
    if (DEF_BEFORE.test(src.slice(Math.max(0, m.index - 20), m.index))) continue;
    let k = m.index + m[0].length;
    const args: [number, number][] = [];
    for (;;) {
      while (/\s/.test(src[k] ?? '')) k++;
      if (src[k] !== '{' || args.length >= 3) break;
      const e = braceEnd(src, k);
      if (e < 0) break;
      args.push([k + 1, e - 1]); k = e;
    }
    if (!args.length) continue;
    const [ts, te] = args[args.length - 1];
    const plain = plainText(args.map(([a, b]) => src.slice(a, b)).join(' '));
    if (plain.split(' ').length < 3) continue;
    const section = sectionAt(m.index);
    bullets.push({ id: '', start: m.index, end: k, textStart: ts, textEnd: te, plain, section, tailorable: TAILOR_SECTIONS.test(section) });
  }

  // 2) plain \item inside a list: runs to the next \item at the same depth, or the list's \end
  const items = [...src.matchAll(/\\item(?![a-zA-Z@])/g)].filter((m) => m.index >= from && !inComment(src, m.index));
  for (const m of items) {
    let depth = 0, k = m.index + m[0].length, end = -1;
    const re = /\\(begin|end)\s*\{[^}]*\}|\\item(?![a-zA-Z@])/g;
    re.lastIndex = k;
    for (let t = re.exec(src); t; t = re.exec(src)) {
      if (inComment(src, t.index)) continue;
      if (t[1] === 'begin') depth++;
      else if (t[1] === 'end') { if (depth === 0) { end = t.index; break; } depth--; }
      else if (depth === 0) { end = t.index; break; }
    }
    if (end < 0) continue;
    // Trim trailing whitespace/comments-only lines from the bullet.
    let e = end; while (e > k && /\s/.test(src[e - 1])) e--;
    let ts = k; if (src[ts] === '[') { const c = src.indexOf(']', ts); if (c > 0 && c < e) ts = c + 1; }
    while (ts < e && /\s/.test(src[ts])) ts++;
    const body = src.slice(ts, e);
    // Bullets that hold a nested list or a heading macro aren't simple bullets: leave them alone.
    if (/\\begin\s*\{/.test(body) || !balanced(body)) continue;
    if (bullets.some((b) => b.start <= m.index && m.index < b.end)) continue;
    const plain = plainText(body);
    if (plain.split(' ').length < 3) continue;
    const section = sectionAt(m.index);
    bullets.push({ id: '', start: m.index, end: e, textStart: ts, textEnd: e, plain, section, tailorable: TAILOR_SECTIONS.test(section) });
  }

  bullets.sort((a, b) => a.start - b.start);
  // Consecutive bullets with only whitespace/comments between them form one list.
  const groups: Group[] = [];
  for (const b of bullets) {
    const g = groups[groups.length - 1];
    const prev = g?.bullets[g.bullets.length - 1];
    const gap = prev ? src.slice(prev.end, b.start) : '';
    if (prev && prev.end <= b.start && /^\s*$/.test(gap)) {
      g.bullets.push(b); if (g.bullets.length === 2) g.sep = gap;
    } else groups.push({ bullets: [b], sep: '\n' });
  }
  groups.forEach((g, i) => g.bullets.forEach((b, j) => { b.id = `${file}#g${i}b${j}`; }));
  return groups;
}

export interface TailorPlan {
  file: string;
  groups: Group[];
  /** Bullet id → text to put in place of the bullet's text (rewrites). */
  rewrite: Map<string, string>;
  /** Per group: bullet order, most relevant first. */
  order: Bullet[][];
  /** Bullets that may be left out, least relevant first. */
  optional: string[];
  /** Optional bullet id → rank (lower is left out first), to merge plans across files. */
  ranks: Map<string, number>;
  scores: Map<string, number>;
}

export interface TailorJob { company: string; role: string; jd_text?: string | null }

export function planTailoring(src: string, job: TailorJob,
  opts: { file?: string; vocab?: string[]; rewrites?: { original: string; tailored: string }[];
    /** Keep each list's order (e.g. Claude already ordered it); only rank what to leave out. */
    keepOrder?: boolean } = {}): TailorPlan {
  const file = opts.file ?? 'main.tex';
  const vocab = (opts.vocab ?? []).filter(Boolean);
  const jobTerms = termsOf(`${job.role} ${job.role} ${job.jd_text ?? ''}`, vocab);
  const swaps = new Map((opts.rewrites ?? []).map((r) => [norm(r.original), r.tailored]));
  const groups = findBullets(src, file);
  const rewrite = new Map<string, string>();
  const scores = new Map<string, number>();
  const ranked: { id: string; rank: number }[] = [];
  const order = groups.map((g) => {
    for (const b of g.bullets) {
      const t = swaps.get(norm(b.plain));
      if (t && b.tailorable) rewrite.set(b.id, escapeTex(t));
      scores.set(b.id, score(t ?? b.plain, jobTerms, vocab));
    }
    if (!g.bullets[0].tailorable) return g.bullets;
    const sorted = opts.keepOrder ? g.bullets
      : g.bullets.map((b, i) => ({ b, i })).sort((x, y) => (scores.get(y.b.id)! - scores.get(x.b.id)!) || x.i - y.i).map((x) => x.b);
    // keepOrder: the list is already most-relevant-first, so its last bullets go first.
    sorted.slice(1).forEach((b, k) => ranked.push({ id: b.id, rank: opts.keepOrder ? -k + scores.get(b.id)! * 0.001 : scores.get(b.id)! - k * 0.01 }));
    return sorted;
  });
  const optional = ranked.sort((a, b) => a.rank - b.rank).map((x) => x.id);
  return { file, groups, rewrite, order, optional, ranks: new Map(ranked.map((x) => [x.id, x.rank])), scores };
}

/** Writes the tailored source with the given bullets left out. */
export function renderTailored(src: string, plan: TailorPlan, drop: Set<string>): string {
  const bulletText = (b: Bullet) => {
    const r = plan.rewrite.get(b.id);
    return r == null ? src.slice(b.start, b.end) : src.slice(b.start, b.textStart) + r + src.slice(b.textEnd, b.end);
  };
  let out = '', at = 0;
  plan.groups.forEach((g, i) => {
    const first = g.bullets[0], last = g.bullets[g.bullets.length - 1];
    const kept = plan.order[i].filter((b) => !drop.has(b.id));
    const unchanged = kept.length === g.bullets.length && kept.every((b, k) => b === g.bullets[k]) && !g.bullets.some((b) => plan.rewrite.has(b.id));
    out += src.slice(at, first.start);
    out += unchanged ? src.slice(first.start, last.end) : kept.map(bulletText).join(g.sep);
    at = last.end;
  });
  return out + src.slice(at);
}

export interface Fitted<T> { out: T; pdf: Buffer; dropped: string[]; compiles: number; warnings: string[]; pages: number }

/**
 * Leaves out the fewest least-relevant bullets (`optional`, least relevant first) that make the
 * resume one page. Binary search: about log2(bullets) + 2 compiles.
 */
export async function fitOnePage<T>(optional: string[], render: (drop: Set<string>) => T,
  compile: (out: T) => Promise<{ pdf: Buffer; pages: number }>, maxCompiles = 8): Promise<Fitted<T>> {
  const warnings: string[] = [];
  const at = (k: number) => render(new Set(optional.slice(0, k)));
  const tries = new Map<number, { pdf: Buffer; pages: number }>();
  let compiles = 0;
  const attempt = async (k: number) => {
    if (!tries.has(k)) { compiles++; tries.set(k, await compile(at(k))); }
    return tries.get(k)!;
  };
  let best = 0;
  if ((await attempt(0)).pages > 1) {
    const n = optional.length;
    const all = await attempt(n);
    if (all.pages > 1) {
      warnings.push(`Still ${all.pages} pages with every optional bullet left out. Shorten the template in Overleaf.`);
      best = n;
    } else {
      let lo = 0, hi = n; // pages(lo) > 1, pages(hi) == 1
      while (hi - lo > 1 && compiles < maxCompiles) {
        const mid = (lo + hi) >> 1;
        if ((await attempt(mid)).pages > 1) lo = mid; else hi = mid;
      }
      best = hi;
    }
  }
  const r = tries.get(best)!;
  return { out: at(best), pdf: r.pdf, dropped: optional.slice(0, best), compiles, warnings, pages: r.pages };
}
