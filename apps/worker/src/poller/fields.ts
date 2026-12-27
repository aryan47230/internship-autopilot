/**
 * The fields Aryan's settings are for: software, AI/ML, robotics, FPGA/ASIC/chips/silicon, QA, data science and
 * data engineering, IT, cybersecurity and quant. A title has to name one. A vague title ("Engineering Intern") is settled by its description.
 */
export const OTHER_FIELD = 'not one of your fields';

/** These name one of the fields outright, so they win over everything else in the title. */
const NAMES_FIELD = new RegExp([
  String.raw`\b(software|swe|sde|developers?|programmers?|programming|full[- ]?stack|front[- ]?end|back[- ]?end|dev(sec)?ops|mlops|site reliability|sre|web (dev\w*|engineer\w*|design\/dev\w*)|app dev\w*|cloud (engineer\w*|infrastructure)|hpc|member of technical staff|ios|android|mobile (app\w*|dev\w*|engineer\w*)|compilers?|kernel|operating systems?|distributed systems|computer (science|engineer\w*|architecture|vision)|application(s)? development|algorithms?)\b`,
  String.raw`\b(machine learning|ml|deep learning|ai (engineer\w*|intern\w*|co-?op)|ai research\w*|nlp|llms?|reinforcement learning|gen(erative )?ai|applied ai|agentic|perception|foundation models?|neural)\b`,
  String.raw`\b(robot\w*|autonomous|autonomy|mechatronics|motion planning|slam)\b`,
  String.raw`\b(fpga|asic|rtl|vlsi|verilog|silicon|semiconductors?|chips?|ic (design|layout|test)|integrated circuits?|analog|mixed[- ]signal|digital (design|ic|verification)|physical design|design verification|dft|cpu|gpu|microarchitecture|serdes|rfic|firmware|embedded|hardware|circuit\w*|electronics? (design|engineer\w*)|electronic hardware|pcb)\b`,
  String.raw`\b(data (scien\w*|engineer\w*|platform|infrastructure|pipelines?|warehous\w*)|qa|quality assurance|quality engineer\w*|sdet|test automation|automation test\w*)\b`,
  String.raw`\b(information technology|(?<!geographic(al)? )information systems|help ?desk|system(s)? admin\w*|network (engineer\w*|admin\w*|security)|cyber\w*|infosec|(information|digital|infrastructure|network|cloud|product|application|computer|data|ai|it|hardware|offensive) security|security (assurance|automation|verification|validation|vulnerabilit\w*|engineer\w*|analyst|research\w*|operations|architect\w*|software)|threat|penetration test\w*)\b`,
  String.raw`\b(quants?|quantitative (research\w*|analy\w*|trad\w*|develop\w*|financ\w*|strateg\w*|model\w*|intern\w*|engineer\w*))\b`,
].join('|'), 'i');
/** Case matters: a chip is an SoC (a SOC is a security team, also fine), and IT is not "it". */
const BY_CASE = /\b(SoC|SOC|IT|I\.T\.)(?![\w])/;
/** Data and AI words count too, unless the job is really another department's. */
const DATA_AI = /\b(ai|artificial intelligence|data|analytics)\b/i;
const NOT_DATA_WORK = /\bdata (cent(er|re)s?|entry|privacy|governance)\b/i;
const OTHER_TEAM = /\b(talent|recruit\w*|hr|human resources|people|procurement|purchasing|supply chain|sourcing|marketing|sales|brand|creators?|content|communications?|social|member|customer|experience|journey|operations|finance|financial|accounting|audit|legal|policy|privacy|transportation|tolling|warehouse|logistics|trad(er|ing)|merchandis\w*)\b/i;

