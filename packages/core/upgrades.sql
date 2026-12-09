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
