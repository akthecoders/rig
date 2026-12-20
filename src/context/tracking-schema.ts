export const repoTrackingSchema=`
CREATE TABLE adaptive_map_tracking (
  project_id TEXT NOT NULL, principal TEXT NOT NULL, source_id TEXT NOT NULL, owner TEXT NOT NULL,
  grant_id TEXT NOT NULL UNIQUE, grant_json TEXT NOT NULL, signature TEXT, checked_at INTEGER,
  status TEXT NOT NULL CHECK(status IN ('watching','waiting')), due_at INTEGER NOT NULL,
  PRIMARY KEY(project_id,principal,source_id),
  FOREIGN KEY(project_id,principal,source_id) REFERENCES adaptive_map_sources ON DELETE CASCADE
) STRICT;
CREATE INDEX adaptive_map_tracking_due ON adaptive_map_tracking(owner,due_at);`;
