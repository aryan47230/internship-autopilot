-- Your profile: single source of truth for all generated content
create extension if not exists pgcrypto;

create table profile (
  id uuid primary key default gen_random_uuid(),
  data jsonb not null,            -- name, email, phone, school, grad date, GPA, work auth,
                                  -- sponsorship, links, skills, projects, talking points
  updated_at timestamptz default now()
);

create table resumes (
  id uuid primary key default gen_random_uuid(),
  label text,                     -- 'SWE', 'ML', 'Quant', 'Tailored: Stripe SWE'
  file_path text,                 -- storage path to PDF
  plain_text text,
  parent_id uuid references resumes(id),
  created_at timestamptz default now()
);

create table jobs (
  id uuid primary key default gen_random_uuid(),
  company text, role text, location text, season text,
  apply_url text, ats text,       -- greenhouse | lever | ashby | workday | smartrecruiters | linkedin | other
  jd_text text, pay text,
  source text,                    -- best source: github-vanshb03 | greenhouse-api | handshake | linkedin | indeed ...
  all_sources text[],             -- every place this role was seen
  source_tier smallint,           -- 1 direct/curated · 2 trusted · 3 aggregator · 4 low quality
  quality_score smallint,         -- 0-100, see 3.1a
  is_direct_link boolean,         -- apply_url is the employer's own site / ATS
  date_posted date, date_found timestamptz default now(),
  first_seen_anywhere timestamptz,-- earliest sighting across all sources (true "freshness")
  applicant_count int,            -- when a source shows it (e.g. LinkedIn alert email); else null
  applicant_count_label text,     -- raw text, e.g. "Be an early applicant", "Over 100 applicants"
  competition_score smallint,     -- 0-100 estimate, lower = less competition (see 5.4)
  deadline date,
  is_closed boolean default false,
  dedupe_key text unique,
  fit_score int,                  -- 0-100 from packet gen
  -- additions (Phase 1 implementation)
  board_ref text,                 -- e.g. 'greenhouse:stripe' for auto-discovery
  no_sponsorship boolean default false,   -- 🛂 on curated lists / JD text
  citizenship_required boolean default false, -- 🇺🇸
  last_seen timestamptz default now(),
  hidden_reason text              -- why it is Tier 4 / flagged
);
create index jobs_tier_idx on jobs (source_tier, quality_score desc);
create index jobs_seen_idx on jobs (first_seen_anywhere desc);

create table sources (
  id text primary key,            -- 'github-vanshb03', 'indeed', ...
  label text, default_tier smallint, user_tier smallint,   -- user override wins
  enabled boolean default true, last_ingested timestamptz, jobs_found int,
  interview_rate real              -- learned from your own outcomes
);

create type app_status as enum (
  'new','shortlisted','skipped','packet_drafted','ready_for_review',
  'dry_run_ok','needs_input','approved','submitting','submitted','submit_failed',
  'heard_back','oa','interviewing','offer','rejected','ghosted','withdrawn'
);

create table applications (
  id uuid primary key default gen_random_uuid(),
  job_id uuid references jobs(id) unique,
  status app_status default 'new',
  priority text,
  resume_id uuid references resumes(id),
  approved_at timestamptz,
  submitted_at timestamptz,
  first_response_at timestamptz,
  follow_up_at timestamptz,
  confirmation_proof text,        -- screenshot path / confirmation email id
  notes text,
  updated_at timestamptz default now()
);

create table packets (
  id uuid primary key default gen_random_uuid(),
  application_id uuid references applications(id),
  version int,
  fit_summary text,
  tailored_bullets jsonb,
  cover_letter text,
  answers jsonb,                  -- { "question text": "answer" }
  field_values jsonb,             -- { "First Name": "...", "LinkedIn": "..." }
  needs_input jsonb,              -- [ "Expected graduation month?" ]
  created_at timestamptz default now()
);

