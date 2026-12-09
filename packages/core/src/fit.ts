/**
 * Weighted fit score (0-100): how well a job matches YOUR experience.
 *
 * Same buckets and default weights as the n8n "job search" workflow's prompt
 * (skills 40, experience 25, responsibilities 15, education 10, domain 5, logistics 5,
 * minus up to 10 for red flags), but computed in code for every job at every scan, from
 * Profile + your resume text + the portfolio resume data. No API calls, no cost.
 * Weights are editable in Settings → Ranking; they don't need to add up to 100.
 *
 * The AI review of the daily picks (apps/worker/src/picks) uses the same buckets and weights.
 */
import { FIELDS, classifyRole, type Field } from './field.ts';
import { gradOnly, jobTerms, sponsorshipSignals } from './eligibility.ts';
import type { Profile } from './profile.ts';

export interface FitWeights {
  skills: number; experience: number; responsibilities: number; education: number; domain: number; logistics: number;
  /** Most points red flags can take away. */
  red_flags: number;
}
export const DEFAULT_FIT_WEIGHTS: FitWeights = { skills: 40, experience: 25, responsibilities: 15, education: 10, domain: 5, logistics: 5, red_flags: 10 };
export const FIT_LABELS: Record<keyof FitWeights, string> = {
  skills: 'Skills and tools overlap', experience: 'Relevant experience', responsibilities: 'Responsibilities alignment',
  education: 'Education fit', domain: 'Domain / industry fit', logistics: 'Logistics (location, visa, term)', red_flags: 'Red flags (max deduction)',
};

