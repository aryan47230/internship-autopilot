export const APP_STATUSES = [
  'new', 'shortlisted', 'skipped', 'packet_drafted', 'ready_for_review',
  'dry_run_ok', 'needs_input', 'approved', 'submitting', 'submitted', 'submit_failed',
  'heard_back', 'oa', 'interviewing', 'offer', 'rejected', 'ghosted', 'withdrawn',
] as const;
export type AppStatus = (typeof APP_STATUSES)[number];

export type Ats = 'greenhouse' | 'lever' | 'ashby' | 'workday' | 'smartrecruiters' | 'linkedin' | 'handshake' | 'other';
export type Tier = 1 | 2 | 3 | 4;

/** A job as produced by any ingest source, before it is merged into the DB. */
export interface JobInput {
  company: string;
  role: string;
  location?: string | null;
  season?: string | null;
  apply_url?: string | null;
  jd_text?: string | null;
  pay?: string | null;
  source: string;
  date_posted?: string | null;   // ISO date
  is_closed?: boolean;
  no_sponsorship?: boolean;
  citizenship_required?: boolean;
  /** Source-specific identity so re-ingests match even if the URL changes. */
  external_id?: string;
  /** Terms the source says the role is for, e.g. ["Summer 2027"]. */
  terms?: string[] | null;
  /** Degree levels the source says are eligible, e.g. ["Bachelor's", "Master's"]. */
  degrees?: string[] | null;
  /** The source's own category, e.g. "AI/ML/Data". */
  category?: string | null;
}

export interface JobRow extends JobInput {
  id: string;
  ats: Ats;
  all_sources: string[];
  source_tier: Tier;
  quality_score: number;
  is_direct_link: boolean;
  first_seen_anywhere: string;
  competition_score: number | null;
  fit_score: number | null;
  dedupe_key: string;
  hidden_reason: string | null;
}

/** Statuses that count as "heard back" (anything after submitted other than ghosted/withdrawn). */
export const HEARD_BACK: AppStatus[] = ['heard_back', 'oa', 'interviewing', 'offer', 'rejected'];
