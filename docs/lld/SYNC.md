# Access, synchronization and recovery

**Proposed v2 contract, 19 December 2026.** This part of the [low-level design](../LOW_LEVEL_DESIGN.md) covers ACCESS-1, WHO-1 and SYNC-1 through SYNC-3. Use only fictional organizations to validate it. [Identity](../IDENTITY.md) defines the caller, subject and attribution rules. The [existing fixture](../../server/main.ts) implements v1.

## Authority and keys

Personal mode needs no server. A local project can have one active shared binding. Sharing preserves its project ID. A receiver explicitly chooses an existing folder. Never infer a relationship from a matching name, folder, email or login. Require separate profiles for different organizations and principals. Reject a conflicting ID before linking.

In PostgreSQL, prefix every key and index below with `org_id`, including foreign keys. Parentheses identify the rest of each primary key. Use UUIDs for Rig IDs, text for opaque provider identifiers, nonnegative bigint counters and `timestamptz` instants. Use decimal strings for counters on the wire and UTC for times. Require all fields except open interval ends and explicitly absent values.

| Relation | Fields and constraints |
| --- | --- |
| `organization` | Key `org_id`. Store `status, policy_version, incarnation, feed_head, feed_floor`. Check incarnation against an independent recovery authority. |
| `principal(principal_id)`, `device(device_id)` | Principal has `kind, status, visibility_version, can_create_project`. Device has `principal_id, credential_version, status, registered_at`. Unique device and principal pair for composite references. |
| `account_link(issuer, source_tenant, source_subject)` | `principal_id, state, verified_at, revision`. Require a verified assertion or reviewed link. Disputes suspend joins. Keep audited historical links separately. |
| `directory_alias(alias_id)` | Account key, `kind, lookup_key, valid_from, valid_until`. Index `(kind, lookup_key, valid_from)`. Apply provider normalization. Preserve collisions and half-open validity intervals. |
| `team(team_id)`, `team_member(team_id, principal_id)` | Both have `status, revision`. Index memberships by principal. Keep team identities separate from people. |
| `project(project_id)` | `share_label, state, revision, offline_class`. States active, archived, deleted. Null label after deletion. Index `(state, project_id)`. |
| `project_role(project_id, principal_id, role)`, `team_role(project_id, team_id, role)` | `revision, valid_from, valid_until`. Index each by grantee and project. Roles determine project operations only. |
| `source(source_id)` | `origin, source_tenant, status, revision`. Verify immutable upstream identity before enabling grants. |
| `source_grant(grant_id)` | `project_id, principal_id, source_id, resource_scope, operation, purpose, destination, revision, expires_at, state`. Index `(principal_id, project_id, source_id, operation)`. Reference a registered source and explicit projection scope. |

The request role has no table ownership, superuser or row-security bypass. Set verified caller context transaction-locally on pooled connections. Enforce organization and effective project visibility in application checks and default-deny row policies. Keep administration and recovery roles separate. Never accept authoritative organization, actor or device IDs from request bodies.

### Establish and check access

1. Enroll through a trusted fixture issuer and a single-use registration challenge bound to the approved service origin, account and device key. Expire the challenge after five minutes. Confirm the organization and account locally. The server consumes it once and binds the verified principal and device. Use authenticated encrypted transport outside the disposable loopback fixture. Keep keys and credentials in device secure storage.
2. Resolve each session to `orgId, principalId, deviceId, credentialVersion, incarnation`. Validate issuer, audience, expiry, device proof and current status. Rotate credentials by advancing the device version and ending old sessions. Persist the binding independently of the token. A new origin or account requires confirmation and a new local namespace.
3. For each operation intersect active membership, project role, device policy, purpose, destination, explicit grants and current upstream access. A Settings grant for a Media contract conveys no Media checkout access. Require all dependencies for derived answers. A separately released projection requires its own source authorization, reviewer, audience and withdrawal record.
4. In the access-change transaction increment `visibility_version` for affected principals. Increment `policy_version` for organization rule changes. Invalidate sessions on departure, cancel affected work and emit invalidations after commit. A global withdrawal also fences dependent publications. Recheck versions before returning results, feeding models or acting. Discard late responses and invalidate cached views even when data revisions match.

