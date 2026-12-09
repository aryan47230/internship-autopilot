/**
 * Job categories for the Jobs page: Hardware, Embedded, Robotics, AI/ML, Software, ...
 *
 * A job's category comes from its title (field.ts), with the list's own category as a tiebreak
 * (SimplifyJobs tags each role "Hardware", "AI/ML/Data", "Software" or "Quant"). How well each
 * category matches you comes from your profile: the skills you list and the titles of your
 * experience and projects, plus how much you say you want it (Settings → Ranking). Computed in
 * code at every scan; no API calls.
 */
import { classifyRole, type Field } from './field.ts';
import type { Candidate } from './fit.ts';

export type Category = Exclude<Field, 'engineering'> | 'quant' | 'other';

export const CATEGORY_LABELS: Record<Category, string> = {
  hardware: 'Hardware', embedded: 'Embedded', robotics: 'Robotics', ai: 'AI/ML', rf: 'RF / Wireless',
  swe: 'Software', security: 'Security', quant: 'Quant', other: 'Other engineering',
};
export const CATEGORIES = Object.keys(CATEGORY_LABELS) as Category[];

const QUANT = /\b(quant|quantitative|trading|trader)\b/i;
const RPA = /\brobotic process automation\b|\brpa\b/i;

/** The list's own category, normalized ("Hardware", "AI/ML/Data", "Software Engineering", "Quant", ...). */
function fromList(listCategory: string | null | undefined): Category | null {
  const c = (listCategory ?? '').toLowerCase();
  if (!c) return null;
  if (/hardware/.test(c)) return 'hardware';
  if (/\bai\b|ml|machine learning|data/.test(c)) return 'ai';
  if (/quant/.test(c)) return 'quant';
  if (/software/.test(c)) return 'swe';
  return null;
}

/** One category per job. The title decides; a generic title ("Engineering Intern") falls back to the list's category. */
export function jobCategory(role: string, listCategory?: string | null): Category {
  const f = classifyRole(role).field;
  if (RPA.test(role)) return 'swe';
  if (f && f !== 'engineering') {
    if ((f === 'swe' || f === 'ai') && QUANT.test(role)) return 'quant';
    if (f === 'ai' && /\brobot/i.test(role)) return 'robotics';
    // "Product Controls Analyst" is a finance role, not control systems.
    if (f === 'robotics' && !/robot|autonom/i.test(role) && /\b(analyst|valuation|financial|accounting)\b/i.test(role)) return 'other';
    // "Validation Engineer" on a Software list is a software test role, not a chip one.
    if (f === 'hardware' && fromList(listCategory) === 'swe' && /\b(validation|verification|test)\b/i.test(role) && !/hardware|silicon|chip|asic|fpga|electrical/i.test(role)) return 'swe';
    return f;
  }
  if (QUANT.test(role)) return 'quant';
  return fromList(listCategory) ?? 'other';
}

// Skills (fit.ts SKILLS names) that show you work in each category.
const CATEGORY_SKILLS: Record<Category, string[]> = {
  hardware: ['FPGA', 'ASIC', 'RTL design', 'Verification (UVM)', 'Timing analysis', 'Vivado', 'Quartus', 'Cadence', 'Synopsys', 'PCB design',
    'SPICE', 'Analog circuits', 'Power electronics', 'Lab equipment', 'Verilog', 'SystemVerilog', 'VHDL', 'Computer architecture', 'Semiconductors'],
  embedded: ['Embedded C', 'Firmware', 'Microcontrollers', 'ARM', 'RTOS', 'Serial protocols (I2C/SPI/UART)', 'CAN bus', 'Raspberry Pi', 'Device drivers', 'C', 'Assembly', 'HIL testing'],
  robotics: ['ROS', 'SLAM / perception', 'Robotics', 'Control systems', 'Simulink', 'HIL testing', 'Computer vision'],
  ai: ['PyTorch', 'TensorFlow', 'scikit-learn', 'Machine learning', 'Deep learning', 'LLMs', 'NLP', 'Computer vision', 'Reinforcement learning', 'NumPy', 'pandas', 'JAX', 'Hugging Face'],
  rf: ['Signal processing', 'RF / wireless', 'MATLAB'],
  swe: ['Python', 'Java', 'C++', 'JavaScript', 'TypeScript', 'React', 'Node.js', 'Next.js', 'SQL', 'Git', 'CI/CD', 'Docker', 'AWS', 'Testing / QA', 'REST APIs', 'Linux'],
  security: ['Security', 'Cryptography', 'Networking'],
  quant: ['Statistics', 'C++', 'Python', 'Machine learning'],
  other: [],
};

// Most technical people list these skills (Python, Git, ...), so it takes more of them to count.
const GENERIC = new Set<Category>(['swe', 'quant']);

export type CategoryAffinity = Record<Category, number>;

/**
 * 0-100 per category: how much of your profile points at it. Half from listed skills (5 of the
 * category's skills = full, 8 for Software and Quant), half from experience/project titles in that field (2 = full). The
 * best category is scaled to 100 so the order reads as "your strongest areas first".
 */
export function categoryAffinity(me: Pick<Candidate, 'skills' | 'entries'>): CategoryAffinity {
  const raw = {} as CategoryAffinity;
  // Each experience or project counts once, for its own category ("Embedded Software Engineer" is Embedded, not Software).
  const entryCats = me.entries.map((e) => ({ kind: e.kind, cat: jobCategory(e.label.split(' @ ')[0]) }));
  for (const c of CATEGORIES) {
    const skills = CATEGORY_SKILLS[c].filter((s) => me.skills.has(s)).length;
    const titles = entryCats.filter((e) => e.cat === c).reduce((a, e) => a + (e.kind === 'experience' ? 1 : 0.6), 0);
    raw[c] = c === 'other' ? 0 : 0.5 * Math.min(1, skills / (GENERIC.has(c) ? 8 : 5)) + 0.5 * Math.min(1, titles / 2);
  }
  const top = Math.max(...Object.values(raw));
  const out = {} as CategoryAffinity;
  for (const c of CATEGORIES) out[c] = c === 'other' ? 30 : top > 0 ? Math.round(20 + 80 * raw[c] / top) : 50;
  return out;
}

/**
 * How much you want each kind of role, 0-100 (Settings → Ranking). Defaults: hardware, robotics and
 * embedded first, then AI/ML, then software and RF.
 */
export const DEFAULT_CATEGORY_INTEREST: Record<Category, number> = {
  hardware: 100, robotics: 100, embedded: 100, ai: 80, swe: 60, rf: 60, quant: 30, security: 30, other: 30,
};

export function categoryInterestFrom(raw: unknown): Record<Category, number> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_CATEGORY_INTEREST };
  for (const c of CATEGORIES) {
    const v = Number(r[c]);
    if (r[c] != null && r[c] !== '' && Number.isFinite(v)) out[c] = Math.max(0, Math.min(100, Math.round(v)));
  }
  return out;
}

/** category_match: half how much your profile shows this kind of work, half how much you want it. */
export function categoryMatch(affinity: CategoryAffinity, interest: Record<Category, number>, c: Category): number {
  return Math.round(0.5 * affinity[c] + 0.5 * interest[c]);
}
