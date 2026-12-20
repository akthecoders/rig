# Local storage, migration and work continuity

Part of the [LLD v1.2 proposal](../LOW_LEVEL_DESIGN.md). These are v2 product contracts for DATA-1, ID-1, WORK-1 and WORK-2. Existing entry points remain [registry](../../src/registry.ts), [daemon](../../src/daemon.ts), [config](../../src/config.ts) and [client](../../src/client.ts). New domain modules sit behind those entry points. Clients never write SQLite or derive permissions.

## Implemented checkpoint context

Migration 7 adds `task_signals`, `checkpoint_context` and `task_seen`. These local tables are scoped to the full project, work item and task key. Checkpoint context is immutable by revision except for purging revoked references. Each seen token binds the principal, task, checkpoint revision and current consulted fixture references. The token changes with its inputs. It cannot clear a blocker, hide a conflict or authorize any action.

A checkout checkpoint can retain a branch, commit, generation and observation time from the latest grant-bound read. Returning to a task does not start Git. A relink invalidates comparisons between generations. Unavailable evidence is withheld until another explicitly authorized read. A lab checkpoint can instead cite fictional CI and handover observations. Withdrawal deletes the references and clears the saved fixture projection without overwriting private notes. See [context tests](../../test/context.test.ts).

## Storage contract

A private state directory contains a device identity, a local profile and isolated stores per additional verified profile. Select a profile explicitly. Never infer it from a path, OS login, Git email or bearer token. One daemon owns the socket and serializes writes on a dedicated storage thread. Keep the UI and connector loop free of synchronous database and indexing work. Verify exclusive daemon ownership before replacing a stale socket. Reject a blank, relative, symlinked or foreign-owned state directory before creating anything. Do not follow untrusted path components. Directory mode 0700, socket and private files 0600.

