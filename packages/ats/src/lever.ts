import type { Page } from 'playwright';
import { cleanLabel } from './page.ts';
import type { Control, Field, FieldType } from './types.ts';

/**
 * Lever names custom questions "cards[<id>][field0]" and ships the real wording as JSON in a hidden
 * "cards[<id>][baseTemplate]" input beside them.
 */
export interface LeverTemplate { prefix: string; template: { text?: string; fields?: { text?: string; type?: string; required?: boolean; options?: { text: string }[] }[] } }

const TEMPLATE_NAME = /^((?:cards|surveysResponses)\[[^\]]+\])\[baseTemplate\]$/;

export async function readLeverTemplates(page: Page): Promise<{ templates: LeverTemplate[]; unreadable: number }> {
  const raw = await page.$$eval('input[type=hidden][name$="[baseTemplate]"]', (els) => els.map((e) => [e.getAttribute('name') ?? '', (e as HTMLInputElement).value]));
  const templates: LeverTemplate[] = [];
  let unreadable = 0;
  for (const [name, value] of raw) {
    const prefix = name.match(TEMPLATE_NAME)?.[1];
    try { if (prefix) templates.push({ prefix, template: JSON.parse(value) }); else unreadable++; } catch { unreadable++; }
  }
  return { templates, unreadable };
}

const TYPES: Record<string, FieldType> = {
  text: 'text', textarea: 'textarea', dropdown: 'select', university: 'combobox',
  'multiple-choice': 'radio', 'multiple-select': 'checkbox', 'file-upload': 'file',
};

export function mergeLever(templates: LeverTemplate[], controls: Control[]): Field[] {
  const custom = new Map<string, Omit<Field, 'selector' | 'seenIn'>>();
  for (const { prefix, template } of templates) {
    (template.fields ?? []).forEach((f, i) => {
      const key = `${prefix}[field${i}]`;
      custom.set(key, {
        key, label: cleanLabel(f.text ?? template.text ?? key), type: TYPES[f.type ?? ''] ?? 'text', required: !!f.required,
        options: f.options?.length ? f.options.map((o) => o.text.trim()) : null,
        section: prefix.startsWith('surveys') ? 'demographic' : 'question',
      });
    });
  }
  const fields: Field[] = [];
  const placed = new Set<string>();
  // University fields are drawn as an unnamed search box. Pair them in page order, only when the counts agree.
  const boxes = controls.filter((c) => !c.name && c.type === 'combobox');
  const schools = [...custom.values()].filter((f) => f.type === 'combobox' && !controls.some((c) => c.name === f.key));
  const pair = new Map(boxes.length === schools.length ? boxes.map((b, i) => [b, schools[i].key] as const) : []);
  for (const c of controls) {
    const key = pair.get(c) ?? c.name ?? c.id ?? c.selector;
    // Survey controls carry an extra "[responses]" segment in their names.
    const known = custom.get(key) ?? custom.get(key.replace('[responses]', ''));
    if (known) {
      if (placed.has(known.key)) continue;
      placed.add(known.key);
      // The page wins on widget type (what to click); the template wins on wording.
      fields.push({ ...known, type: c.type, required: known.required || c.required, options: known.options ?? c.options, selector: c.selector, seenIn: 'both' });
      continue;
    }
    if (c.id === 'customPronounsOption') continue;  // part of the pronouns group
    fields.push({
      key, label: cleanLabel(c.label), type: c.type, required: c.required, options: c.options, selector: c.selector, seenIn: 'page',
      section: /^(eeo|surveysResponses)\[|^pronouns$/.test(key) ? 'demographic' : /^(cards|consent)\[/.test(key) ? 'question' : 'basic',
    });
  }
  for (const [key, f] of custom) if (!placed.has(key)) fields.push({ ...f, selector: null, seenIn: 'schema' });
  return fields;
}
