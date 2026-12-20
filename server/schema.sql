CREATE TABLE IF NOT EXISTS owner_feed(
  owner_id text PRIMARY KEY,
  position bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS project_feed(
  owner_id text NOT NULL REFERENCES owner_feed(owner_id),
  position bigint NOT NULL,
  event_id uuid NOT NULL,
  project_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('project.registered','project.archived')),
  name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 120),
  PRIMARY KEY(owner_id,position),
  UNIQUE(owner_id,event_id),
  UNIQUE(owner_id,project_id,kind)
);
-- An unknown legacy device never acquires archive authority by claiming an old project.
ALTER TABLE project_feed ADD COLUMN IF NOT EXISTS actor_device text;

-- Restricted request role. The process also owns the disposable fixture migrations.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='rig_lab') THEN
    CREATE ROLE rig_lab NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;
GRANT rig_lab TO CURRENT_USER;
CREATE TABLE IF NOT EXISTS team_lab(
  org_id uuid PRIMARY KEY,
  state jsonb NOT NULL CHECK(state->>'orgId'=org_id::text)
);
ALTER TABLE team_lab ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scoped_org ON team_lab;
CREATE POLICY scoped_org ON team_lab TO rig_lab
 USING (org_id=current_setting('rig.org',true)::uuid)
 WITH CHECK (org_id=current_setting('rig.org',true)::uuid);
GRANT SELECT,INSERT,UPDATE ON team_lab TO rig_lab;
