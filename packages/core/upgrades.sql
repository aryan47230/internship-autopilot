-- Idempotent changes for databases created from an older schema.sql.
-- `npm run db:migrate` runs this every time, after schema.sql on a fresh database.
alter table settings add column if not exists scan_requested_at timestamptz;
