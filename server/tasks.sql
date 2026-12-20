CREATE TABLE IF NOT EXISTS fixture_job(
  owner_id text NOT NULL,
  id uuid NOT NULL,
  project_id uuid NOT NULL,
  title text NOT NULL CHECK(char_length(title) BETWEEN 1 AND 160),
  phase text NOT NULL DEFAULT 'queued' CHECK(phase IN ('queued','running','needs_reconciliation','complete','cancelled')),
  device text,
  generation integer NOT NULL DEFAULT 0,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,id)
);
CREATE INDEX IF NOT EXISTS fixture_job_queue ON fixture_job(owner_id,phase,created_at,id);
