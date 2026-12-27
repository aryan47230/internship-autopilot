-- Idempotent changes for databases created from an older schema.sql.
-- `npm run db:migrate` runs this every time, after schema.sql on a fresh database.
alter table settings add column if not exists scan_requested_at timestamptz;
-- How well a job matches your portfolio/resume (0-100), computed at every scan. The AI packet's fit_score overrides it.
alter table jobs add column if not exists profile_fit int;
-- Curated ECE/CS employers. Boards that don't exist get switched off after the first 404.
insert into watch_boards (ats, board, company, added_by) values
  ('lever','zoox','Zoox','curated'), ('greenhouse','skhynixamerica','SK hynix America','curated'),
  ('greenhouse','skhynixmemorysolutionsamericainc','SK hynix Memory Solutions America','curated'),
  ('greenhouse','andurilindustries','Anduril','curated'), ('greenhouse','spacex','SpaceX','curated'),
  ('greenhouse','waymo','Waymo','curated'), ('greenhouse','neuralink','Neuralink','curated'),
  ('greenhouse','astranis','Astranis','curated'), ('greenhouse','lightmatter','Lightmatter','curated'),
  ('greenhouse','skydio','Skydio','curated'), ('greenhouse','cerebrassystems','Cerebras','curated'),
  ('greenhouse','appliedintuition','Applied Intuition','curated'), ('greenhouse','nuro','Nuro','curated'),
  ('greenhouse','aurorainnovation','Aurora','curated'), ('greenhouse','relativity','Relativity Space','curated'),
  ('greenhouse','rocketlab','Rocket Lab','curated'), ('greenhouse','anthropic','Anthropic','curated'),
  ('greenhouse','scaleai','Scale AI','curated'), ('greenhouse','databricks','Databricks','curated'),
  ('greenhouse','cloudflare','Cloudflare','curated'), ('greenhouse','stripe','Stripe','curated'),
  ('greenhouse','wehrtyou','Hudson River Trading','curated'), ('greenhouse','jumptrading','Jump Trading','curated'),
  ('lever','palantir','Palantir','curated'), ('lever','shieldai','Shield AI','curated'),
  ('ashby','openai','OpenAI','curated')
on conflict do nothing;
-- "Generate packet from a JD": packets for jobs you apply to yourself (never filled or submitted).
alter table applications add column if not exists packet_only boolean not null default false;
alter table applications add column if not exists packet_requested boolean not null default false;
alter table packets add column if not exists resume_tex_path text;
-- Google Sheets mirror (Apps Script web app you deploy from Settings; no Google Cloud setup).
alter table settings add column if not exists sheets_webhook_url text;
alter table settings add column if not exists sheets_secret text not null default encode(gen_random_bytes(16), 'hex');
alter table settings add column if not exists sheets_url text;
alter table settings add column if not exists sheets_synced_at timestamptz;
alter table settings add column if not exists sheets_error text;
-- Contacts list: recruiters and hiring managers per company, with LinkedIn note + email drafts (never sent by the app).
alter table contacts add column if not exists company text;
alter table contacts add column if not exists job_id uuid references jobs(id) on delete set null;
alter table contacts add column if not exists email text;
alter table contacts add column if not exists email_confidence int;
alter table contacts add column if not exists source text;          -- job_description | hunter | search | manual
alter table contacts add column if not exists source_url text;
alter table contacts add column if not exists relevance int not null default 0;
alter table contacts add column if not exists email_subject text;
alter table contacts add column if not exists email_body text;
alter table contacts add column if not exists draft_warnings text[];
alter table contacts add column if not exists drafts_requested boolean not null default false;
alter table contacts add column if not exists notes text;
alter table contacts add column if not exists created_at timestamptz not null default now();
alter table contacts add column if not exists updated_at timestamptz not null default now();
create unique index if not exists contacts_company_name on contacts (lower(company), lower(name));
create table if not exists contact_searches (
  id uuid primary key default gen_random_uuid(),
  company text not null, domain text, role text, job_id uuid references jobs(id) on delete set null,
  status text not null default 'pending',   -- pending | done | failed
  found int, notes text[], error text,
  created_at timestamptz not null default now(), finished_at timestamptz
);
-- Profile import (GitHub, portfolio, LinkedIn export or paste). Results wait for you to merge them.
create table if not exists profile_imports (
  id uuid primary key default gen_random_uuid(),
  source text not null,                     -- github | portfolio | linkedin_export | linkedin_paste
  input text not null default '',
  status text not null default 'pending',   -- pending | ready | failed | merged | dismissed
  fragment jsonb, notes text[], error text,
  created_at timestamptz not null default now(), finished_at timestamptz
);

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
  message_key text primary key,
  application_id uuid references applications(id) on delete set null,
  kind text not null,
  subject text,
  received_at timestamptz,
  recorded_at timestamptz not null default now()
);
insert into sources (id, label, default_tier) values ('email', 'Your inbox (application emails)', 2) on conflict do nothing;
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
alter table settings add column if not exists resume_ai jsonb not null default '{}'::jsonb;   -- which AI tailors resumes: {provider, model, ollama_url} (see core/resume-ai.ts)
-- "Specially curated" (core/curation.ts): new postings an F-1 undergrad can really get, every known roadblock checked.
alter table jobs add column if not exists posting_meta jsonb;               -- employer's own posting date + form questions (worker/ingest/posting-dates.ts)
alter table jobs add column if not exists posting_checked_at timestamptz;   -- when the worker last read posting_meta
alter table jobs add column if not exists original_posted_at timestamptz;   -- earliest date this posting is known to have been up (any copy, same cycle)
alter table jobs add column if not exists curated boolean not null default false;
alter table jobs add column if not exists curated_blockers text[] not null default '{}';
alter table jobs add column if not exists curated_notes text[] not null default '{}';
create index if not exists jobs_curated on jobs (curated) where curated;