create table fill_runs (
  id uuid primary key default gen_random_uuid(),
  application_id uuid references applications(id),
  mode text,                      -- 'dry_run' | 'submit'
  packet_version int,
  form_fingerprint text,          -- hash of form fields/questions found
  fields jsonb,                   -- [{label, type, required, value_filled, source}]
  unfilled_required jsonb,
  screenshots text[],             -- storage paths, one per page
  result text,                    -- ok | needs_input | captcha | login_required | changed | error | submitted
  error text,
  started_at timestamptz default now(), finished_at timestamptz
);

-- Every status change: this is what powers the Sankey + timelines
create table status_events (
  id bigserial primary key,
  application_id uuid references applications(id),
  from_status app_status, to_status app_status,
  source text,                    -- user | apply_engine | inbox | system
  evidence text,                  -- email id, screenshot, note
  at timestamptz default now()
);

create table interviews (
  id uuid primary key default gen_random_uuid(),
  application_id uuid references applications(id),
  kind text,                      -- OA | recruiter screen | technical | behavioral | superday | final
  scheduled_at timestamptz, deadline_at timestamptz,
  link text, notes text, outcome text
);

create table contacts (
  id uuid primary key default gen_random_uuid(),
  application_id uuid references applications(id),
  name text, title text, type text,   -- recruiter | alumni | engineer | hiring_manager
  linkedin_url text,
  connection_note text,               -- ≤ 200 chars
  followup_message text,
  status text default 'drafted',      -- drafted | connection_sent | accepted | messaged | replied | no_reply
  sent_at timestamptz, follow_up_at timestamptz
);

create table emails (
  id text primary key,                -- Gmail message id
  application_id uuid references applications(id),
  from_addr text, subject text, received_at timestamptz,
  classification text,                -- confirmation | rejection | oa_invite | interview_invite | offer | recruiter_outreach | other
  confidence real, extracted jsonb    -- dates, links, deadlines
);


-- ===== additions (Phase 1 implementation) =====

-- Status trigger: every change to applications.status is logged
create or replace function log_status_change() returns trigger as $$
declare actor text := coalesce(nullif(current_setting('autopilot.actor', true), ''), 'system');
begin
  if (tg_op = 'INSERT') then
    insert into status_events(application_id, from_status, to_status, source)
    values (new.id, null, new.status, actor);
  elsif (new.status is distinct from old.status) then
    insert into status_events(application_id, from_status, to_status, source)
    values (new.id, old.status, new.status, actor);
  end if;
  return null;
end $$ language plpgsql;

create trigger applications_status_log
  after insert or update of status on applications
  for each row execute function log_status_change();

create or replace function touch_updated_at() returns trigger as $$
begin new.updated_at := now(); return new; end $$ language plpgsql;

create trigger applications_touch
  before update on applications
  for each row execute function touch_updated_at();

-- When the packet was last edited (safety rule 4.3.1 compares approved_at to this)
alter table applications add column packet_edited_at timestamptz;
alter table packets add column resume_pdf_path text;
alter table packets add column contacts jsonb;
alter table packets add column resume_choice text;

-- Singleton settings row: kill switch + rate limits
create table settings (
  id boolean primary key default true check (id),
  submissions_paused boolean not null default true,  -- starts PAUSED until you turn it on
  max_per_day int not null default 25,
  max_per_hour_per_domain int not null default 3,
  min_gap_seconds int not null default 30,
  max_gap_seconds int not null default 120,
  target_title_regex text not null default '(intern|co-?op)',
  target_season text not null default '2027',
  sort_weights jsonb not null default '{"fit":0.35,"quality":0.25,"freshness":0.20,"competition":0.20}'
);
insert into settings default values;

-- ATS boards to poll directly (Greenhouse / Lever / Ashby). Auto-discovered + manual.
create table watch_boards (
  ats text not null,               -- greenhouse | lever | ashby
  board text not null,             -- board token / company slug / org
  company text,
  added_by text default 'manual',  -- manual | auto-discovery
  enabled boolean default true,
  last_polled timestamptz,
  last_error text,
  primary key (ats, board)
);

