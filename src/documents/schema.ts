import type {DatabaseSync} from 'node:sqlite';

const columns = 'project_id,work_item_id,task_id,document_id';
const scope = 'project_id TEXT NOT NULL,work_item_id TEXT NOT NULL,task_id TEXT NOT NULL,document_id TEXT NOT NULL';
const thread = columns + ',thread_id';
const draft = columns + ',session_id,draft_id';
const docKey = `FOREIGN KEY(${columns}) REFERENCES documents ON DELETE CASCADE`;
const threadKey = `FOREIGN KEY(${thread}) REFERENCES document_threads ON DELETE CASCADE`;
const source = `evidence_id TEXT NOT NULL,route_id TEXT NOT NULL,grant_id TEXT NOT NULL,
  grant_revision TEXT NOT NULL,source_json TEXT NOT NULL CHECK(json_valid(source_json))`;

// Migration 005. The daemon's migration ledger wraps the entire installation.
export function installDocuments(db:DatabaseSync):void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      ${scope},owner TEXT NOT NULL,head INTEGER NOT NULL CHECK(head>=1),updated_at TEXT NOT NULL,
      audience TEXT NOT NULL DEFAULT 'private' CHECK(audience='private'),
      schema_version INTEGER NOT NULL DEFAULT 1 CHECK(schema_version=1),
      state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','quarantined','deleted')),
      PRIMARY KEY (${columns}),
      FOREIGN KEY (project_id,work_item_id,task_id) REFERENCES tasks(project_id,work_item_id,task_id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS docs_by_task ON documents(project_id,work_item_id,task_id,owner,updated_at);
    CREATE TABLE IF NOT EXISTS document_revisions (
      ${scope},revision INTEGER NOT NULL CHECK(revision>0),parent_revision INTEGER,actor TEXT NOT NULL,
      created_at TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,blocks TEXT NOT NULL,
      edit_map TEXT NOT NULL,digest TEXT NOT NULL,
      PRIMARY KEY (${columns},revision),${docKey},
      CHECK((revision=1 AND parent_revision IS NULL) OR (revision>1 AND parent_revision IS NOT NULL AND parent_revision=revision-1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS document_sources (
      ${scope},revision INTEGER NOT NULL,${source},
      PRIMARY KEY (${columns},revision,evidence_id,route_id),
      FOREIGN KEY (${columns},revision) REFERENCES document_revisions ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS docs_by_source ON document_sources(route_id,grant_id,grant_revision,evidence_id);
    CREATE TABLE IF NOT EXISTS document_drafts (
      ${scope},session_id TEXT NOT NULL,draft_id TEXT NOT NULL,base_revision INTEGER NOT NULL,
      revision INTEGER NOT NULL CHECK(revision>0),updated_at TEXT NOT NULL,
      title TEXT,blocks TEXT,selection TEXT,state TEXT NOT NULL CHECK(state IN ('open','discarded','consumed')),
      PRIMARY KEY (${draft}),
      FOREIGN KEY (${columns},base_revision) REFERENCES document_revisions ON DELETE CASCADE,
      FOREIGN KEY (project_id,work_item_id,task_id,session_id) REFERENCES sessions(project_id,work_item_id,task_id,session_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS document_draft_sources (
      ${scope},session_id TEXT NOT NULL,draft_id TEXT NOT NULL,${source},
      PRIMARY KEY (${draft},evidence_id,route_id),
      FOREIGN KEY (${draft}) REFERENCES document_drafts ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS drafts_by_source ON document_draft_sources(route_id,grant_id,grant_revision,evidence_id);
    CREATE TABLE IF NOT EXISTS document_threads (
      ${scope},thread_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
      original_revision INTEGER NOT NULL,original_anchor TEXT NOT NULL,body_revision INTEGER NOT NULL,
      anchor TEXT NOT NULL,attachment TEXT NOT NULL CHECK(attachment IN ('attached','detached')),
      status TEXT NOT NULL CHECK(status IN ('open','resolved')),owner TEXT NOT NULL,updated_at TEXT NOT NULL,
      PRIMARY KEY (${thread}),${docKey}
    ) STRICT;
    CREATE INDEX IF NOT EXISTS docs_by_thread ON document_threads(${columns},status,updated_at);
    CREATE TABLE IF NOT EXISTS document_anchor_history (
      ${scope},thread_id TEXT NOT NULL,thread_revision INTEGER NOT NULL,body_revision INTEGER NOT NULL,
      anchor TEXT NOT NULL,actor TEXT NOT NULL,created_at TEXT NOT NULL,transition TEXT NOT NULL,
      PRIMARY KEY (${thread},thread_revision),${threadKey}
    ) STRICT;
    CREATE TABLE IF NOT EXISTS document_messages (
      ${scope},thread_id TEXT NOT NULL,message_id TEXT NOT NULL,thread_revision INTEGER NOT NULL,
      actor TEXT NOT NULL,created_at TEXT NOT NULL,message TEXT NOT NULL,
      PRIMARY KEY (${thread},message_id),UNIQUE (${thread},thread_revision),${threadKey}
    ) STRICT;
    CREATE TABLE IF NOT EXISTS document_suggestions (
      ${scope},thread_id TEXT NOT NULL,suggestion_id TEXT NOT NULL,payload TEXT NOT NULL,proposal_digest TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision>0),state TEXT NOT NULL CHECK(state IN ('pending','accepted','rejected','stale')),
      decided_by TEXT,decided_at TEXT,result_revision INTEGER,
      PRIMARY KEY (${thread},suggestion_id),${threadKey}
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS pending_suggestion ON document_suggestions(${thread}) WHERE state='pending';
  `);
}