export function fitWeightsFrom(raw: unknown): FitWeights {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_FIT_WEIGHTS };
  for (const k of Object.keys(out) as (keyof FitWeights)[]) {
    const v = Number(r[k]);
    if (r[k] != null && Number.isFinite(v) && v >= 0 && v <= 100) out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Skill vocabulary. Each entry: canonical name → pattern. Patterns run on original-case text.
// ---------------------------------------------------------------------------------------------
const S = (src: string, flags = 'i') => new RegExp(src, flags);
export const SKILLS: [string, RegExp][] = [
  // languages
  ['Python', S('\\bpython\\b')], ['Java', S('\\bjava\\b(?!\\s*script)')], ['C++', S('\\bc\\+\\+|\\bcpp\\b')],
  ['C', S('(?<![\\w+#/.-])C(?![\\w+#-])(?!\\s*\\+)', '')], ['C#', S('\\bc#|\\.net\\b')], ['Go', S('\\bgolang\\b|\\bGo\\b(?=\\s*(,|/|\\)|programming|language|services))', '')],
  ['Rust', S('\\brust\\b')], ['JavaScript', S('\\bjavascript\\b|\\bjs\\b')], ['TypeScript', S('\\btypescript\\b')],
  ['SQL', S('\\bsql\\b|\\bpostgres|\\bmysql\\b|\\bsqlite\\b')], ['R', S('(?<![\\w&-])R(?![\\w&-])(?=\\s*(,|/|\\)|and|or|programming|language))', '')],
  ['MATLAB', S('\\bmatlab\\b')], ['Verilog', S('\\bverilog\\b')], ['SystemVerilog', S('\\bsystem\\s?verilog\\b')], ['VHDL', S('\\bvhdl\\b')],
  ['Scala', S('\\bscala\\b')], ['Kotlin', S('\\bkotlin\\b')], ['Swift', S('\\bswift\\b')], ['Bash/shell', S('\\bbash\\b|\\bshell script')],
  ['Assembly', S('\\bassembly\\b|\\barm asm\\b')], ['CUDA', S('\\bcuda\\b')], ['Julia', S('\\bjulia\\b')],
  // data / ML
  ['PyTorch', S('\\bpytorch\\b|\\btorch\\b')], ['TensorFlow', S('\\btensorflow\\b|\\bkeras\\b')], ['scikit-learn', S('\\bscikit|\\bsklearn\\b')],
  ['pandas', S('\\bpandas\\b')], ['NumPy', S('\\bnumpy\\b')], ['JAX', S('\\bjax\\b')], ['Hugging Face', S('\\bhugging\\s?face\\b|\\btransformers library')],
  ['Machine learning', S('\\bmachine learning\\b|\\bml\\b')], ['Deep learning', S('\\bdeep learning\\b|\\bneural net')],
  ['LLMs', S('\\bllms?\\b|\\blarge language model|\\bgenerative ai\\b|\\bgen ?ai\\b|\\brag\\b')], ['NLP', S('\\bnlp\\b|natural language')],
  ['Computer vision', S('\\bcomputer vision\\b|\\bopencv\\b|\\bimage processing\\b')], ['Reinforcement learning', S('\\breinforcement learning\\b')],
  ['Statistics', S('\\bstatistic(s|al)\\b|\\bhypothesis test|\\bregression\\b|\\bprobability\\b')], ['A/B testing', S('\\ba/b test')],
  ['Spark', S('\\bspark\\b|\\bpyspark\\b')], ['Hadoop', S('\\bhadoop\\b')], ['Airflow', S('\\bairflow\\b')], ['dbt', S('\\bdbt\\b')],
  ['Kafka', S('\\bkafka\\b')], ['Snowflake', S('\\bsnowflake\\b')], ['Databricks', S('\\bdatabricks\\b')],
  ['Tableau', S('\\btableau\\b')], ['Power BI', S('\\bpower\\s?bi\\b')], ['Excel', S('\\bexcel\\b')], ['Jupyter', S('\\bjupyter\\b')],
  ['Data visualization', S('\\bdata visuali[sz]ation\\b|\\bdashboards?\\b|\\bmatplotlib\\b')], ['ETL / data pipelines', S('\\betl\\b|\\bdata pipelines?\\b')],
  // web / backend
  ['React', S('\\breact(\\.js)?\\b')], ['Node.js', S('\\bnode(\\.js)?\\b')], ['Next.js', S('\\bnext\\.js\\b')], ['Angular', S('\\bangular\\b')],
  ['Vue', S('\\bvue(\\.js)?\\b')], ['Django', S('\\bdjango\\b')], ['Flask', S('\\bflask\\b')], ['FastAPI', S('\\bfastapi\\b')],
  ['Spring', S('\\bspring boot\\b|\\bspring framework\\b')], ['REST APIs', S('\\brest(ful)?\\b(?=\\s*api)|\\bapis?\\b')], ['GraphQL', S('\\bgraphql\\b')],
  ['HTML/CSS', S('\\bhtml\\b|\\bcss\\b|\\btailwind\\b')], ['Microservices', S('\\bmicroservices?\\b')], ['Distributed systems', S('\\bdistributed systems?\\b')],
  ['MongoDB', S('\\bmongo(db)?\\b')], ['Redis', S('\\bredis\\b')], ['NoSQL', S('\\bnosql\\b|\\bdynamodb\\b|\\bcassandra\\b')],
  // infra
  ['AWS', S('\\baws\\b|\\bamazon web services\\b|\\bec2\\b|\\bs3\\b|\\blambda\\b')], ['GCP', S('\\bgcp\\b|\\bgoogle cloud\\b')], ['Azure', S('\\bazure\\b')],
  ['Docker', S('\\bdocker\\b|\\bcontainers?\\b')], ['Kubernetes', S('\\bkubernetes\\b|\\bk8s\\b')], ['Terraform', S('\\bterraform\\b')],
  ['Linux', S('\\blinux\\b|\\bunix\\b')], ['Git', S('\\bgit\\b|\\bgithub\\b|\\bversion control\\b')], ['CI/CD', S('\\bci/cd\\b|\\bcontinuous integration\\b|\\bjenkins\\b|\\bgithub actions\\b|\\bazure devops\\b')],
  ['Testing / QA', S('\\bunit test|\\btest automation\\b|\\bpytest\\b|\\bjunit\\b|\\bplaywright\\b|\\bselenium\\b|\\bregression test')],
  ['Networking', S('\\btcp/ip\\b|\\bnetworking\\b|\\bnetwork protocols?\\b')], ['Operating systems', S('\\boperating systems?\\b|\\bkernel\\b')],
  ['Security', S('\\bsecurity\\b|\\bcyber|\\bvulnerab|\\bpen(etration)? test')], ['Cryptography', S('\\bcryptograph')],
  // ECE / hardware / embedded
  ['FPGA', S('\\bfpgas?\\b')], ['ASIC', S('\\basics?\\b')], ['RTL design', S('\\brtl\\b|\\bdigital design\\b|\\bdigital logic\\b')],
  ['Verification (UVM)', S('\\buvm\\b|\\bdesign verification\\b|\\bsystemverilog assertions\\b|\\bformal verification\\b')],
  ['Timing analysis', S('\\btiming (analysis|closure)\\b|\\bsta\\b')], ['Vivado', S('\\bvivado\\b')], ['Quartus', S('\\bquartus\\b')],
  ['Cadence', S('\\bcadence\\b|\\bvirtuoso\\b')], ['Synopsys', S('\\bsynopsys\\b|\\bvcs\\b|\\bdesign compiler\\b')],
  ['PCB design', S('\\bpcbs?\\b|\\baltium\\b|\\bkicad\\b|\\beagle\\b|\\bschematic')], ['SPICE', S('\\bl?t?spice\\b|\\bspectre\\b')],
  ['Analog circuits', S('\\banalog\\b|\\bmixed[- ]signal\\b|\\bop[- ]amps?\\b')], ['Power electronics', S('\\bpower electronics\\b|\\bdc[- ]dc\\b|\\binverters?\\b|\\bconverters?\\b')],
  ['Lab equipment', S('\\boscilloscopes?\\b|\\blogic analy[sz]er|\\bmultimeter|\\bspectrum analy[sz]er|\\bbench (test|equipment)')],
  ['Embedded C', S('\\bembedded c\\b|\\bembedded (software|systems?|firmware)\\b')], ['Firmware', S('\\bfirmware\\b')],
  ['Microcontrollers', S('\\bmicrocontrollers?\\b|\\bmcus?\\b|\\bstm32\\b|\\barduino\\b|\\besp32\\b|\\bnrf52\\b|\\bpic\\d*\\b')],
  ['ARM', S('\\barm cortex\\b|\\bcortex-m\\b|\\barm\\b(?= (processor|architecture|core))')], ['RTOS', S('\\brtos\\b|\\bfreertos\\b|\\bzephyr\\b|\\breal[- ]time operating')],
  ['Serial protocols (I2C/SPI/UART)', S('\\bi2c\\b|\\bspi\\b|\\buart\\b|\\bserial (protocols?|communication)\\b')], ['CAN bus', S('\\bcan bus\\b|\\bcan(-fd)?\\b(?= (bus|protocol|traces?|interface))')],
  ['Raspberry Pi', S('\\braspberry pi\\b')], ['Device drivers', S('\\bdevice drivers?\\b|\\blinux drivers?\\b|\\bbsp\\b')],
  ['Signal processing', S('\\bdsp\\b|\\bsignal processing\\b|\\bfilters? design\\b|\\bfft\\b')], ['RF / wireless', S('\\brf\\b|\\bantenna|\\bwireless\\b|\\blora\\b|\\bbluetooth\\b|\\bble\\b')],
  ['Control systems', S('\\bcontrol systems?\\b|\\bcontrols engineering\\b|\\bpid\\b|\\bfeedback control\\b')], ['Simulink', S('\\bsimulink\\b')], ['LabVIEW', S('\\blabview\\b')],
  ['HIL testing', S('\\bhil\\b|\\bhardware[- ]in[- ]the[- ]loop\\b')], ['Computer architecture', S('\\bcomputer architecture\\b|\\bcpu (design|architecture)\\b|\\bcache coherence\\b')],
  ['ROS', S('\\bros\\s?2?\\b')], ['SLAM / perception', S('\\bslam\\b|\\bperception\\b|\\blocalization\\b|\\bsensor fusion\\b')],
  ['Robotics', S('\\brobot(ic)?s?\\b|\\bros ?2\\b')], ['Semiconductors', S('\\bsemiconductors?\\b|\\bsilicon\\b|\\bwafer\\b')],
];

export function skillsIn(text: string | null | undefined): string[] {
  if (!text) return [];
  return SKILLS.filter(([, re]) => re.test(text)).map(([name]) => name);
}

// Domains: matched on company + title + first part of the JD, and on your profile.
const DOMAINS: [string, RegExp][] = [
  ['semiconductors', /\b(semiconductor|silicon|chip|asic|fpga|wafer|foundry|eda)\b/i],
  ['robotics / autonomy', /\b(robot\w*|autonom\w*|self[- ]driving|drone|uav|lidar)\b/i],
  ['automotive / EV', /\b(automotive|vehicle|ev\b|electric vehicle|battery|charging|car)\b/i],
  ['aerospace / defense', /\b(aerospace|defen[cs]e|satellite|space|avionics|missile|aircraft)\b/i],
  ['energy / power', /\b(energy|power grid|solar|utility|utilities|power systems|nuclear)\b/i],
  ['telecom / wireless', /\b(telecom|5g|wireless|rf|network(ing)? equipment|radio)\b/i],
  ['finance / trading', /\b(trading|fintech|quant\w*|bank|payments?|hedge fund|financial)\b/i],
  ['health / biotech / medical', /\b(health\w*|medical|biotech|clinical|pharma|hospital|genomic)\b/i],
  ['cloud / infrastructure', /\b(cloud|infrastructure|datacenter|data center|saas|platform)\b/i],
  ['AI research', /\b(ai research|machine learning research|foundation model|llm|frontier)\b/i],
  ['consumer devices', /\b(consumer electronics|wearable|smartphone|devices?|iot|smart home)\b/i],
  ['security', /\b(cyber\w*|security)\b/i],
  ['gaming / media', /\b(gam(e|ing)|graphics|media|streaming|entertainment)\b/i],
  ['e-commerce / retail tech', /\b(e-?commerce|marketplace|retail)\b/i],
];

const STOP = new Set(('about above after again against also among an and any are as at be because been before being below between both but by can ' +
  'could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it ' +
  'its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such ' +
  'than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which ' +
  'while who whom why will with would you your yours yourself yourselves within across using use used work working team teams role intern interns ' +
  'internship candidate candidates job jobs experience including include includes ability able strong skills skill knowledge understanding ' +
  'opportunity opportunities company new well help join looking etc must preferred required requirements qualifications responsibilities ' +
  'minimum years year plus bonus nice familiarity familiar excellent good great communication written verbal based may per like within ' +
  'currently pursuing degree program students student university graduate graduation summer fall spring winter 2026 2027 2028 ' +
  'world people make build building support provide ensure related relevant field fields equal employer status applicants applicant ' +
  'benefits salary pay hourly range location locations office hybrid remote onsite site week weeks month months day days time').split(/\s+/));

function words(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9+#./ -]/g, ' ').split(/[\s/]+/).map((w) => w.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w));
}
/** Crude stem so "designing"/"designed"/"designs" meet. */
const stem = (w: string) => w.replace(/(ing|ed|es|s|er|ers|ion|ions|ment|ments)$/, '').slice(0, 8);

// ---------------------------------------------------------------------------------------------
// Candidate (you)
// ---------------------------------------------------------------------------------------------
export interface Candidate {
  text: string;                 // everything, for skill and keyword lookups
  skills: Set<string>;
  stems: Set<string>;
  entries: { label: string; kind: 'experience' | 'project'; text: string }[];
  majors: string;               // "computer science; electrical engineering"
  degree: string;               // "B.S."
  gradYear: number | null;
  gpa: number | null;
  location: string;
  relocate: boolean;
  needsSponsorship: boolean;
  citizen: boolean | null;
}

/** Profile + any resume text (uploaded resume, portfolio resume.json, imports) → Candidate. */
export function buildCandidate(p: Profile | null | undefined, extraTexts: (string | null | undefined)[] = []): Candidate {
  const entries: Candidate['entries'] = [];
  for (const e of p?.experience ?? []) entries.push({ label: `${e.title} @ ${e.org}`, kind: 'experience', text: [e.title, e.org, ...(e.bullets ?? [])].join('\n') });
  for (const pr of p?.projects ?? []) entries.push({ label: pr.name, kind: 'project', text: [pr.name, (pr.tech ?? []).join(', '), ...(pr.bullets ?? [])].join('\n') });
  const skillLists = [...(p?.skills?.languages ?? []), ...(p?.skills?.frameworks ?? []), ...(p?.skills?.tools ?? []),
    ...(p?.skills?.groups ?? []).flatMap((g) => [g.label, ...g.items])];
  const edu = p?.education ?? [];
  const extra = extraTexts.filter(Boolean).join('\n');
  // The extra texts (a resume) may hold entries Profile doesn't: count each paragraph as an experience-ish entry.
  if (!entries.length && extra) for (const para of extra.split(/\n\s*\n/).filter((x) => x.trim().length > 60).slice(0, 12)) entries.push({ label: para.trim().split('\n')[0].slice(0, 60), kind: 'experience', text: para });
  const text = [skillLists.join(', '), entries.map((e) => e.text).join('\n'),
    edu.map((e) => [e.degree, e.major, e.minor, ...(e.coursework ?? [])].join(' ')).join('\n'), (p?.talking_points ?? []).join('\n'), extra].join('\n');
  const wa = p?.work_authorization;
  const gpa = Number.parseFloat(String(edu[0]?.gpa ?? ''));
  return {
    text,
    skills: new Set(skillsIn(text)),
    stems: new Set(words(text).map(stem)),
    entries,
    majors: edu.flatMap((e) => [e.major, e.minor]).filter(Boolean).join('; ').toLowerCase(),
    degree: edu[0]?.degree ?? '',
    gradYear: edu[0]?.grad_year ?? null,
    gpa: Number.isFinite(gpa) ? gpa : null,
    location: p?.location ?? '',
    relocate: p?.willing_to_relocate !== false,
    needsSponsorship: !!(wa?.needs_sponsorship_now || wa?.needs_sponsorship_future),
    citizen: wa?.citizen ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------------------------
export interface FitBucket { key: keyof FitWeights; label: string; max: number; points: number; evidence: string[] }
export interface FitResult {
  score: number;
  buckets: FitBucket[];
  matched: string[];        // JD skills you have
  missing: string[];        // JD skills you don't show
  red_flags: string[];
}

export interface FitJob {
  company: string; role: string; location?: string | null; jd_text?: string | null; season?: string | null;
  terms?: string[] | null; degrees?: string[] | null; no_sponsorship?: boolean | null; citizenship_required?: boolean | null; pay?: string | null;
}

const PREFERRED_LINE = /\b(preferred|nice[- ]to[- ]have|bonus|a plus|is a plus|desired|desirable|familiarity|exposure to|ideally)\b/i;
const MAJORS: [string, RegExp][] = [
  ['computer science', /\bcomputer science\b|\bcs\b(?= (or|and|,|\/|degree|major|student))/i],
  ['computer engineering', /\bcomputer engineering\b|\bce\b(?= (or|and|,|\/|degree))/i],
  ['electrical engineering', /\belectrical (and computer )?engineering\b|\b(ee|ece)\b(?= (or|and|,|\/|degree|major|student))/i],
  ['data science', /\bdata science\b/i], ['statistics', /\bstatistics\b/i], ['mathematics', /\b(applied )?math(ematics)?\b/i],
  ['physics', /\bphysics\b/i], ['mechanical engineering', /\bmechanical engineering\b/i], ['information science', /\binformation (science|systems)\b/i],
];

const pct = (x: number) => Math.max(0, Math.min(1, x));

/** Splits a JD into required and preferred lines (by the line or the section it sits in). */
function splitJd(jd: string): { required: string; preferred: string } {
  const req: string[] = [], pref: string[] = [];
  let inPref = false;
  for (const line of jd.split('\n')) {
    const header = line.trim().length < 80 && /:\s*$|^#+|^[A-Z][A-Za-z ,'&/]+$/.test(line.trim());
    if (header) inPref = PREFERRED_LINE.test(line);
    (inPref || PREFERRED_LINE.test(line) ? pref : req).push(line);
  }
  return { required: req.join('\n'), preferred: pref.join('\n') };
}

export function scoreFit(job: FitJob, me: Candidate, w: FitWeights = DEFAULT_FIT_WEIGHTS, opts: { wantedTerms?: string[] } = {}): FitResult {
  const jd = job.jd_text ?? '';
  const titleAndJd = `${job.role}\n${jd}`;
  const buckets: FitBucket[] = [];
  // Title only (most curated lists have no description): pull each bucket halfway to neutral so a
  // one-word title match can't look like a perfect fit. Scores firm up once the description arrives.
  const titleOnly = jd.trim().length < 200;
  const add = (key: keyof FitWeights, frac: number, evidence: string[]) => {
    const f = titleOnly && key !== 'logistics' ? 0.5 + (pct(frac) - 0.5) * 0.6 : pct(frac);
    buckets.push({ key, label: FIT_LABELS[key], max: w[key], points: Math.round(w[key] * f * 10) / 10, evidence });
  };

  // 1) Skills and tools: required skills count double.
  const { required, preferred } = splitJd(jd);
  const reqSkills = new Set(skillsIn(`${job.role}\n${required}`));
  const prefSkills = new Set(skillsIn(preferred).filter((s) => !reqSkills.has(s)));
  const all = [...reqSkills, ...prefSkills];
  const matched = all.filter((s) => me.skills.has(s));
  const missing = all.filter((s) => !me.skills.has(s));
  if (all.length) {
    const got = [...reqSkills].filter((s) => me.skills.has(s)).length * 2 + [...prefSkills].filter((s) => me.skills.has(s)).length;
    const of = reqSkills.size * 2 + prefSkills.size;
    // Most interns don't have everything; 70% of the weighted list counts as full marks.
    add('skills', got / of / 0.7, [
      matched.length ? `You have: ${matched.slice(0, 10).join(', ')}` : 'None of the listed tools appear in your profile',
      ...(missing.length ? [`Not shown: ${missing.slice(0, 8).join(', ')}`] : []),
    ]);
  } else {
    add('skills', 0.5, ['The posting names no specific tools (neutral)']);
  }

  // 2) Relevant experience: entries in the same field as the role, or sharing 2+ of its skills.
  const cls = classifyRole(job.role);
  const fieldRe = cls.field ? FIELDS.find(([f]) => f === cls.field)?.[1] : undefined;
  const jdSkillList = all.length ? all : skillsIn(job.role);
  const relevant = me.entries.filter((e) => (fieldRe && fieldRe.test(e.text))
    || jdSkillList.filter((s) => SKILLS.find(([n]) => n === s)![1].test(e.text)).length >= 2);
  const expPts = relevant.reduce((a, e) => a + (e.kind === 'experience' ? 1 : 0.6), 0);
  const ev2 = relevant.slice(0, 3).map((e) => `${e.kind === 'experience' ? 'Experience' : 'Project'}: ${e.label}`);
  const yrs = jd.match(/\b(\d{1,2})\+?\s*(?:-\s*\d+\s*)?years?\b[^.\n]{0,40}\b(experience|industry)\b/i);
  let expFrac = expPts / 2;
  if (yrs && Number(yrs[1]) >= 2) { expFrac *= 0.6; ev2.push(`Asks for ${yrs[0].trim()}`); }
  add('experience', expFrac, ev2.length ? ev2 : [`No ${cls.field ?? 'related'} experience or projects in your profile yet`]);

  // 3) Responsibilities: share of the JD's key words that also appear in your bullets.
  const jdWords = words(jd || job.role);
  const freq = new Map<string, number>();
  for (const x of jdWords) freq.set(stem(x), (freq.get(stem(x)) ?? 0) + 1);
  const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k]) => k);
  const hit = top.filter((k) => me.stems.has(k));
  if (top.length >= 3) {
    add('responsibilities', (hit.length / top.length) / 0.5, [`${hit.length} of the posting's ${top.length} key terms appear in your bullets`]);
  } else add('responsibilities', 0.5, ['Too little description to compare (neutral)']);

  // 4) Education: major, degree level, graduation year, GPA.
  const ev4: string[] = [];
  let edu = 0;
  const wantMajors = MAJORS.filter(([, re]) => re.test(jd)).map(([m]) => m);
  if (!wantMajors.length) edu += 0.4;
  else if (wantMajors.some((m) => me.majors.includes(m) || (m === 'computer engineering' && me.majors.includes('electrical')))) { edu += 0.4; ev4.push(`Major fits (${wantMajors.join(', ')})`); }
  else { edu += 0.1; ev4.push(`Asks for ${wantMajors.join(', ')}`); }
  const g = gradOnly(job);
  if (g.gradOnly) ev4.push(`Master's/PhD only: ${g.why}`); else edu += 0.3;
  const gradYears = [...jd.matchAll(/\bgraduat\w*[^.\n]{0,60}?\b(20\d{2})\b(?:\s*(?:-|–|and|to|or)\s*\w*\s*(20\d{2}))?/gi)].flatMap((m) => [m[1], m[2]]).filter(Boolean).map(Number);
  if (!gradYears.length || me.gradYear == null) edu += 0.2;
  else {
    const lo = Math.min(...gradYears), hi = Math.max(...gradYears);
    if (me.gradYear >= lo && me.gradYear <= hi) { edu += 0.2; ev4.push(`Graduation ${me.gradYear} is in range`); }
    else ev4.push(`Asks for graduation ${lo === hi ? lo : `${lo}–${hi}`}; yours is ${me.gradYear}`);
  }
  const gpaReq = jd.match(/\b([2-3]\.\d{1,2})\s*(\/\s*4(\.0)?)?\s*(gpa|cumulative|or (higher|above|better))|\bgpa\b[^.\n]{0,25}?\b([2-3]\.\d{1,2})/i);
  const minGpa = gpaReq ? Number(gpaReq[1] ?? gpaReq[6]) : null;
  if (minGpa == null || me.gpa == null || me.gpa >= minGpa) { edu += 0.1; if (minGpa) ev4.push(`GPA minimum ${minGpa}`); }
  else ev4.push(`GPA minimum ${minGpa}; yours is ${me.gpa}`);
  add('education', edu, ev4.length ? ev4 : ['No specific education requirements']);

  // 5) Domain / industry.
  const head = `${job.company}\n${job.role}\n${jd.slice(0, 1500)}`;
  const jobDomains = DOMAINS.filter(([, re]) => re.test(head)).map(([d]) => d);
  const mine = jobDomains.filter((d) => DOMAINS.find(([n]) => n === d)![1].test(me.text));
  if (!jobDomains.length) add('domain', 0.5, ['Industry not clear (neutral)']);
  else if (mine.length) add('domain', 1, [`You have ${mine.join(', ')} work`]);
  else add('domain', 0.2, [`New industry for you: ${jobDomains.slice(0, 3).join(', ')}`]);

  // 6) Logistics: location, visa, term.
  const ev6: string[] = [];
  let lg = 0;
  const loc = job.location ?? '';
  const myState = me.location.match(/,\s*([A-Z]{2})\b/)?.[1];
  if (/remote/i.test(loc)) { lg += 0.4; ev6.push('Remote'); }
  else if (myState && new RegExp(`\\b${myState}\\b`).test(loc)) { lg += 0.4; ev6.push(`In ${myState}`); }
  else if (me.relocate || !loc) lg += 0.32;
  else { lg += 0.15; ev6.push(`Relocation to ${loc}`); }
  const sig = sponsorshipSignals(jd);
  const noSpon = !!job.no_sponsorship || sig.noSponsorship;
  const citizen = !!job.citizenship_required || sig.citizenship;
  if (noSpon && me.needsSponsorship) ev6.push('Says no visa sponsorship (you will need it later)');
  else if (citizen && me.citizen !== true) ev6.push('US citizens only');
  else lg += 0.4;
  const { terms } = jobTerms(job);
  const wanted = opts.wantedTerms ?? [];
  if (terms.length && (!wanted.length || terms.some((t) => wanted.includes(t)))) { lg += 0.2; ev6.push(terms.join(' / ')); }
  else if (!terms.length) { lg += 0.1; ev6.push('Term not stated'); }
  add('logistics', lg, ev6);

  // Red flags
  const flags: string[] = [];
  let minus = 0;
  if (/\b(senior|staff|principal|lead|manager)\b/i.test(job.role) && !/\bintern/i.test(job.role)) { flags.push('Senior-level title'); minus += 6; }
  if (yrs && Number(yrs[1]) >= 3) { flags.push(`Asks for ${yrs[1]}+ years`); minus += 4; }
  if (/\bunpaid\b|\bno (compensation|pay)\b|\bvolunteer\b/i.test(titleAndJd)) { flags.push('Unpaid'); minus += 5; }
  if (g.gradOnly) { flags.push("Master's/PhD only"); minus += 10; }
  minus = Math.min(w.red_flags, minus);

  if (titleOnly) buckets[0].evidence.unshift('Only the title is known so far, so this is a rough estimate');
  const max = buckets.reduce((a, b) => a + b.max, 0) || 1;
  const raw = buckets.reduce((a, b) => a + b.points, 0) / max * 100 - minus;
  return { score: Math.max(0, Math.min(100, Math.round(raw))), buckets, matched, missing, red_flags: flags };
}

export type { Field };