Use SQLite strict tables, [foreign keys](https://www.sqlite.org/foreignkeys.html) on every connection, WAL, full synchronous commits and bounded busy waits (250 ms). On contention before commit roll back and report `STORE_BUSY`. An uncertain commit requires an authoritative receipt lookup. Never hold a transaction across a network call, process invocation or human decision.

Each file is bound to one immutable `(profile_id,device_id)` in `store_identity`. Assert that binding at open and use it in every local request, token and draft lookup. Local IDs are generated UUIDs stored as text. Below, P denotes `project_id`, W denotes `(project_id,work_item_id)` and T denotes `(project_id,work_item_id,task_id)`. Each child uses the entire parent key as its foreign key. Committed revisions start at one. Counters including the empty checkpoint head are nonnegative signed 64-bit integers, read as bigint and serialized as decimal strings. Store UTC instants as integer milliseconds. All required fields are non-null. Constrain state columns to their listed values.

| Table and primary key | Required fields and constraints |
| --- | --- |
| `projects(P)` | private_label, local_revision, state (active, archived, deleted), shared_binding_id optional. The local label never defaults into the separately confirmed public alias. Index (state,private_label,P). |
| `checkouts(P,checkout_id)` | repository_id, canonical_root, root_identity, optional git_identity, generation, status (unverified, ready, unavailable, changed, detached). Unique live canonical_root and live root_identity per store. Index (P,repository_id). Detached rows retain no usable locator. |
| `work_items(W)` | title, optional local_requirement_ref, requirement_revision, state (open, paused, closed), revision, created_at, updated_at. Index (P,state,updated_at,work_item_id). |
| `tasks(T)` | checkout_id or approved service target, objective_seed, state (open, paused, done), checkpoint_revision initially zero, revision. Require exactly one immutable target and unique (P,task_id). A new work item alone cannot run a task. |
| `sessions(T,session_id)` | principal_id, opened_at, last_active_at, closed_at optional. Tab selection is transient. A session can have several independent editors. |
| `checkpoints(T,revision)` | session_id, objective, failed_approaches, blocker, next_step, unresolved, optional observed_base, optional checkout_generation, requirement_revision, saved_at. Append only. Separate `checkpoint_evidence(T,revision,evidence_id)` references eligible local evidence. |
| `drafts(T,session_id,draft_id)` | revision, base_revision, permitted base projection, edited projection, updated_at, state (open, consumed, discarded). Index by T and state. Clear text after consumption or discard. Keep a revision fence. |
| `device_events(sequence)` | event_id unique, event_version, P, kind, subject_id, subject_revision, occurred_at. Index (P,sequence). One ordered local counter committed with each change. Exclude document bodies and restricted identities. |
| `local_receipts(principal_id,request_id)` | scope, operation, canonical input digest, outcome code, optional safe result ID and revision, recorded_at. No raw request or full response. Keep mutation IDs through the lifetime of the affected record and its deletion fence. |
| `share_journal(event_id)` | Source profile only. Store project_id, principal_id, request_id, source_revision, opaque destination_ref, destination_incarnation, phase (pending, accepted, installed, fenced, unresolved), optional shared_revision and updated_at. Reference the local project and originating receipt. Unique (principal_id,request_id). Partial unique (project_id) while phase differs from fenced. |

Fields marked as local never automatically become shared fields. Only the explicit projection in [sync](SYNC.md) may enter an outbox transaction. Protected overlays, drafts containing protected excerpts and non-exportable citations cannot be stored locally. Where offline storage is forbidden, permit only a transient view and warn before closing. User-written notes have no verification status.

### First-share crash recovery

Require permission to keep the minimal journal above before enabling [first share](SYNC.md#first-share-and-profile-selection). The destination reference selects an enrolled profile without copying its contents or credentials. The confirm request contains the preview ID and preconditions. Keep preview values, alias and restricted receipt bodies out of durable storage.

1. In one writer transaction verify the active context, project revision and absence of a prior claim, consume the preview, insert the pending journal row and record the originating request as pending. Generate the event ID once. Send only after commit. Protect the project and journal against competing share, relink, archive and deletion until resolution.
2. Save authenticated outcome and shared revision as `accepted`. Install the private companion marker and advance local revision, journal phase and request outcome together. Store the opaque event reference on the source side. Never create a foreign key between profile files. Destination hydration and checkout linking proceed separately.
3. At startup, finish accepted installations once after revalidating destination identity, incarnation and outcome. Keep pending or unresolved rows blocked. Offer receipt lookup under the original verified binding. A server fence proving no effect permits `fenced` and closes the request without sharing. A missing receipt cannot release the block. An installed entry remains a companion after unlink.

## Upgrade from the current pilot

1. **Recognize and fence.** Refuse unknown schemas, contracts or newer writers before DDL. Identify v1 by a complete column, constraint and index inventory from `76a7fa3`, separately recognizing the pending `contracts/claims/approvals` variant only after its actual shape is reviewed. Acquire the device lock, stop accepting requests and fence old binaries. Use a separate v2 file and launch configuration. Keep the v1 store offline to avoid split writes.
2. **Preserve.** Take a [consistent SQLite backup](https://www.sqlite.org/backup.html) including committed WAL contents. For PostgreSQL stop writers, lock migration ownership, snapshot tables plus positions, then follow [feed](SYNC.md) and [job](RUNS.md) migration rules. Test restoring disposable copies. Store a local migration report with counts and digests, without raw notes or paths.
3. **Transform.** Record `schema_migrations(version,checksum,applied_at,minimum_writer)` in each store. Use one transaction per ordered migration. `001` creates identity and project records. `002` imports work, local events and history. `003` installs the scoped evidence and sync relations. In the v1.2 proposal, local `004` adds [workflow drafts](ASSISTANT.md) and the cancelled-ID fence for [local receipt recovery](CLIENTS.md#operations-and-scope) and `005` adds [document state](DOCUMENTS.md). Install them in order. Refuse unknown partial upgrades. Keep these private tables out of the server migrations and sharing feed. Backfill large indexes separately by generation. Reject modified migration checksums or partial unrecognized shapes. Make a completed rerun a no-op.
4. **Import once.** Keep every project ID, private label, revision and archive flag. Create an unverified checkout for each former root. Import objective, blocker and next step into one local work item, task, session and revision-one checkpoint per project with resume content. Preserve `verified` as a labeled legacy note. A mapping keyed by legacy table, old primary key and target kind prevents duplicate creation. Old evidence and claim decisions remain local historical records without current grants, approval authority or live links. Quarantine legacy sync state. Never silently upload or discard an unsent event.
5. **Cut over.** Require integrity, foreign key, row count, per-field round-trip and migration checksum checks. For example, one archived project with a next step yields one archived project and one historical task with identical next-step text. Validate no active grants or dispatchable intents. Commit the file selection only after verification and durable close. Before admitting v2 writes, failure restores the previous consistent set under maintenance. After admitting writes, stop, preserve both stores, reconcile newer records and use a forward repair or verified restore. Never reopen an older writer on a newer store.

## Checkout identity and replacement

An explicit add or relink receives an absolute path. Resolve a canonical location and confirm the selected root. Persist filesystem volume identity, device and inode, file birth identity where reliable, directory type, and the same parent-bound identity for an ordinary `.git` directory if present. An approved source binding supplies repository identity. A remote URL alone cannot identify a checkout.

For the target local read boundary, hold a validated directory handle for the grant lifetime and anchor traversal to that handle. Validate the resolved root and Git metadata before reading and before publishing. Use no-follow, handle-relative access on supported filesystems. If the adapter or OS cannot keep that binding across the read, return `RELINK_REQUIRED` and allow notes only. Plain path checks on either side of a child process cannot prove this. The [current Git path reader](../../src/evidence.ts) needs independent proof or replacement. Do not enable linked worktrees, network filesystems or external Git metadata by inference. Release handles on daemon restart. Require fresh confirmation for checkout-bound grants when continuous identity cannot be proven.

| Event | State change and effect |
| --- | --- |
| Explicit check of a selected directory succeeds | unverified → ready. Issue a grant only for the named checkout generation, capability and binding. |
| Missing directory or changed root, Git directory or source binding | ready → unavailable or changed. Increment generation once, revoke grants, stop pending reads and invalidate reviews. Old observations remain historical. |
| Explicit relink under current project revision | Validate ownership and uniqueness, increment generation, clear old grants and require renewed consent. Never move a task to another repository implicitly. |
| Archive or detach | Fence new jobs and clear affected grants. Shared archive needs the [server authority](SYNC.md). Preserve permitted drafts. Delete no source files. |

## Work operations and conflict behavior

Use the [local RPC](CLIENTS.md) envelope. `work.create` takes title (1–160 characters) and optional local requirement reference. `task.create` takes workItemId, target, objective and the work item's expectedRevision. `session.open` binds that task to the current caller. Return the stable IDs, current task revision and checkpoint revision. `work.get` returns a consistent checkpoint, permitted drafts, changes in checkout or requirement since save, visible blockers and event cursor. When no checkpoint exists use revision `"0"` and the task's seed objective. Every ordinary work mutation checks active project, context and nested identity in the write transaction.

`work.saveDraft` applies a field patch to the current draft for T and session. Editable strings are objective, failedApproaches, blocker, nextStep and unresolved, each at most 2,000 Unicode scalar values, excluding NUL. Omission retains the field. Empty text clears it. Base text comes from the daemon's immutable checkpoint. A stale base may persist as a conflicted draft. An unknown or purged base cannot be restored silently. Server evidence, project selection and role fields are never editable.

In the local v2 implementation, `work.get` includes `changes` and `collisions` on each draft. The first lists editable fields that differ from its immutable base. The second lists fields for which both versions changed and disagree. After comparison, `work.rebaseDraft` requires the scoped session, draft ID and revision, current checkpoint `expectedRevision` and an explicit preference of `draft` or `latest`. The daemon recomputes the three versions in a single transaction, retains non-overlapping changes, applies the preference only to conflicts and advances the draft revision. The saved checkpoint is unchanged until `work.save`. A fresh conflict requires another comparison. See the [terminal test](../../test/checkpoint.test.ts).

```mermaid
sequenceDiagram
  participant C as Selected client
  participant D as Daemon
  participant L as Local store
  C->>D: Select project, task and session
  D->>L: Read checkpoint and watermark together
  L-->>D: Revision 7, local drafts and watermark
  D-->>C: Permitted checkpoint and visible change summary
  C->>D: Save draft then commit against 7
  D->>L: Check task head and exact draft revision
  alt Head is still 7
    L->>L: Append 8, advance head, consume draft, record event and receipt
    L-->>D: Commit receipt for revision 8
    D-->>C: Saved revision 8
  else Another editor committed
    L-->>D: Unchanged state
    D-->>C: STALE_REVISION, original draft retained
  end
```

`work.save` requires matching task head, base and expectedRevision, plus the exact open draftRevision. Copy only permitted fields. `work.discardDraft` requires the current draft revision. Concurrent saves to different tasks proceed independently. A second save against a stale revision cannot silently merge. `request.status` returns an authorized result reference for a lost local acknowledgment. Preserve IDs and compare normalized content excluding ephemeral transport context. Never redispatch a mutation based on a missing acknowledgment.

## Inbox and deletion

`inbox.list` accepts an optional approved project filter, state, cursor and page size. Aggregate separately authorized project results for the active profile. Group by (project,task,reason,source revision). Show uncertain effects first, then conflicts, review, blockers and changes since last seen. Break ties by most recent update and ID. Read markers are per principal. A marker cannot dismiss a conflicting write. Include references to the dedicated reconciliation view even if the project was archived. Never count or name a hidden item.

In the synthetic build `state=all` preserves the full numbered work list. `attention` ranks work by reason and `unreviewed` selects unseen changes. Cursors bind to the selected filter. The [separate resolver view](CLIENTS.md#implemented-synthetic-resolver) is available even without an active local task. Its contents never enter this list.

Deleting local history requires explicit scope, revision and preview. Commit a minimal tombstone, invalidate affected derivatives, close cursors and erase eligible child content in dependency order. Keep necessary unresolved action evidence under restricted retention. Remove search generations, queued jobs and exported caches owned by Rig. Report pending physical purge separately from immediate logical denial. Backups follow the [restore and retention rules](SYNC.md). Never interpret a missing source or a directory move as deletion.