-- Answers you've approved once and want reused ("remember this answer")
create table saved_answers (
  question_key text primary key,   -- normalized question text
  question text not null,
  answer text not null,
  updated_at timestamptz default now()
);

-- Ingest runs, for "Ingest returned 0 rows for 2 days" alerts
create table ingest_runs (
  id bigserial primary key,
  source text not null,
  started_at timestamptz default now(),
  finished_at timestamptz,
  rows_seen int, jobs_new int, jobs_closed int,
  error text
);

insert into sources (id, label, default_tier) values
  ('github-vanshb03', 'GitHub: vanshb03 Summer 2027', 1),
  ('github-vanshb03-offseason', 'GitHub: vanshb03 Off-season', 1),
  ('greenhouse-api', 'Greenhouse (company board)', 1),
  ('lever-api', 'Lever (company board)', 1),
  ('ashby-api', 'Ashby (company board)', 1),
  ('manual', 'Manual add', 1);

-- per-source last sighting, for "disappeared from the list → closed"
alter table jobs add column source_last_seen jsonb not null default '{}'::jsonb;
alter table jobs add column external_ids jsonb not null default '{}'::jsonb;
alter table packets add column cover_letter_pdf_path text;

-- Dashboard header shows "Worker ● online" when this is recent (spec 4.4)
create table worker_heartbeat (id boolean primary key default true check (id), at timestamptz not null);

-- URLs pasted into the app; the worker fetches + ingests them (keeps network calls off the web tier)
create table manual_queue (url text primary key, added_at timestamptz default now(), processed_at timestamptz, error text);

-- "Scan now" button: the web app sets this, the worker's sweep picks it up.
alter table settings add column scan_requested_at timestamptz;

alter table jobs add column profile_fit int;
alter table applications add column packet_only boolean not null default false;
alter table applications add column packet_requested boolean not null default false;
alter table packets add column resume_tex_path text;
alter table settings add column sheets_webhook_url text;
alter table settings add column sheets_secret text not null default encode(gen_random_bytes(16), 'hex');
alter table settings add column sheets_url text;
alter table settings add column sheets_synced_at timestamptz;
alter table settings add column sheets_error text;

-- Daily job search: terms / degree levels from structured lists, eligibility filter, weighted fit, daily picks.
alter table jobs add column if not exists terms text[];             -- e.g. {Summer 2027} (SimplifyJobs gives these)
alter table jobs add column if not exists degrees text[];           -- e.g. {Bachelor's,Master's}
alter table jobs add column if not exists category text;            -- list's own category, e.g. "AI/ML/Data"
alter table jobs add column if not exists filter_reason text;       -- why your search filters hide it (term, field, MS/PhD only, ...)
alter table jobs add column if not exists flags text[];             -- shown on the card: "🛂 no sponsorship", "term not stated"
alter table jobs add column if not exists fit_breakdown jsonb;      -- weighted fit buckets with evidence (packages/core/src/fit.ts)
alter table jobs add column if not exists job_category text;        -- Hardware / Embedded / Robotics / AI/ML / ... (packages/core/src/category.ts)
alter table jobs add column if not exists category_match int;      -- 0-100: how well that category matches your profile
alter table settings add column if not exists search_prefs jsonb not null default '{}'::jsonb;   -- see eligibility.ts SearchPrefs
alter table settings add column if not exists fit_weights jsonb not null default '{}'::jsonb;    -- see fit.ts FitWeights
alter table settings add column if not exists picks_enabled boolean not null default true;
alter table settings add column if not exists picks_hour int not null default 8;                 -- local hour for the daily picks run
alter table settings add column if not exists picks_tz text not null default 'America/Chicago';
alter table settings add column if not exists picks_count int not null default 10;
alter table settings add column if not exists picks_ran_on date;
alter table settings add column if not exists picks_requested_at timestamptz;
alter table settings add column if not exists picks_email boolean not null default true;          -- email yourself the picks (through your Sheets script)
alter table settings add column if not exists picks_emailed_on date;
alter table settings add column if not exists sheets_script_version int;
alter table settings add column if not exists rank_requested_at timestamptz;   -- search / weight settings changed: rescore every job  -- 2+ = script can write Daily Picks and email them
create table if not exists daily_picks (
  day date not null,
  job_id uuid not null references jobs(id) on delete cascade,
  rank int not null,
  best_match real,
  fit_score int,                     -- weighted fit at pick time
  ai jsonb,                          -- AI review: score, buckets, gaps, cover letter, resume edits
  ai_error text,
  created_at timestamptz not null default now(),
  primary key (day, job_id)
);
alter table sources add column if not exists etag text;               -- last ETag (+ terms) of a big list file, to skip unchanged downloads
insert into sources (id, label, default_tier) values ('github-simplify', 'GitHub: SimplifyJobs internships (JSON)', 1) on conflict do nothing;
-- The ECE/CS filter used to write hidden_reason; it now writes filter_reason so quality reasons survive.
update jobs set hidden_reason = null where hidden_reason = 'not an ECE/CS role';

