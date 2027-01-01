-- The new app's database (storage/autopilot.db). Times are UTC, "YYYY-MM-DD HH:MM:SS".
-- Profile and master resume
create table profile (
  id integer primary key check (id = 1),
  contact json not null,             -- name, email, phone, location, links
  education json not null,
  work_auth json not null,           -- per country: authorized, sponsorship now, sponsorship later, visa type
  demographics json not null,        -- each answer defaults to decline
  availability json not null,        -- start and end dates, relocation
  updated_at text not null default current_timestamp
);
create table resume_entries (
  id integer primary key,
  kind text not null check (kind in ('experience','project','skill_group','award')),
  title text not null, org text, location text, start_date text, end_date text,
  sort integer not null default 0
);
create table resume_bullets (
  id integer primary key,
  entry_id integer not null references resume_entries(id) on delete cascade,
  text text not null,                -- your wording: the only source of facts
  keywords json not null default '[]',
  sort integer not null default 0
);
create table saved_answers (
  question_key text primary key,     -- normalized wording
  question text not null, answer text not null,
  reuse text not null default 'ask' check (reuse in ('always','ask')),
  updated_at text not null default current_timestamp
);

-- Jobs
create table jobs (
  id integer primary key,
  company text not null, role text not null, location text, terms json,
  apply_url text not null unique, platform text not null, board text, external_id text,
  description text,
  sponsorship text not null default 'unknown'
    check (sponsorship in ('offers','refuses','citizens_only','clearance','unknown')),
  sponsorship_quote text,            -- the sentence that decided it
  fit_score integer, hidden_reason text, closed_at text,
  posted_at text,                    -- when the employer published it, if the source says
  found_at text not null default current_timestamp,
  first_posted_at text,              -- the earliest date any source gave; kept by the triggers below
  page_read_at text,                 -- when the employer's own page was last read (sources without a feed)
  alert_waiting integer not null default 0, -- 1 while a phone alert waits for the description
  unique (platform, board, external_id)
);
create table job_sightings (
  job_id integer not null references jobs(id) on delete cascade,
  source text not null, seen_at text not null default current_timestamp,
  primary key (job_id, source)
);

-- Tailored resumes and their diffs
create table resume_versions (
  id integer primary key,
  job_id integer not null references jobs(id) on delete cascade,
  mode text not null check (mode in ('strict','honest')),
  pdf_path text, pdf_sha256 text, model text,
  created_at text not null default current_timestamp
);
create table resume_changes (
  id integer primary key,
  resume_id integer not null references resume_versions(id) on delete cascade,
  bullet_id integer not null references resume_bullets(id),
  before_text text not null, after_text text,   -- null means left out
  decision text not null default 'pending' check (decision in ('pending','accepted','reverted'))
);

-- Applications, forms and approvals
create table applications (
  id integer primary key,
  job_id integer not null unique references jobs(id),
  status text not null default 'queued' check (status in
    ('queued','preparing','needs_you','ready','approved','submitting','submitted','failed',
     'assessment','interview','offer','rejected','withdrawn')),
  resume_id integer references resume_versions(id),
  submitted_at text, confirmation_path text, notes text
);
create table form_runs (
  id integer primary key,
  application_id integer not null references applications(id) on delete cascade,
  fingerprint text not null,         -- changes when the form's questions change
  result text not null check (result in ('filled','needs_you','captcha','login','closed','error')),
  screenshot_path text, error text,
  created_at text not null default current_timestamp
);
create table form_fields (
  run_id integer not null references form_runs(id) on delete cascade,
  key text not null, label text not null, type text not null, required integer not null,
  options json, section text not null, value text,
  decision text not null check (decision in ('fill','needs_you','leave_blank')), why text not null,
  primary key (run_id, key)
);
create table approvals (
  id integer primary key,
  application_id integer not null references applications(id) on delete cascade,
  run_id integer not null references form_runs(id),
  resume_id integer not null references resume_versions(id),
  approved_at text not null default current_timestamp
);
create table events (
  id integer primary key,
  application_id integer not null references applications(id) on delete cascade,
  from_status text, to_status text not null, actor text not null, note text,
  at text not null default current_timestamp
);
create table settings (key text primary key, value json not null);

-- The database itself refuses a submission you haven't approved
create trigger approval_required before update of status on applications
when new.status = 'submitting' and not exists (
  select 1 from approvals a
  where a.application_id = new.id and a.resume_id = new.resume_id
    and a.run_id = (select max(id) from form_runs where application_id = new.id and result = 'filled')
    and a.run_id = (select max(id) from form_runs where application_id = new.id))
begin select raise(abort, 'not approved for the current form and resume'); end;

-- The trigger above covers updates; this one stops a row from being created already past the approval
create trigger approval_required_insert before insert on applications
when new.status in ('approved','submitting')
begin select raise(abort, 'new applications cannot start as approved or submitting'); end;

-- Company job boards. Grows by itself from the GitHub lists, Common Crawl and job links.
create table boards (
  platform text not null check (platform in ('greenhouse','lever','ashby')),
  slug text not null,
  company text,
  site text,                         -- the company's own domain when its postings live there
  found_via text not null,           -- github | common_crawl | job_link | import | manual
  active integer not null default 1, -- 0 once the board is gone
  tier text not null default 'new' check (tier in ('new','hot','quiet')),
  first_polled_at text, last_polled_at text,
  last_match_at text,                -- last time a role you'd want appeared here
  etag text, failures integer not null default 0, last_error text,
  added_at text not null default current_timestamp,
  primary key (platform, slug)
);

-- One phone alert per job. A row is written with the job, so an alert survives a crash or a network failure.
create table alerts (
  job_id integer primary key references jobs(id) on delete cascade,
  created_at text not null default current_timestamp,
  sent_at text, attempts integer not null default 0, error text
);

-- Short links already followed, and lists already read (etag), so neither is fetched twice
create table links (url text primary key, target text not null);
create table feeds (name text primary key, etag text, first_read_at text, last_read_at text, error text);

-- What you decided about a job before applying. No row means it is still new to you.
create table triage (
  job_id integer primary key references jobs(id) on delete cascade,
  state text not null check (state in ('saved','skipped')),
  at text not null default current_timestamp
);

-- A repost moves posted_at forward, so keep the earliest date ever given
create trigger first_posted_insert after insert on jobs when new.posted_at is not null
begin update jobs set first_posted_at = min(new.posted_at, coalesce(new.first_posted_at, new.posted_at)) where id = new.id; end;
create trigger first_posted_update after update of posted_at on jobs when new.posted_at is not null
begin update jobs set first_posted_at = min(new.posted_at, coalesce(new.first_posted_at, new.posted_at), coalesce(old.posted_at, new.posted_at)) where id = new.id; end;