Local `identity.resolve` calls `POST /v2/identity/resolve`. The daemon verifies the [local context](CLIENTS.md) without forwarding `contextId`. The [work fixture](../examples/work-scenario.json) maps visible `@sam` to `n1`. The following abbreviated values stand for fixture IDs.

```json
{"version":2,"requestId":"d96719ba-0c5e-4ed9-a0c7-2de2e0ca1aff","projectId":"checkout","incarnation":"i1","visibilityVersion":"9","policyVersion":"3","kind":"username","sourceId":"directory","query":"sam"}
```

```json
{"version":2,"requestId":"d96719ba-0c5e-4ed9-a0c7-2de2e0ca1aff","ok":true,"result":{"visibilityVersion":"9","policyVersion":"3","incarnation":"i1","matches":[{"principalId":"n1","label":"@sam"}]}}
```

For “my reviews” use the caller directly. For a named subject, join confirmed account IDs to review assignments under **caller** permissions. Limit exact searches to ten visible matches and 30 requests per principal per minute. Require refinement on overflow. Return identical empty results for hidden and missing subjects. Historical aliases require an explicit instant and reliable history. Never log lookup terms.

## Device storage and view lifetime

Keep device-owned drafts, locally permitted evidence and explicitly offline-safe projections in SQLite. Require a separate sharing preview for every project and outbound field. A shared label defaults to online-only. No automatic folder names. Offline-safe means a durable copy is acceptable even if the device never reconnects. Display such copies as historical while disconnected. They confer no current authority.

Keep protected results and derivatives in a managed, in-memory overlay. Exclude them from checkpoints, swap-to-disk application caches, search indexes, notifications, logs, backups and outbox. Require destination-specific export rights for unmanaged terminals, external clients and models. Prior disclosures cannot be recalled.

