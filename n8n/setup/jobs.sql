-- Installed as the n8n database owner. The workflow login has no access to n8n internals.
BEGIN;
CREATE SCHEMA IF NOT EXISTS job_alerts;
CREATE TABLE IF NOT EXISTS job_alerts.scan (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  checkpoint text[], cutoff text, last_ok timestamptz, lease uuid, until_at timestamptz,
  next_poll timestamptz DEFAULT now(), failures int DEFAULT 0,
  worker uuid, worker_until timestamptz, last_warning timestamptz
);
INSERT INTO job_alerts.scan DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS job_alerts.vacancy (
  url text PRIMARY KEY, card jsonb NOT NULL, seen timestamptz DEFAULT now(),
  state text NOT NULL, due timestamptz DEFAULT now(), attempts int DEFAULT 0,
  claim uuid, evaluation jsonb, evaluated timestamptz, synced boolean DEFAULT false,
  message_id bigint, issue text, sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS job_alerts_queue ON job_alerts.vacancy(state,due);
GRANT USAGE ON SCHEMA job_alerts TO n8n_jobs;
GRANT SELECT, INSERT, UPDATE ON job_alerts.vacancy TO n8n_jobs;
GRANT SELECT, UPDATE ON job_alerts.scan TO n8n_jobs;
COMMIT;
