import { ATTESTATION_PATTERNS, baseFieldValues, eeoAnswer, EEO_PATTERNS, type Profile } from '@autopilot/core';
import type { Field, Mapped } from './types.ts';

/**
 * Decide each field's value from the saved profile only. Anything that would be a guess, a legal
 * statement or a consent goes to "needs_you" when it is required, and stays blank when it isn't.
 */
export interface MapInput { fields: Field[]; profile: Profile; location: string | null; hasResume: boolean; hasCoverLetter?: boolean }

const norm = (s: string) => s.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const DECLINE = /\b(decline|prefer not|(do not|dont) (wish|want)|choose not|not to (say|answer|disclose))\b/;

/** One clear match, or null. Never a "closest" guess. */
export function chooseOption(options: string[], wanted: string): string | null {
  const w = norm(wanted);
  if (!w) return null;
  const only = (hits: string[]) => (hits.length === 1 ? hits[0] : null);
  const exact = options.filter((o) => norm(o) === w);
  if (exact.length) return exact[0];
  if (w === 'yes' || w === 'no') return only(options.filter((o) => norm(o).split(' ')[0] === w));
  if (DECLINE.test(w)) return only(options.filter((o) => DECLINE.test(norm(o))));
  if (w.length < 4) return null;
  return only(options.filter((o) => ` ${norm(o)} `.includes(` ${w} `)));
}

const STATES = 'AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC';
/** True only when every listed location is in the US ("New York, NY; London" is not). */
export function isUsLocation(s: string | null): boolean {
  const places = (s ?? '').split(/[;|/]/).map((p) => p.trim()).filter(Boolean);
  return places.length > 0 && places.every((p) =>
    !/\bcanada\b|,\s*(ON|BC|QC|AB|MB|SK|NS|NB)\b/i.test(p)
    && (/\b(united states|u\.?s\.?a?)(?=\W|$)/i.test(p) || new RegExp(`,\\s*(${STATES})\\b`).test(p)));
}

type Answer = { value: string; why: string } | { ask: string } | null;

/** Work authorization and sponsorship. Null when the question is about something else. */
export function workAuthAnswer(label: string, location: string | null, p: Profile): Answer {
  const q = label.toLowerCase();
  const wa = p.work_authorization;
  const sponsor = /sponsor/.test(q);
  const authorized = /authori[sz]ed to work|(legally )?eligible to work|right to work|work authori[sz]ation/.test(q);
  if (!sponsor && !authorized) return null;
  // The profile records US status only.
  const namesUs = /united states|\bu\.?s\.?a?(?=\W|$)/.test(q);
  if (!namesUs && !isUsLocation(location)) return { ask: `the job is in ${location ?? 'an unknown country'} and your profile only covers the US` };
  const ever = wa.needs_sponsorship_now || wa.needs_sponsorship_future;
  if (authorized && /without\b.*sponsor/.test(q)) return { value: wa.authorized_us && !ever ? 'Yes' : 'No', why: 'work authorization and sponsorship in your profile' };
  if (sponsor) {
    if (!/^(will|do|does|would|are) you\b|require/.test(q)) return { ask: 'unusual sponsorship wording' };
    if (/future|at any (point|time)|ever\b/.test(q)) return { value: ever ? 'Yes' : 'No', why: 'sponsorship in your profile (now or later)' };
    if (wa.needs_sponsorship_now === wa.needs_sponsorship_future) return { value: ever ? 'Yes' : 'No', why: 'sponsorship in your profile' };
    return { ask: "it doesn't say whether it means now or later, and your profile differs" };
  }
  if (!/authori[sz]ed to work|eligible to work|right to work/.test(q)) return { ask: 'unusual work-authorization wording' };
  return { value: wa.authorized_us ? 'Yes' : 'No', why: 'work authorization in your profile' };
}