/** Work that is never one of the fields unless the title names one outright ("Imaging Software Engineer"). */
const OTHER_FIELD_TITLE = new RegExp([
  String.raw`\b(technologist|radiolog\w*|radiograph\w*|imaging|sonograph\w*|ultrasound|mri|ct|x-?ray|nurs\w*|clinical|patients?|pharmac\w*|therap\w*|medical|surg\w*|phlebotom\w*|dental|veterinar\w*|rehab\w*|health(care)?|biolog\w*|chemi\w*|laborator\w*|lab tech\w*)\b`,
  String.raw`\b(mechanical|civil|structural|manufacturing|industrial|facilit(y|ies)|materials?|hydrodynamic\w*|aerodynamic\w*|process|environmental|geotechnical|transportation|petroleum|nuclear|hvac|plumbing|packaging|logistics|maintenance|field service|service|safety|construction|architectural|gis|spatial|utilities|water|mining|welding|thermal|propulsion|biomedical|computational design)\b`,
].join('|'), 'i');
/** Out, unless they are AI or data work. */
const OTHER_ROLES = new RegExp([
  String.raw`\b(trad(er|ing)|program (management|operations)|project (manage\w*|coordinat\w*)|solutions engineer|procurement|sales)\b`,
].join('|'), 'i');
/** Titles that say nothing about the field, so the description decides. */
const VAGUE = /\b(engineer\w*|technolog\w*|technical|research\w*|scientists?|systems?|r&d|innovation|electrical|electronics?|rf|signals?|controls?|test\w*|validation|verification|quality|automation|product|platform|infrastructure|applied|digital|development|security|networks?)\b/i;
const ONLY_INTERN = /^[\W\d]*((summer|fall|spring|winter|20\d\d|intern(ship)?s?|co-?op|student|program|university|undergraduate|general|application|the|and|of)[\W\d]*)+$/i;

const EVIDENCE = [
  /\b(cyber ?security|siem|vulnerabilit(y|ies)|incident response|penetration test\w*|owasp|malware|threat model\w*)\b/i, /\b(firewalls?|tcp\/ip|routing|vpn|active directory)\b/i,
  /\bsoftware (engineer|develop|design|test)\w*/i, /\bpython\b/i, /\bc\+\+/i, /\b(java|javascript|typescript|golang|kotlin|node\.js)\b/i, /\b(sql|spark|airflow|snowflake|data pipelines?|etl)\b/i,
  /\b(machine learning|deep learning|pytorch|tensorflow|llms?|computer vision)\b/i, /\b(robotics?|ros ?2?)\b/i, /\b(fpga|asic|rtl|verilog|systemverilog|vhdl|vivado|cadence|synopsys)\b/i, /\b(silicon|semiconductors?|wafers?|tape-?out)\b/i,
  /\b(firmware|embedded|microcontrollers?)\b/i, /\b(pcb|schematics?|altium|kicad|circuit (design|board)s?)\b/i, /\b(test automation|automated tests?|unit tests?|quality assurance|selenium|playwright)\b/i, /\b(git|github|ci\/cd|docker|kubernetes|aws|azure|gcp|linux)\b/i, /\b(algorithms?|data structures|apis?)\b/i,
];
/** Different kinds of evidence a description must show before a vague title counts. One stray "Python" is not enough. */
const ENOUGH = 3;
/** An electrical or test role counts when the work itself is boards, chips or firmware. */
const ELECTRICAL = /\b(electrical|electronics?|rf|signals?|test\w*|validation|verification)\b/i;
const CHIP_WORK = /\b(fpga|asic|rtl|verilog|vhdl|vivado|silicon|semiconductors?|firmware|embedded|microcontrollers?|pcbs?|altium|kicad|circuit (design|boards?)|printed circuit|mixed[- ]signal)\b/i;
/** Food and drug plants hire "Quality Assurance" too. */
const PLANT_QA = /\b(food safety|haccp|sqf|gmp|cgmp|fda[- ]regulated|sanitation|microbiolog\w*)\b/i;
const QA = /\b(qa|quality (assurance|engineer\w*))\b/gi;

/** True or false when it is clear; null when a vague title has no description to settle it. */
export function inMyFields(role: string, description?: string | null): boolean | null {
  const text = description ?? '';
  const proof = EVIDENCE.filter((re) => re.test(text)).length;
  if (NAMES_FIELD.test(role) || BY_CASE.test(role)) {
    const onlyQa = !NAMES_FIELD.test(role.replace(QA, ' ')) && !BY_CASE.test(role);
    return !(onlyQa && PLANT_QA.test(text) && proof < ENOUGH);
  }
  if (OTHER_FIELD_TITLE.test(role)) return false;
  if (DATA_AI.test(role) && !NOT_DATA_WORK.test(role)) return !OTHER_TEAM.test(role);
  if (OTHER_TEAM.test(role) || OTHER_ROLES.test(role)) return false;
  if (!VAGUE.test(role) && !ONLY_INTERN.test(role)) return false;
  if (text.length < 300) return null;
  return proof >= ENOUGH || (ELECTRICAL.test(role) && CHIP_WORK.test(text));
}
