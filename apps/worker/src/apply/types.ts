import type { Page } from 'playwright';

export type FieldType = 'text' | 'email' | 'tel' | 'url' | 'textarea' | 'select' | 'combobox' | 'radio' | 'checkbox' | 'file' | 'date' | 'number';

export interface FormField {
  label: string;
  type: FieldType;
  required: boolean;
  options?: string[];
  /** CSS selector for the control (for radio/checkbox groups: the group's shared selector). */
  selector: string;
  name?: string;
}

export interface Assignment { field: FormField; value: string | null; source: 'profile' | 'packet' | 'saved' | 'file' | 'default' | 'none' }

export interface FillReport {
  fields: { label: string; type: string; required: boolean; value_filled: string | null; source: string; ok: boolean; error?: string }[];
  unfilled_required: string[];
}

export interface Files { resume?: string; cover_letter?: string }
export type FieldValues = Record<string, string>;

export interface Blocker { kind: 'captcha' | 'login_required' | 'closed'; detail: string }

export interface AtsAdapter {
  id: 'greenhouse' | 'lever' | 'ashby' | 'workday' | 'smartrecruiters' | 'generic';
  matches(url: string): boolean;
  open(page: Page, url: string): Promise<void>;
  discoverFields(page: Page): Promise<FormField[]>;
  fill(page: Page, plan: Assignment[], files: Files): Promise<FillReport>;
  nextStep(page: Page): Promise<boolean>;
  /** ONLY called by the engine in mode='submit', after every safety check. */
  submit(page: Page): Promise<void>;
  confirm(page: Page): Promise<{ ok: boolean; evidence: string }>;
  blockers(page: Page): Promise<Blocker | null>;
}