Validate source access and content revision independently before protected reuse and final delivery. Attach [managedView](CLIENTS.md#live-views-and-privacy) to every protected local result, including directory choices, receipt details and previews. The daemon advances the scope generation on invalidation and refuses superseded results. Bound `validForMs` by 30,000 and the shortest remaining verified lifetime across sources, grants and the session. Omit protected material on uncertain or exhausted lifetime. The client measures from its own monotonic request start. Never send the local context to an upstream service or compare clocks between processes.

Recheck at 15 seconds or earlier with a five-second deadline capped by remaining lifetime. Clear on failure, logout, disconnect, sleep, known revocation or expiry even without events. Revalidate before rendering after sleep. A missed sequence or reconnect forces authoritative reread. Poll sources lacking reliable notifications. If current access cannot be proved, omit protected data. If only freshness fails, allow explicitly authorized dated history. Disable connectors unable to meet the applicable window.

For the shared directory response above, a protected local result would include the following view metadata. If only 1,200 ms remain, the client must discard a reply received 1,300 ms after sending the request, even within the ordinary RPC deadline.

```json
{"version":2,"requestId":"d96719ba-0c5e-4ed9-a0c7-2de2e0ca1aff","ok":true,"result":{"managedView":{"scopeId":"directory-demo","contextId":"ctx-demo","generation":"4","incarnation":"i1","policyVersion":"3","visibilityVersion":"9","validForMs":1200},"matches":[{"principalId":"n1","label":"@sam"}]}}
```

## First share and profile selection

1. `project.list` supplies local profile handles and the active context. `profile.select` serializes account changes, clears previous view state and requires a new bootstrap. Only one profile is active per daemon. The stable device identity belongs to the installation. Each organization binds a separately registered device ID to one principal.
2. From the local project use `sync.share` with mode `preview`, current local expectedRevision, a verified destination handle, selected fields and explicit alias. Return the target organization, principal, audience, data fields and a single-use preview ID. Bind that ID to the source profile and context, project and revision, destination, alias, approved field list and current destination versions. Expire after 60 seconds or any change. A preview grants no other cross-profile access.
3. Mode `confirm` rechecks both sides. Commit the [source journal](WORKSPACE.md#first-share-crash-recovery) before sending the approved `project.registered` fields. The journal owns recovery even for an online-only label. Never persist that label locally. A lost reply triggers receipt lookup by event ID under the verified destination.
4. Only a verified registration outcome permits installation of shared lifecycle authority. Finish installation idempotently by event ID. The destination profile hydrates the server record after a fresh snapshot and requires explicit `sync.link` to select a checkout. Keep the original device's private work in its original profile. Its local entry is now a private companion with no independent archive or reassignment rights. Never copy paths, notes, source grants or drafts across profiles.
5. `sync.unlink` detaches a local checkout without returning lifecycle authority to the device. Preserve permitted history and refresh server state before relinking. An authorized shared archive removes only live shared views. Keep access to permitted private history and the separate [resolution path](RUNS.md).

### Resolving a lost registration

Maintain `share_outcome(event_id)` under the organization key with principal, device, project, incarnation, disposition (`accepted` or `fenced`) and optional registration revision. Bind the key to the original authenticated pair and project. Keep the minimal outcome after full receipts expire for the lifetime of this incarnation. Accept registration only while holding the organization lock and after checking this key. Insert the accepted outcome atomically with the project, receipt and event. An existing fence rejects a delayed registration permanently.

On explicit cancellation of an uncertain registration, `sync.share` mode `resolve` takes `contextId` and `originalRequestId`. Recover the destination and event exclusively from the journal. After current authorization call `POST /v2/sync/fenceRegistration` with the current version tuple, project and event IDs. Under the same organization lock return the existing permitted disposition or insert and commit a fence before reporting no effect. A late push therefore either already won or cannot win. Resolve an uncertain fence response by reading the outcome. On lost access, mismatched identity, changed incarnation or missing authoritative evidence keep `unresolved` pending independent reconciliation. Never infer failure from a timeout, absent directory entry or expired receipt.

## Metadata protocol

SQLite `sync_binding(binding_id)` uniquely identifies `origin, org_id, principal_id, device_id` and stores the current incarnation, policy and visibility versions, cursor and active snapshot generation. Scope `sync_projection(binding_id, generation, project_id)` by binding and store only approved fields, revision and state. `sync_pending(binding_id, event_id)` stores ordinal, originating incarnation, project ID, expected revision, validated event bytes, state and optional receipt. Index `(binding_id, state, ordinal)`. Save a permitted draft and pending metadata atomically. Keep conflicting drafts separate from accepted state.

PostgreSQL `sync_event(position)` stores event ID, device, principal, project, event version, type, expected and resulting revisions, payload, source time and commit time. Index by project and position. `sync_receipt(event_id)` records the authenticated pair, project, incarnation, canonical event digest, result and optional position. Retain deduplication markers through the accepted replay window. Never forget a retired project ID while old events remain admissible.

```mermaid
sequenceDiagram
    participant D as Daemon
    participant S as Private service
    participant P as PostgreSQL
    D->>S: Open authenticated binding
    S-->>D: Current versions and incarnation
    D->>S: Pull or request scoped snapshot
    S->>P: Read one consistent view
    S-->>D: Authorized pages and opaque cursor
    D->>D: Install safe projection and compare pending work
    D->>S: Push eligible metadata
    S->>P: Commit each transition and receipt
    S-->>D: Per-event outcomes
    D->>S: Pull through new watermark
```

Use POST under `/v2/sync/`. Local `sync.start` returns a `syncId` immediately. Coalesce by binding. `sync.status` reports disconnected, refreshing, ready, syncing, resyncRequired or blocked. One cancelled observer cannot cancel another’s transfer. Send the version tuple on every call except open. Use visible project stubs only where offline policy permits. Fetch protected directory entries separately through `/v2/sync/directory` into the live overlay. Missing offline metadata never establishes archive or deletion.

1. **Open.** Authenticate and return current versions, binding IDs, incarnation and server time. On reconnect suspend pushes until visibility and lifecycle refresh completes.
2. **Pull.** Supply the saved opaque cursor. Pin a high watermark for this cycle. In commit order select authorized offline-safe changes through that watermark. Return `events, cursor, hasMore` and the version tuple. Cap pages at 50 visible events. Advance past scanned hidden rows without exposing positions, gaps or counts. Check access again at delivery. Commit each validated page and cursor together. Reject version drift, repeated cursors with more pages or an unexpected predecessor.
3. **Snapshot.** Missing, expired, divergent or mismatched cursors require replacement. Materialize the authorized projection and head in one [repeatable-read snapshot](https://www.postgresql.org/docs/current/transaction-iso.html), then page immutable rows ordered by project ID. Stage locally under a fresh generation. Validate current authorization in a fresh transaction outside the materialization snapshot before each page and at installation. Discard staged data on version drift. Atomically switch generation and cursor, retire absent cached projections and reapply permitted local overlays. Keep bindings and private drafts separate. Interrupted snapshots never replace the active generation. Pull subsequent deltas before pushing.
4. **Push.** Accept up to 40 metadata events per request. The example updates a separately approved offline-safe label. `project.registered` uses expected revision `"0"`, requires organization creation rights and establishes the administrator, project and knowledge namespace atomically. Local `sync.share` previews an explicit alias. Require NFC, trimmed 1–120 Unicode scalar values, excluding controls, path separators and bidi overrides. Apply the same validator before enqueue and at ingress.

```json
{"version":2,"requestId":"79189859-29ed-417d-b036-4d7841bec719","incarnation":"i1","visibilityVersion":"9","policyVersion":"3","events":[{"eventVersion":1,"eventId":"e1","projectId":"p1","type":"project.labelUpdated","expectedRevision":"4","sourceTime":"2026-12-19T12:00:00.000Z","payload":{"shareLabel":"Example"}}]}
```

```json
{"version":2,"requestId":"79189859-29ed-417d-b036-4d7841bec719","ok":true,"result":{"receipts":[{"eventId":"e1","status":"accepted","revision":"5"}]}}
```

Use opaque random handles backed by server `sync_cursor(handle)` rows binding principal, device, scope, both versions, incarnation, scan position, watermark, mode, optional snapshot reference and expiry. Index expiry. Expire delta handles after seven days and snapshots after five minutes. Refuse positions below the retained floor or above the head. Keep internal sequence numbers private. Match each page’s `requestId` and compare the original cursor with the persisted cursor before install. A new cycle starts from the prior completed watermark.

Start `snapshot` without a cursor. Subsequent requests echo `cursor`. An example final page follows. Its cursor resumes `pull`.

```json
{"version":2,"requestId":"3a00adb0-c9be-4148-9a71-3a437256fb13","ok":true,"result":{"incarnation":"i1","visibilityVersion":"9","policyVersion":"3","projects":[{"projectId":"p1","state":"active","revision":"5","shareLabel":"Example"}],"cursor":"opaque-next","hasMore":false}}
```

Before a push, also call `POST /v2/sync/lifecycle` for every existing binding, including those omitted from offline data. Send at most 40 project IDs per page and the current version tuple. Return only permitted state and revision per ID, otherwise neutral `NOT_AVAILABLE`. Reconcile active bindings against pending revisions. Confirmed archive retires the shared view. Denial, unknown state or missing response suspends the affected binding and blocks its pushes. Preserve the private record. A new registration follows the first-share path separately.

For each event lock organization then project, reauthorize, check receipt and compare lifecycle and revision. Only administrators can change labels. Keep online-only payloads out of pending storage and send them over a live authorized connection. An identical authenticated replay returns the recorded outcome. A different body under the same key conflicts. Lock the organization counter through commit, increment it only for accepted changes and commit projection, event and receipt together. Rollback consumes no position. An access change inside a batch invalidates subsequent entries under old versions. Record deterministic rejection separately from transport failure. Return one ordered receipt per event with `accepted` and revision or `conflict` or `rejected` with error code. Match each receipt by ID before acknowledging. Quarantine rejected items, block dependent edits only and keep pulling. Require explicit resolution with a new ID for conflicts.

## Archive, recovery and verification

Only an active project administrator may call `POST /v2/projects/{projectId}/archive` online with event ID, expected revision and current version tuple. Use the same receipt transaction. Advance project revision and affected visibility, revoke approvals and cancel live work without outstanding intents. Fence reserved or dispatching intents as `needs_reconciliation`, retaining target locks and separate reconciliation access. Follow [run lock ordering](RUNS.md). Refresh removes the project on originating and linked devices. `sync.unlink` removes only the local binding and grants. No lifecycle event touches checkout files. Deletion retains a minimal retired-ID marker and schedules dependent data purge.

Bound requests to 256 KiB and responses to 1 MiB. Use five seconds per transfer including retries and a two-second database statement limit, shortened by any enclosing deadline. Reject malformed envelopes before applying anything. On transport loss retry reads at most twice with jitter if time remains. Resolve uncertain metadata through `receipt` by event ID. Keep full receipts for 30 days in fixtures, then retain minimal deduplication keys until incarnation change. An expired receipt blocks replay. Require explicit retry for identical, still-authorized metadata within the same incarnation and receipt window. Never retry uncertain archive or external actions automatically.

| Outcome | Response and client action |
| --- | --- |
| 401 `UNAUTHENTICATED`, 404 `NOT_AVAILABLE`, 503 `ACCESS_UNKNOWN` | Clear protected views. Reauthenticate or await authoritative access. Reveal no object existence. |
| 409 `RESYNC_REQUIRED`, `REVISION_CONFLICT` | Rebuild the authorized snapshot or preserve competing revisions for explicit resolution. |
| `OUTCOME_UNKNOWN` | Keep the pending operation fenced until authoritative resolution. |

**Migration.** Stop v1 writers and retain a restricted rollback snapshot. In a fresh v2 schema replay [owner feeds](../../server/schema.sql) by position against an explicit fictional owner-to-organization mapping. Verify contiguous positions, heads, event uniqueness and legal transitions. Preserve project IDs and archive state. Quarantine unmapped identities and invalid labels. Never turn fixture tokens into credentials. Isolate legacy SQLite `sync_meta, sync_projects, sync_links, sync_outbox` from active readers. Preserve permitted drafts and review unsent items individually. Require fresh enrollment, snapshot and link confirmation. Compare counts and revisions before switching. Roll back to the isolated copy only before v2 writes.

**Restore.** Fence prior writers and isolate restored data. Allocate a new incarnation outside restored storage. Reject old sessions, approvals, leases, receipts and cursors. Reconcile permissions, withdrawals and deletions against independent records before serving snapshots. Quarantine prior pending writes. Unknown effects remain blocked until reconciled against independent evidence.

**Negative cases.** Exercise alias reuse, cross-organization ID collisions, token rotation, dropped invalidations, stale model responses and revocation mid-page. Crash between page persistence and activation. Race archive with claims on two devices. Inject an invalid first label, duplicate receipt, delayed commit, lost reply and equal-height divergent restore. Race cancellation against delayed registration in both orders. Restore after registration but before installation. Omit an active online-only label from a snapshot and confirm no push before live validation. Assert no unauthorized bytes, silent resurrection, lost permitted drafts, skipped visible changes or repeated effects.
