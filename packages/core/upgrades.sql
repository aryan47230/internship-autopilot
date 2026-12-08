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
