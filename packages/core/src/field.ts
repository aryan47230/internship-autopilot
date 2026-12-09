/**
 * Which jobs are in scope: electrical / computer engineering and computer science, broadly
 * (RF, circuits, FPGA, embedded, AI/ML, SWE, security, robotics, ...). Everything else
 * (marketing, HR, communications, business development, ...) is hidden, not deleted.
 */
export type Field = 'hardware' | 'rf' | 'embedded' | 'ai' | 'robotics' | 'swe' | 'security' | 'engineering';

// Clearly not ECE/CS. Checked first, so "Business Development Intern" or "Software Sales Intern" is out.
const NON_TECH = new RegExp([
  'marketing', 'sales', '\\bhr\\b', 'human resources', 'people (ops|operations|partner|team)', 'talent', 'recruit',
  '(?<!wireless |data |satellite |optical |mobile )communications?(?! (system|engineer|protocol|hardware|software|network))',
  'public relations', '\\bpr\\b', 'finance', 'financial (analyst|planning)', 'accounting', 'accountant', 'audit', '\\btax\\b',
  'legal', 'paralegal', 'counsel', 'compliance', 'business development', '\\bbiz ?dev', 'business (analyst|operations|intern)',
  'strategy', 'consult', 'supply chain', 'procurement', 'purchasing', 'sourcing', 'buyer', 'logistics',
  'customer (success|support|service|experience)', 'account (manager|executive)', 'content', 'social media', 'copywrit', 'editorial',
  'journalis', 'events?\\b', 'administrative', 'executive assistant', 'office (manager|assistant)', 'receptionist',
  'real estate', 'investment', 'banking', 'wealth', 'insurance', 'underwrit', 'graphic design', 'brand', 'merchandis',
  'retail', 'store', 'fashion', 'policy', 'government affairs', 'philanthropy', 'fundrais', 'nonprofit',
  'nursing', 'clinical', 'pharmac', 'medical assistant', 'teacher', 'tutor', 'hospitality', 'culinary', 'chef',
  'mechanical engineer', 'civil engineer', 'chemical engineer', 'industrial engineer', 'biomedical', 'structural', 'environmental',
  'safety reporting', 'facilities', 'workplace', 'industrial design', 'ux writ', 'project coordinator',
  '(?<!technical |engineering |hardware |software )program manag', '(?<!technical |software |hardware |ai |ml )product manag',
  '(?<!software |web |game |firmware |product |hardware |systems |application |full[- ]stack )development intern',
].join('|'), 'i');

export const FIELDS: [Field, RegExp][] = [
  ['rf', /\b(rf|5g|lte|o-ran|radio|antenna|microwave|mmwave|wireless|signal integrity|dsp|signal processing|radar|satellite comm|communications? (system|engineer|hardware))/i],
  ['hardware', /\b(fpga|asic|rtl|vlsi|verilog|systemverilog|silicon|semiconductor|chip|soc\b|analog|mixed[- ]signal|digital design|circuit|pcb|electrical|electronics?|power (electronics|systems)|hardware|cpu|gpu (architect|hardware)|memory|dram|nand|photonic|optical|\bic\b|integrated circuit|digital twin|electromagnet\w*|camera|imaging|sensor|test engineer|validation|verification|design verification|product engineer|process engineer|device|packaging|quantum)/i],
  ['embedded', /\b(embedded|firmware|microcontroller|mcu|iot|bsp|kernel|driver|real[- ]time|rtos)/i],
  ['ai', /\b(machine learning|ml\b|\bai\b|aiml|agentic|\bagi\b|foundation(al)? models?|image (analysis|processing)|bioinformatics|predictive model\w*|world model|multimodal|machine intelligence|artificial intelligence|deep learning|computer vision|vision|nlp|llm|data scien|research scientist|applied scien|perception|reinforcement)/i],
  ['robotics', /\b(robot|autonom|controls?\b|control systems|mechatronic|gnc|guidance|navigation|motion planning|planning|localization|slam|avionics|drone|uav)/i],
  ['security', /\b(security|devsecops|secops|cyber|infosec|pentest|penetration|red team|cryptograph|threat|vulnerab|malware|forensic)/i],
  ['swe', /\b(software|swe\b|sde\b|developer|programmer|full[- ]?stack|back[- ]?end|front[- ]?end|web|mobile|ios|android|platform|infrastructure|cloud|devops|sre\b|site reliability|systems engineer|distributed|compiler|data engineer|database|quant(itative)? (dev|research|trad)|computer science|computer engineer|coding|tools? (engineer|development)|automation|it\b|information technology|network|sdet|\bqa\b|quality assurance|hpc|high[- ]performance|benchmark|sysops|forward deployed|systems?\b|architect|librar(y|ies)|cuda|computing|tech\b|linux|unix|sql|dba\b|applications?|app\b|identity|access management|simulation|computational|edge (ai|intelligence|computing))/i],
  ['engineering', /\b(engineer(ing)?|technical|technolog\w*|r&d|research\w*|stem|data|quant\w*|analytics|alignment|learning)\b/i],
];

// Non-tech functions that win even over a technical word ("Software Sales Intern", "AI Marketing Intern").
const STRICT_NON_TECH = /mechanical|civil|chemical eng|industrial eng|biomedical|structural|environmental|marketing|sales|recruit|\bhr\b|human resources|finance|accounting|legal|paralegal|business development|public relations|social media|investment banking|clinical/i;

export interface FieldResult { keep: boolean; field?: Field; reason?: string }

export function classifyRole(title: string): FieldResult {
  const t = title.replace(/\s+/g, ' ');
  const tech = FIELDS.find(([, re]) => re.test(t));
  // ...unless it's an engineering title with a specific field ("Technical Marketing Engineer, GPU").
  if (STRICT_NON_TECH.test(t) && !(tech && tech[0] !== 'engineering' && /engineer|developer|software|scien/i.test(t))) return { keep: false, reason: 'not an ECE/CS role' };
  // Any technical word beats a looser non-tech one ("Embedded Software Intern, Communications",
  // "Agentic AI Development Intern", "Research and Development Intern").
  if (NON_TECH.test(t) && !tech) return { keep: false, reason: 'not an ECE/CS role' };
  if (!tech) return { keep: false, reason: 'not an ECE/CS role' };
  return { keep: true, field: tech[0] };
}

/** Portfolio role (compiler presets) that best matches a field. */
export const FIELD_TO_ROLE: Record<Field, string> = {
  hardware: 'hw', rf: 'hw', embedded: 'embedded', ai: 'ai', robotics: 'robotics', swe: 'swe', security: 'swe', engineering: 'hw',
};