-- Emails already recorded by the inbox importer (packages/core/src/inbox.ts), so re-imports are no-ops
create table if not exists inbox_messages (
  message_key text primary key,      -- mailbox message id, or kind|company|role|day when there is none
  application_id uuid references applications(id) on delete set null,
  kind text not null,                -- applied | oa | interview | rejected | offer
  subject text,
  received_at timestamptz,
  recorded_at timestamptz not null default now()
);

-- Resume templates: your own LaTeX resumes copied from Overleaf (source ZIP or read-only Git clone).
-- The app only keeps a copy under STORAGE_DIR/templates/<id>/; your Overleaf projects are never changed.
create table if not exists resume_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  source text not null,                -- 'zip' | 'git'
  overleaf_project_id text,            -- for Git imports (and "Refresh from Overleaf")
  status text not null default 'pending',   -- pending | ready | failed
  error text,
  upload_path text,                    -- uploaded ZIP waiting to be read by the worker
  git_token text,                      -- one-time Git token from the import form; cleared once used
  dir text,                            -- storage-relative folder with the project's files
  main_file text,
  engine text,
  bullets int,                         -- bullets found that can be reordered / left out
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One tailored resume: a duplicate of a template, filled in for one job, compiled to PDF.
create table if not exists resume_builds (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  template_id uuid references resume_templates(id) on delete set null,
  status text not null default 'queued',    -- queued | done | failed
  pdf_path text, tex_path text, zip_path text,
  note text, warnings jsonb not null default '[]'::jsonb, error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists resume_builds_job on resume_builds (job_id, created_at desc);
alter table packets add column if not exists resume_zip_path text;   -- Overleaf project ZIP of the tailored resume
alter table resume_builds add column if not exists auto_template boolean not null default false;  -- the worker picks the best-matching template
alter table resume_builds add column if not exists changes jsonb not null default '[]'::jsonb;     -- what Claude changed and why
alter table resume_builds add column if not exists prompt_path text;    -- $0 mode: the prompt to paste into Claude chat
alter table resume_builds add column if not exists pasted_reply text;   -- Claude chat's reply, pasted back on the Resumes page
alter table jobs add column if not exists jd_fetched_at timestamptz;   -- when the worker last tried to read the JD of a list-only job
-- "Specially curated" (core/curation.ts): new postings an F-1 undergrad can really get, every known roadblock checked.
alter table jobs add column if not exists posting_meta jsonb;               -- employer's own posting date + form questions (worker/ingest/posting-dates.ts)
alter table jobs add column if not exists posting_checked_at timestamptz;   -- when the worker last read posting_meta
alter table jobs add column if not exists original_posted_at timestamptz;   -- earliest date this posting is known to have been up (any copy, same cycle)
alter table jobs add column if not exists curated boolean not null default false;
alter table jobs add column if not exists curated_blockers text[] not null default '{}';
alter table jobs add column if not exists curated_notes text[] not null default '{}';
create index if not exists jobs_curated on jobs (curated) where curated;
