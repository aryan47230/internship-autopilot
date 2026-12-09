/** Shape of profile.data (spec 2: single source of truth for all generated content). */
export interface Profile {
  name: { first: string; last: string; preferred?: string };
  email: string;
  phone?: string;
  location?: string;                 // "Champaign, IL"
  willing_to_relocate?: boolean;
  links: { linkedin?: string; github?: string; portfolio?: string; other?: string[] };
  education: {
    school: string; degree: string; major: string; minor?: string;
    location?: string;                // "Urbana-Champaign, IL"
    start?: string;                   // "Aug 2024"
    grad_month: string;               // "May"
    grad_year: number;                // 2028
    gpa?: string;                     // only entered if you want it shared
    coursework?: string[];
  }[];
  work_authorization: {
    authorized_us: boolean;           // legally authorized to work in the US
    needs_sponsorship_now: boolean;
    needs_sponsorship_future: boolean;
    citizen?: boolean;
    clearance?: string | null;        // e.g. null, "Secret"
  };
  skills: {
    languages: string[]; frameworks?: string[]; tools?: string[];
    /** Optional labeled rows for the resume ("Embedded and Firmware: ..."). Used instead of the three lists when set. */
    groups?: { label: string; items: string[] }[];
  };
  experience: { org: string; title: string; start: string; end: string; location?: string; bullets: string[] }[];
  projects: { name: string; link?: string; tech?: string[]; bullets: string[] }[];
  talking_points?: string[];          // things you'd like to mention when relevant
  /** EEO answers used verbatim (rule 4). Default: decline. */
  eeo_defaults: { gender?: string; race_ethnicity?: string; hispanic_latino?: string; veteran?: string; disability?: string; sexual_orientation?: string; transgender?: string };
  /** Exact attestation texts you've pre-approved (rule 4). */
  approved_attestations?: string[];
  start_availability?: string;        // "May 2027"
  how_did_you_hear?: string;          // "Online job board"
}

export const DECLINE = 'Decline to self-identify';

/** Standard form fields filled from Profile directly (no model involved). */
export function baseFieldValues(p: Profile): Record<string, string> {
  const edu = p.education[0];
  const out: Record<string, string> = {
    'First Name': p.name.preferred ?? p.name.first,
    'Legal First Name': p.name.first,
    'Last Name': p.name.last,
    'Full Name': `${p.name.preferred ?? p.name.first} ${p.name.last}`,
    Email: p.email,
  };
  if (p.phone) out.Phone = p.phone;
  if (p.location) out.Location = p.location;
  if (p.links.linkedin) out['LinkedIn'] = p.links.linkedin;
  if (p.links.github) out['GitHub'] = p.links.github;
  if (p.links.portfolio) out['Website'] = p.links.portfolio;
  if (edu) {
    out.School = edu.school;
    out.Degree = edu.degree;
    out.Discipline = edu.major;
    out['Graduation Date'] = `${edu.grad_month} ${edu.grad_year}`;
    out['Graduation Year'] = String(edu.grad_year);
    if (edu.gpa) out.GPA = edu.gpa;
  }
  if (p.start_availability) out['Start Date'] = p.start_availability;
  if (p.how_did_you_hear) out['How did you hear about us?'] = p.how_did_you_hear;
  out['Current Company'] = edu?.school ?? '';
  return out;
}

/** Deterministic answers for authorization questions (rule 5: never claim what Profile doesn't support). */
export function authorizationAnswer(question: string, p: Profile): string | null {
  const q = question.toLowerCase();
  const wa = p.work_authorization;
  if (/clearance/.test(q)) return wa.clearance ? `Yes (${wa.clearance})` : 'No';
  if (/sponsor/.test(q)) {
    if (/future|will you now or in the future|now or in the future/.test(q)) return wa.needs_sponsorship_now || wa.needs_sponsorship_future ? 'Yes' : 'No';
    return wa.needs_sponsorship_now ? 'Yes' : 'No';
  }
  if (/citizen/.test(q)) return wa.citizen === undefined ? null : wa.citizen ? 'Yes' : 'No';
  if (/authori[sz]ed to work|legally (authorized|eligible)|eligible to work/.test(q)) return wa.authorized_us ? 'Yes' : 'No';
  return null;
}

export function eeoAnswer(question: string, p: Profile): string {
  const q = question.toLowerCase();
  const e = p.eeo_defaults ?? {};
  if (/hispanic|latino/.test(q)) return e.hispanic_latino ?? DECLINE;
  if (/race|ethnic/.test(q)) return e.race_ethnicity ?? DECLINE;
  if (/transgender/.test(q)) return e.transgender ?? DECLINE;
  if (/sexual orientation/.test(q)) return e.sexual_orientation ?? DECLINE;
  if (/gender|sex\b|pronoun/.test(q)) return e.gender ?? DECLINE;
  if (/veteran/.test(q)) return e.veteran ?? DECLINE;
  if (/disabilit/.test(q)) return e.disability ?? DECLINE;
  return DECLINE;
}

export function normalizeQuestion(q: string): string {
  return q.toLowerCase().replace(/\*|\(required\)|\(optional\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