/** Platform names we know, then question wording, to a key of baseFieldValues(). */
const KEYS: Record<string, string> = {
  first_name: 'Legal First Name', last_name: 'Last Name', preferred_name: 'First Name', email: 'Email', phone: 'Phone',
  name: 'Full Name', org: 'Current Company', 'candidate-location': 'Location', location: 'Location',
  'urls[LinkedIn]': 'LinkedIn', 'urls[GitHub]': 'GitHub', 'urls[Portfolio]': 'Website',
  'school--0': 'School', 'degree--0': 'Degree', 'discipline--0': 'Discipline', 'end-year--0': 'Graduation Year',
};
const LABELS: [RegExp, string][] = [
  [/^linkedin( profile| url)*$/, 'LinkedIn'], [/^github( profile| url)*$/, 'GitHub'], [/^(personal )?(website|portfolio)( url)?$/, 'Website'],
  [/^(which|what) (school|university|college)\b|^(school|university|college)$|^which university are you currently attending/, 'School'],
  [/^(current )?(gpa|cumulative gpa)$/, 'GPA'],
  [/graduation month|intended graduation month/, 'grad_month'],
  [/(what|which) year (will|do) you (expect to )?graduate|graduation year/, 'Graduation Year'],
  [/^when (are|do|will) you (graduating|graduate|expect to graduate)|^(expected )?graduation date$/, 'Graduation Date'],
  [/how (did|have) you (hear|heard)|how you heard/, 'How did you hear about us?'],
];
const CONSENT = /\b(consent|acknowledge|i (understand|confirm|agree|certify)|privacy policy|text messages?|terms)\b/i;

export function mapFields(i: MapInput): Mapped[] {
  const base: Record<string, string> = { ...baseFieldValues(i.profile) };
  const edu = i.profile.education[0];
  if (edu) base.grad_month = edu.grad_month;

  return i.fields.map((field): Mapped => {
    const giveUp = (why: string): Mapped => ({ field, decision: field.required ? 'needs_you' : 'leave_blank', value: null, why });
    const use = (value: string, why: string): Mapped => {
      if (field.options) {
        const opt = chooseOption(field.options, value);
        return opt ? { field, decision: 'fill', value: opt, why } : giveUp(`no single choice matches "${value}"`);
      }
      return { field, decision: 'fill', value, why: field.type === 'combobox' ? `${why}; choices load as you type, so check the pick` : why };
    };
    const label = field.label.toLowerCase();
    if (!field.selector) return giveUp('not on the page yet; it may appear after another answer');

    if (field.type === 'file') {
      if (field.key === 'resume' || /\b(resume|cv)\b/.test(label)) return i.hasResume ? { field, decision: 'fill', value: '@resume', why: 'tailored resume PDF' } : { ...giveUp('no resume PDF yet'), decision: 'needs_you' };
      if (/cover/.test(label) && i.hasCoverLetter) return { field, decision: 'fill', value: '@cover_letter', why: 'cover letter PDF' };
      return giveUp('no file for this');
    }
    if (field.section === 'demographic' || (field.section === 'question' && EEO_PATTERNS.test(label) && !/pronounc|pronunciation/.test(label))) {
      if (field.type === 'checkbox' || field.type === 'text') return giveUp('demographic question without a decline choice');
      return use(eeoAnswer(field.label, i.profile), 'your saved demographic answer, or decline');
    }
    if (field.section === 'question') {
      if (ATTESTATION_PATTERNS.test(label) || CONSENT.test(label) || field.options?.length === 1) return giveUp('a consent or legal statement');
      const auth = workAuthAnswer(field.label, i.location, i.profile);
      if (auth) return 'ask' in auth ? giveUp(auth.ask) : use(auth.value, auth.why);
    }
    const key = KEYS[field.key] ?? LABELS.find(([re]) => re.test(label))?.[1];
    if (key && base[key]) return use(base[key], 'your profile');
    if (key) return giveUp(`your profile has no ${key === 'grad_month' ? 'graduation month' : key}`);
    if (field.key === 'country' && isUsLocation(i.profile.location ?? null)) return use('United States', 'your location');
    if (field.key === 'end-month--0' && edu) return use(edu.grad_month, 'your profile');
    return giveUp('no saved answer');
  });
}
