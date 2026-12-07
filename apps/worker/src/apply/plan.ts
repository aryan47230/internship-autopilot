/**
 * Map discovered form fields → values. Pure function; the same plan is used for
 * the dry run and the submit run, so what you approved is what gets sent.
 */
import { ATTESTATION_PATTERNS, authorizationAnswer, CLAIM_PATTERNS, EEO_PATTERNS, eeoAnswer, normalizeQuestion, type Profile } from '@autopilot/core';
import type { Assignment, FormField } from './types.ts';

/** Label patterns → key in field_values. Order matters (first match wins). */
const STANDARD: [RegExp, string][] = [
  [/^(legal )?first name|^given name|^first$/, 'First Name'],
  [/^preferred (first )?name/, 'First Name'],
  [/^(legal )?last name|^family name|^surname|^last$/, 'Last Name'],
  [/^(full )?name$|^your name$/, 'Full Name'],
  [/^e-?mail( address)?$/, 'Email'],
  [/^(phone|mobile|cell)( number)?$/, 'Phone'],
  [/^(current )?location$|^city$|where are you (currently )?(located|based)/, 'Location'],
  [/linkedin/, 'LinkedIn'],
  [/github/, 'GitHub'],
  [/portfolio|personal (web)?site|^website$|^other website/, 'Website'],
  [/^(school|university|college)( name)?$|^current school/, 'School'],
  [/^degree$|degree (type|level)|highest degree/, 'Degree'],
  [/^(discipline|major|field of study)/, 'Discipline'],
  [/graduation (date|month)|expected graduation$|when do you (expect to )?graduate/, 'Graduation Date'],
  [/graduation year/, 'Graduation Year'],
  [/^gpa|cumulative gpa/, 'GPA'],
  [/start date|when can you start|earliest start/, 'Start Date'],
  [/how did you hear/, 'How did you hear about us?'],
  [/^(current )?(company|employer|organization)$|^org$/, 'Current Company'],
];

const clean = (s: string) => s.toLowerCase().replace(/\*|✱|\(required\)|\(optional\)/g, '').replace(/\s+/g, ' ').trim();

export interface PlanInput {
  fields: FormField[];
  field_values: Record<string, string>;
  answers: Record<string, string>;
  cover_letter: string | null;
  profile: Profile;
  hasResume: boolean;
}

export interface Plan { assignments: Assignment[]; unfilledRequired: string[]; unknownQuestions: string[] }

export function planFill(i: PlanInput): Plan {
  const answers = new Map(Object.entries(i.answers).map(([q, a]) => [normalizeQuestion(q), a]));
  const assignments: Assignment[] = [];
  const unfilled: string[] = [];
  const unknown: string[] = [];

  for (const f of i.fields) {
    const label = clean(f.label);
    let value: string | null = null;
    let source: Assignment['source'] = 'none';

    if (f.type === 'file') {
      if (/resume|cv\b|curriculum/.test(label)) { value = i.hasResume ? '@resume' : null; source = 'file'; }
      else if (/cover/.test(label)) { value = i.cover_letter ? '@cover_letter' : null; source = 'file'; }
    } else if (/cover letter/.test(label) && f.type === 'textarea') {
      value = i.cover_letter; source = 'packet';
    } else if (f.type === 'email') {
      value = i.field_values.Email ?? null; source = 'profile';
    } else if (f.type === 'tel') {
      value = i.field_values.Phone ?? null; source = 'profile';
    } else if (EEO_PATTERNS.test(label)) {
      value = eeoAnswer(f.label, i.profile); source = 'profile';
    } else if (ATTESTATION_PATTERNS.test(label) && !answers.has(normalizeQuestion(f.label))) {
      value = null; // rule 4: never auto-attest
    } else {
      const std = STANDARD.find(([re]) => re.test(label));
      if (std && i.field_values[std[1]] !== undefined) { value = i.field_values[std[1]]; source = 'profile'; }
      else if (answers.has(normalizeQuestion(f.label))) {
        const a = answers.get(normalizeQuestion(f.label))!;
        value = /\[NEEDS INPUT/i.test(a) ? null : a; source = 'packet';
      } else if (CLAIM_PATTERNS.test(label)) {
        value = authorizationAnswer(f.label, i.profile); source = value ? 'profile' : 'none';
      } else if (f.label && f.type !== 'checkbox' && !std) {
        // A question we have no answer for. Optional ones are left blank; required ones block.
        unknown.push(f.label);
      }
    }
    if ((value == null || value === '') && f.required) unfilled.push(f.label);
    assignments.push({ field: f, value, source });
  }
  return { assignments, unfilledRequired: unfilled, unknownQuestions: unknown };
}
