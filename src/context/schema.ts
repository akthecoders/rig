export const contextSchema=`
CREATE TABLE adaptive_map_heads (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, principal TEXT NOT NULL,
  generation INTEGER NOT NULL, unresolved INTEGER NOT NULL, truncated INTEGER NOT NULL,
  PRIMARY KEY(project_id,principal)
) STRICT;
CREATE TABLE adaptive_map_sources (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, principal TEXT NOT NULL,
  id TEXT NOT NULL, binding TEXT NOT NULL, fingerprint TEXT, entities TEXT NOT NULL, relations TEXT NOT NULL,
  PRIMARY KEY(project_id,principal,id)
) STRICT;
CREATE TABLE adaptive_map_previews (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, principal TEXT NOT NULL,
  id TEXT NOT NULL, session TEXT NOT NULL, generation INTEGER NOT NULL, expires INTEGER NOT NULL, binding TEXT NOT NULL,
  PRIMARY KEY(project_id,principal,id)
) STRICT;
CREATE TABLE adaptive_map_blobs (
  project_id TEXT NOT NULL, principal TEXT NOT NULL, source_id TEXT NOT NULL,
  id TEXT NOT NULL, content TEXT NOT NULL, facts TEXT NOT NULL,
  PRIMARY KEY(project_id,principal,source_id,id),
  FOREIGN KEY(project_id,principal,source_id) REFERENCES adaptive_map_sources ON DELETE CASCADE
) STRICT;
CREATE TABLE adaptive_map_files (
  project_id TEXT NOT NULL, principal TEXT NOT NULL, source_id TEXT NOT NULL,
  path TEXT NOT NULL, blob_id TEXT NOT NULL, language TEXT NOT NULL, service TEXT, evidence_id TEXT NOT NULL,
  PRIMARY KEY(project_id,principal,source_id,path),
  UNIQUE(project_id,principal,evidence_id),
  FOREIGN KEY(project_id,principal,source_id,blob_id) REFERENCES adaptive_map_blobs ON DELETE CASCADE
) STRICT;
CREATE TABLE adaptive_map_nodes (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, principal TEXT NOT NULL,
  id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(project_id,principal,id)
) STRICT;
CREATE INDEX adaptive_map_node_order ON adaptive_map_nodes(project_id,principal,kind,name,id);
CREATE TABLE adaptive_map_edges (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, principal TEXT NOT NULL,
  id TEXT NOT NULL, from_id TEXT NOT NULL, to_id TEXT NOT NULL, kind TEXT NOT NULL, certainty TEXT NOT NULL,
  environment TEXT, service_transition INTEGER NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(project_id,principal,id),
  FOREIGN KEY(project_id,principal,from_id) REFERENCES adaptive_map_nodes ON DELETE CASCADE,
  FOREIGN KEY(project_id,principal,to_id) REFERENCES adaptive_map_nodes ON DELETE CASCADE
) STRICT;
CREATE INDEX adaptive_map_edge_from ON adaptive_map_edges(project_id,principal,from_id,id);
CREATE INDEX adaptive_map_edge_to ON adaptive_map_edges(project_id,principal,to_id,id);
CREATE TABLE adaptive_map_generations (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, principal TEXT NOT NULL, generation INTEGER NOT NULL,
  recipe TEXT NOT NULL, manifest TEXT NOT NULL, created INTEGER NOT NULL,
  PRIMARY KEY(project_id,principal,generation)
) STRICT;
`;

export const impactRunSchema=`
CREATE TABLE adaptive_map_impacts (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, principal TEXT NOT NULL,
  id TEXT NOT NULL, session TEXT NOT NULL, generation INTEGER NOT NULL, expires INTEGER NOT NULL, request TEXT NOT NULL,
  PRIMARY KEY(project_id,principal,id)
) STRICT;
`;
