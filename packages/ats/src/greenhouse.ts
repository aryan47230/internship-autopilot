import { cleanLabel } from './page.ts';
import type { Control, Field, FieldType, Section } from './types.ts';

/**
 * Greenhouse publishes every question, with its choices, for each public posting:
 *   GET https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{id}?questions=true
 * The page adds what the schema leaves out (country, city, education rows) and the real selectors.
 */
export const greenhouseSchemaUrl = (board: string, jobId: string) =>
  `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${encodeURIComponent(jobId)}?questions=true`;

interface SchemaField { key: string; label: string; type: FieldType; required: boolean; options: string[] | null; section: Section }

const TYPES: Record<string, FieldType> = {
  input_text: 'text', input_file: 'file', textarea: 'textarea',
  multi_value_single_select: 'combobox', multi_value_multi_select: 'checkbox',
};
const BASIC = new Set(['first_name', 'last_name', 'preferred_name', 'email', 'phone', 'resume', 'cover_letter']);

export function parseGreenhouseSchema(json: any): SchemaField[] {
  const out: SchemaField[] = [];
  const add = (q: any, section: Section) => {
    // "Resume" arrives as a file field plus a paste-as-text twin; the file is the one we fill.
    const f = (q.fields ?? []).find((x: any) => x.type === 'input_file') ?? q.fields?.[0];
    if (!f || f.type === 'input_hidden') return;
    const options = (f.values ?? []).map((v: any) => String(v.label).trim());
    out.push({
      key: f.name, label: cleanLabel(String(q.label ?? f.name)), type: TYPES[f.type] ?? 'text', required: !!q.required,
      options: options.length ? options : null, section: BASIC.has(f.name) ? 'basic' : section,
    });
  };
  for (const q of json.questions ?? []) add(q, 'question');
  for (const c of json.compliance ?? []) for (const q of c.questions ?? []) add(q, 'demographic');
  for (const q of json.demographic_questions?.questions ?? []) {
    out.push({
      key: String(q.id), label: cleanLabel(String(q.label)), type: TYPES[q.type] ?? 'text', required: !!q.required,
      options: (q.answer_options ?? []).map((a: any) => String(a.label).trim()), section: 'demographic',
    });
  }
  return out;
}

const keyOf = (c: Control) => c.name ?? c.id ?? c.selector;
const DEMOGRAPHIC_IDS = /^(gender|race|hispanic_ethnicity|veteran_status|disability_status)$/;
const EDUCATION_IDS = /^(school|degree|discipline|start-month|start-year|end-month|end-year)--\d+$/;

export function mergeGreenhouse(schema: SchemaField[], controls: Control[]): Field[] {
  const used = new Set<Control>();
  const fields: Field[] = schema.map((s) => {
    const c = controls.find((x) => !used.has(x) && (x.id === s.key || x.name === s.key));
    if (c) used.add(c);
    return {
      key: s.key, label: s.label, type: c?.type ?? s.type, required: s.required || !!c?.required,
      options: s.options ?? c?.options ?? null, section: s.section, selector: c?.selector ?? null, seenIn: c ? 'both' : 'schema',
    };
  });
  for (const c of controls) {
    if (used.has(c)) continue;
    const id = c.id ?? '';
    fields.push({
      key: keyOf(c), label: cleanLabel(c.label), type: c.type, required: c.required, options: c.options, selector: c.selector, seenIn: 'page',
      section: EDUCATION_IDS.test(id) ? 'education' : DEMOGRAPHIC_IDS.test(id) ? 'demographic' : /^(country|candidate-location)$/.test(id) || BASIC.has(id) ? 'basic' : 'question',
    });
  }
  return fields;
}
