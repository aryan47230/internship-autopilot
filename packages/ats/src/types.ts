export type Platform = 'greenhouse' | 'lever' | 'ashby' | 'workday' | 'other';

export interface Target {
  platform: Platform;
  /** Company board, e.g. "scaleai". Null when a company-hosted page hides it (see findGreenhouseBoard). */
  board: string | null;
  jobId: string | null;
  /** The page that holds the application form. */
  formUrl: string;
}

export type FieldType = 'text' | 'email' | 'tel' | 'url' | 'number' | 'date' | 'textarea' | 'select' | 'combobox' | 'radio' | 'checkbox' | 'file';
export type Section = 'basic' | 'education' | 'question' | 'demographic';

/** One control (or radio/checkbox group) as the page shows it. */
export interface Control {
  id: string | null;
  name: string | null;
  type: FieldType;
  label: string;
  required: boolean;
  options: string[] | null;
  selector: string;
}

/** One question, after the platform's own schema and the page have been merged. */
export interface Field {
  /** The platform's own name for it, stable across page redesigns. */
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  /** Null when the choices only load as you type (schools, cities). */
  options: string[] | null;
  section: Section;
  /** Null when the schema lists it but the page doesn't show it (yet). */
  selector: string | null;
  /** Where we learned about it. "both" is the most trustworthy. */
  seenIn: 'schema' | 'page' | 'both';
}

export interface DetectedForm {
  target: Target;
  title: string | null;
  location: string | null;
  fields: Field[];
  fingerprint: string;
  warnings: string[];
}

export type Decision = 'fill' | 'needs_you' | 'leave_blank';
export interface Mapped {
  field: Field;
  decision: Decision;
  value: string | null;
  why: string;
}
