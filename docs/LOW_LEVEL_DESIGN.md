# Rig low-level design

**LLD v1.2 • 20 December 2026.** The owner approved the [architecture](ARCHITECTURE.md), [authority rules](DESIGN_REVIEW.md) and [UI study 04](UI_DESIGN.md). This update completes the requested planning for the [synthetic build](ROADMAP.md). **Synthetic implementation was approved.** The [acceptance log](ACCEPTANCE.md) records actual evidence.

The technically reviewed v1.1 contracts remain in force except for the explicit additions below. The design version changes independently of RPC v2, event v1 and store migrations. The local build serves v2 over the private socket and retains a v1 compatibility endpoint. Actual wire names are listed in [operations](../src/operations.ts) and the [document handler](../src/documents.ts).

## Adaptive Assistant contracts

**Adaptive integration · 20 December 2026.** The [RPC v2 field table](../src/adaptive-operations.ts) and [dispatcher](../src/rpc.ts) implement the installed subset of the [goal design](ADAPTIVE_AGENT.md#runtime-contracts) and [knowledge design](PROJECT_KNOWLEDGE.md#interactive-map-and-api). Negotiate `adaptiveGoals.v1`, `projectContext.v1`, `research.v1`, `skills.v1` and `delivery.v1`. [Migrations 015–019](../src/workspace.ts) add goal history, maps, skills, delivery reviews and source root bindings. Existing journey, document and alert contracts remain available.

Goal changes bind the selected task, session and revisions. Approval names a short-lived preview. Read reservations count against a cumulative budget. The daemon releases its writer between batches and rechecks the session and evidence on completion. A report is only a preview until an explicit document creation passes its citation checks. Map generation and checkout identity fence stale graph requests. Profile research uses expiring local handles and rechecks each project. Protected boards keep their leased display channel. [Evidence and operating limits](ACCEPTANCE.md#adaptive-build-verification) govern claims about these contracts.

**v1.3 local integration · 20 December 2026.** The [approved design](ARCHITECTURE.md#adaptive-assistant-architecture) extends RPC v2. The [operation allowlist](../src/operations.ts), [dispatcher](../src/rpc.ts) and [acceptance record](ACCEPTANCE.md#v13-integration-review) define the implemented subset. The following design tables retain the broader target for review.

### Online project directory

In the [Waymark exercise](ENGINEERING_LOOP.md#waymark-organization-drill), an eligible online-only project must be discoverable with fresh access. Web and Mac send `team.directory` over `/v2/view`. The [device](../src/teams/device.ts) reads stateless pages of at most 50 projects from `/v2/sync/browse`. Each page binds the actor’s current scope and a revision of the full ordered selection. The [server](../server/teams.ts) reauthorizes before delivery. The device checks the revision and first page again after assembling the list. It discards stale, oversized or ambiguous responses. No combined list enters the offline projection. `sync.start` still returns only offline-safe rows.

The local reply carries a context-bound lifetime of at most five seconds. The [browser](../ui/workspace/board.js) renews an unchanged foreground view. The [Mac overlay](../mac/Sources/HarnessMac/ManagedTeamBoard.swift) expires the list and checks the selected label against the new board lease. Blur and expiry clear protected content. Project selection requires a separate fresh `team.list`. The team client also admits the server’s existing four intake operations with all server role and lease checks intact.

### Engineering workflow additions

The [integration notes](ENGINEERING_LOOP.md) define the current model gateway, event envelope, user consent and rehearsal. Four additive SQLite migrations follow 010. Migration 011 adds versioned fixture templates. Migration 012 stores session-bound journey events. Migration 013 stores durable source receipts and a task filter for incoming files. Migration 014 adds private pattern consent and distinct-task observations.

- `feed.start` pins a private project, checkout generation and context. `feed.status` and `feed.stop` are local. A unique source and event key with a different body is a conflict. Each insertion stores the initial research or diagnosis before notifying observers. There is no model call during ingestion.
- `journey.start`, `journey.get`, `journey.submit` and `journey.review` operate on one session. The review digest covers the evidence, stage, current journey and task revision. A revision of an earlier step discards later decisions. A critique requires a separate review card covering the changed files. Recorded test evidence and a declared verdict remain distinct from running checks.
- `folder.prompt` issues a one-minute consent handle for a registered root. A five-minute grant serves opaque listing, preview and import identifiers. The helper reopens constrained paths, pins identity and checks bytes before a private import. `folder.revoke` ends that access. No write targets a registered checkout.
- `guide.template.save` stores an explicitly reviewed demonstration or revision, bound to project, work, task, session and principal. The tab compares a typed outcome after each authorized step. Saving a changed expectation creates a new revision. Removing the template deletes its version history.
- Model settings v1 persist metadata to a private file. Reconfiguration rotates the request revision and aborts prior provider requests. Per-session secrets are held in memory. The [router](../src/model/routes.ts) parses a strict suggestion vocabulary. Model output cannot execute an action or confirm a form.
- `team.pattern` uses the managed projection version, current board revision and existing receipt protocol. The server accepts a fixed category, level, team when applicable and decision. It derives the participant from authenticated enrollment. Organization readiness needs two approved teams with at least six distinct current contributors across the pair. The server returns eligible aggregate states and the current principal’s own declarations.

### Installed v1.3 contracts

- The daemon advertises optional capabilities in `project.list`. Local migrations 008–010 add home settings, private source bases and drafts, then preference records and observations. `session.resume` reads the specified session, including draft metadata. Resuming an existing session never silently creates one.
- `file.import` accepts named text snapshots. Base revision and digest protect replacement. Draft revision, base digest and task revision protect saves. A changed base requires explicit comparison and rebase. Logical names cannot resolve to host files.
- `assistant.prepare` binds a purpose, task revision, optional file IDs, optional finding ID and transport. Up to ten entries and one prior finding fit a bounded summary. `investigation.start` requires the reviewed ID and digest. The scheduler allows four concurrent reads, two per source, with 12 calls, 20 seconds and 2 MiB of observations per investigation. Engineering replies carry step metadata. Raw observations stay in memory.
- `assistant.card` checks the source manifest, authorization and reviewed excerpts again. Only `document.create` with a current preview ID and digest saves this proposal. The single-use preview and local request receipt guard duplicate or stale saves. Design alternatives, checks, PR wording and review summaries share an editable document. `assistant.keep` confirms an evidence style. `home.save` handles browser layout and panels. Mac startup-project selection is local to its profile.
- The browser and Mac read `team.list` via `/v2/view` and clear it on expiry or focus loss. The device compares two fresh projections around a session check and caps display at five seconds including transport. Team commands bind the current visible revision and request ID. They cannot be queued offline. The highest source grant revision governs, including revocation. A restored private profile drops learning and schedules. The PostgreSQL rehearsal acknowledges a recovery image only after commit.
- On Mac, local control registration is scoped to the current view. The daemon checks the task and allowed target, and the app owns foreground, deadline, marker identity and Stop checks. `macWebGuide.v1` supports three internal documents in an ephemeral WebKit view. No general HTTP adapter is enabled.

### Request and state transitions

Use the existing v2 envelope. Require `projectId` and input `contextId`, `workItemId`, `taskId` and `sessionId` for every task operation. Resolve principal and device in the daemon. An all-projects briefing combines independently filtered results. A new request with multiple matches requires an explicit selection. Use the same route for typed input and reviewed transcripts. Text remains usable with microphone and model disabled. Stop audio on interruption or focus loss. Speech cannot confirm a change.

| Proposed operation | Inputs beyond task scope | Result and checks |
| --- | --- | --- |
| `assistant.prepare` | `purpose`, `expectedTaskRevision`, selected input references and revisions | Return `planId`, `planDigest`, expiry, steps and gaps. Each step names a reviewed capability, mapping version, target, fields, reason and earlier dependencies. Bind a plan to the session, exact revisions, grants and validated arguments for up to 60 seconds. |
| `investigation.start`, `.get`, `.cancel` | Reuse the current paired plan ID and digest for start, investigation ID thereafter | Recheck the preview at explicit start. Return step states, authorized evidence references and gaps. Consume each preview once. Keep the [existing read limits](lld/ASSISTANT.md#coordinated-reading-and-briefings--asst-2). |
| `assistant.card` | Result kind, destination, selected references and either `investigationId` or a current `turnId` | Return schema v1, card ID, digest, expiry, typed blocks, citations, gaps and allowed actions. Bind the preview to the current context, actor, scope, purpose, destination, exact inputs, grants and content for at most 60 seconds. |
| `assistant.keep` | Card ID, digest, explicit destination, `expectedRevision` and `expectedTaskRevision` | After human confirmation save a private panel definition or reviewed preference. Use existing document, discussion and workflow operations for their own edits and decisions. No card can authorize execution or publication. |

Keep previews and active reads in memory. Steps move from waiting to running and then complete, failed or cancelled. Failed dependencies block descendants. A timeout yields a partial account of completed authorized reads with explicit gaps. A cancelled plan accepts no late responses. Revocation or uncertain access immediately hides affected data, including derived counts, and invalidates dependent plans, cards and cached summaries. Never infer a negative result from incomplete coverage.

### Presentation, storage and recovery

- **Render.** Accept only known block types, bounded values and action identifiers from a fixed registry. A comparison shows the exact baseline, proposed revision, changed fields and separately sourced checks. Never run generated HTML, CSS, JavaScript, SQL or arbitrary URLs. Provide equivalent text and keyboard controls. A stale source, checkout or document head requires another preview.
- **Remember.** Propose a preference with choices for this task only, this project or dismissal. The first option expires with the session. A project preference requires an explicit save, can be corrected or deleted, and confers no authority. Store only local, offline-safe definitions with their owner, project, revision and reverse dependency references. Keep raw prompts, transcripts, credentials, protected readings and model output out of memory records and sync.
- **Persist.** Append a checksummed migration after [007](../src/workspace.ts) for these definitions. Commit each durable edit, scoped invalidation and minimal receipt together. Follow [request recovery](lld/CLIENTS.md#operations-and-scope) after an uncertain response. Never replay an ambiguous write. An event or reminder only refreshes authorized inbox entries. Deduplicate by project, task, reason and revision. Never issue unattended provider reads.
- **Resume.** Flush the current draft before switching. On conflict compare the saved base, local draft and current head. On restart reacquire context and grants, then use `session.resume` for the selected session. Offer a choice among competing drafts. Expire all prior approval handles and require a new preview to resume unfinished reads.

**Proposed verification.** On a fresh project, change ticket IDs and source paths between trials. Detect a 5 MB requirement against a 1 MiB contract, deduplicate equivalent routes, and show the gap when one source disappears. Interrupt with an incident, revoke a source mid-read and restart. Verify the original draft, blocked stale decision, absence of restricted details and consistent results across clients. No checkout or external system changes.

### Optional workspace contracts

These are independently negotiable design candidates. None is registered as an operation today. A missing capability hides its controls. The task scope, envelope and revalidation rules above apply to all of them.

| Proposed capability | Data and transitions | Refusal or invalidation |
| --- | --- | --- |
| `preference.v1` | After explicit opt-in, aggregate allowlisted local events by principal, device, organization, project, activity and option. Deduplicate by task and event revision. Keep eligible and matching counts and expiring evidence references. A candidate can be dismissed, used for a session or confirmed with `assistant.keep`. Update or forget by expected revision. | Exclude model output, implicit defaults and duplicate clients. Withdraw on grant loss or invalid support. Apply only presentation options after policy filtering. Ignore superseded versions on restore. [Rules and evaluation](ADAPTIVE_RESEARCH.md#learning-loop). |
| `fileDraft.v1` | List a paged, permitted directory, open an opaque handle, then save a local UTF-8 draft against the exact base digest and expected draft revision. Compare per-file changes with a manifest digest. Return explicit conflicts. | Expire handles on context, root, grant or content change. Reject links, unapproved entries and stale bases. A draft save cannot apply to a checkout. [File authority](FILE_WORKSPACE_RESEARCH.md#file-authority-and-review). |
| `macGuide.v1` | Bind one foreground window and view generation to an expiring grant. Guide highlights a visible control. Act passes a registered navigation verb and opaque target to the native handler. Verify the resulting route before reporting completion. | Invalidate on user stop, changed generation, focus loss, uncertainty or timeout. No synthetic global events, approval verbs or silent fallbacks. [Interaction rules](APP_CONTROL_RESEARCH.md#guide-and-act-inside-rig). |
| `macWebGuide.v1` | A separately enabled adapter binds one isolated, explicitly attached web view to a supported HTTPS origin, main frame and document generation. Re-observe after each permitted navigation. | Unsupported origin, replaced target or redirect ends control. Page content has no route to the daemon. Keep disabled until [containment tests](APP_CONTROL_RESEARCH.md#evidence-required-before-rollout) pass. |

Each client may independently arrange panes. The daemon resolves presentation from the current instruction, confirmed preferences and defaults in that order, preserving required evidence, warnings and user review. The central service remains authoritative for shared permissions. Never infer permission to disclose one user's local activity to another.

### Integration decisions for v1.3

**Planning review · 20 December 2026.** The following decisions close design gaps found by comparing the contracts with the working tree. They specify the [execution plan](EXECUTION.md). They have no effect on the current daemon, installed permissions or acceptance evidence.

| Current behavior | Required change before enabling the feature |
| --- | --- |
| [RPC](../src/rpc.ts) advertises four fixed capabilities. [Browser dispatch](../scripts/web.ts) has a second allowlist and currently omits `session.resume`. | Negotiate each capability for the profile and transport. Enforce the intersection of daemon support, surface implementation and current authority on each operation. Allow `session.resume` through the narrow browser bridge. Unsupported operations remain denied. Preserve `assistant.plan` for legacy fixture clients, differentiate plans by issuer and version, and reject cross-use of preview handles. |
| [Browser selection](../ui/workspace/app.js) can default to the first session. [Mac](../mac/Sources/HarnessMac/RigState.swift) already guards asynchronous responses. | Use one selection contract for cards, direct project work, search, Companion and a second window. Open a new session only on explicit creation. If several are resumable and there is no exact match, show the choices. Keep the draft revision, selected tab and navigation generation per window. A delayed reply cannot clear or paint another task. |
| [Investigations](../src/investigations.ts) select two fixture IDs. Timeout and cancellation both clear completed observations. | Build reviewed mappings from the selected task and current catalog. Use a unique step ID independent of source. Distinguish timeout, cancellation, loss of authority and ordinary dependency failure. Reject late completions. Return paged references to authorized evidence. |
| [Existing writes](../src/operations.ts) use a mutation registry and [pending-request recovery](../src/client.ts). New stores would be missing from project deletion. | Register every durable edit and its local-only eligibility. Commit the business change, invalidations, event and minimal receipt together. Include each new table in archive, deletion, restore and schema compatibility checks. |
| [Central requests](../server/main.ts) use enrolled actors and [team authorization](../server/teams.ts). Local project availability alone does not establish shared authority. | Bind each shared read, handover, promotion and revocation to the current organization, actor, device, resource and policy version. Keep shared permissions server-authoritative. Block derived cards and counts on unknown access. |

#### Operation families

Keep RPC v2 and event v1 for compatible additions. The daemon validates the existing envelope and strictly checks the fields of each advertised operation. An incompatible payload needs a new negotiated capability. Session and project scope come from the validated handles, never labels supplied by an assistant.

| Family | Proposed contract | Storage and delivery |
| --- | --- | --- |
| Navigation | `assistant.route`, `assistant.brief` and `inbox.list` may omit the project for an independently filtered overview. Resolve a chosen item with `assistant.select`, then use `session.resume` for an existing session. | Preserve the current snapshot and add optional lists of artifact IDs, types, base and draft revisions. Fetch content separately under fresh authority. Never use the first unrelated session as a fallback. |
| Plans and evidence | `assistant.prepare` issues the bounded plan above. Extend `investigation.get` with a negotiated opaque cursor bound to job, generation and scope. Read results include step ID, status, source revision, freshness and gaps. | Retain the [shared read budget](lld/ASSISTANT.md#coordinated-reading-and-briefings--asst-2). A job can collect 2 MiB while each RPC reply remains within 1 MiB including overhead. Do not embed the entire job in a card. |
| Reviewed artifacts | `assistant.card` describes the effect. `assistant.keep` persists only panels and confirmed preferences. Existing document, thread and suggestion operations retain revision checks. Add typed `flow.saveDraft` variants for a design outline, test plan, PR text and review brief. | Saving a draft never sends an update, starts a job or changes a checkout. A confirmed artifact references specific source versions and remains subject to visibility checks. Keep raw provider results out of durable drafts. |
| Source drafts | `file.list` accepts an optional directory handle and cursor. `file.open` takes an entry handle. `file.saveDraft` requires the handle, base digest, expected task and draft revisions and bounded UTF-8 text. `file.diff` and `file.discardDraft` require a draft ID and revision. | Start from an explicitly selected disposable manifest. Reject unsupported sizes before editing under the 256 KiB request limit. Preserve line endings, final newline and exact bytes. Return one comparison digest over all selected bases and changes. No apply operation. |
| Preferences | `preference.list`, `preference.dismiss`, `preference.forget` and `preference.configure` use a verified project and principal. Configuration covers consent, pause and schedule. Changes require expected revisions. Task-derived candidates and `assistant.keep` also require task scope. | Collect only allowlisted local events after opt-in. Deduplicate by task and revision. Expire candidates and remove revoked contributions. Keep settings, history and deletes out of the central feed. |
| Team work | Use the versioned team service for directory, assignments, reviewed handovers, promotion and access changes. Add a named, versioned operation for any missing transition. Require current membership, expected entity revision, audience, evidence references and a unique command ID for changes. | Submit a reviewed, minimal shared record. Use the service receipt for uncertain outcomes. Do not mix central and private write recovery. A source-dependent record must be reauthorized for each reader. |
| Native guidance | Negotiate `macGuide.v1` and `macWebGuide.v1` independently. A local grant binds window, view generation, target, permitted verb and deadline. A web grant adds the attached tab, origin and document generation. | Swift resolves visible targets only. The daemon approves permitted navigation. Guide highlights, Act invokes one registered navigation verb and verifies the route. Stop invalidates all pending handles. The web page has no RPC access. |

#### Failure and recovery

- Bind all task operations to the active context, project, work item, task, session and actor. On a switch, flush permitted private edits or explicitly keep the unresolved input in its original context. Refuse to redirect edits. Clear protected surfaces immediately on access loss even if a save is pending.
- A planned read starts once. Check the grant, mapping, task revision, checkout generation and relevant evidence before dispatch, on completion and before display. A deadline returns still-authorized completed steps and missing coverage. Cancellation drops pending and late output. Revocation clears affected results and dependent previews. A restart can show saved drafts and an interrupted status. It cannot replay a prior read approval.
- Add checksummed migrations in order after 007, starting with workspace and artifact references, then file drafts, then private settings and consent. Verify interrupted upgrades, older-writer refusal, cleanup and generation changes on restore. For lost acknowledgements consult `request.status` and the existing fence for eligible local writes. A changed base requires a fresh comparison. Unresolved external outcomes require reconciliation.
- Protected readings use only a verified transient surface such as [the dedicated Mac transport](../mac/Sources/HarnessMac/TransientTransport.swift). Ordinary RPC, terminal history, voice, general-purpose cards, prompts, clipboard, exports and logs must exclude these readings. Lose focus, expire, revoke or change profile and the surface clears. A client without the required lifetime controls shows no protected content.
- The lead validates one entire slice at each [batch boundary](EXECUTION.md#delivery-board), including the negative path. Treat a disabled or unsupported client path as missing evidence for any promise that depends on it.

## Read by responsibility

| Contract | What it settles |
| --- | --- |
| [Workspace and migration](lld/WORKSPACE.md) | Device records, v1 import, checkout identity, checkpoints, concurrent drafts and deletion |
| [Terminal, SwiftUI and local RPC](lld/CLIENTS.md) | Wire examples, context, compatibility, view states, errors and recovery |
| [Identity, sync and recovery](lld/SYNC.md) | Account links, authorization, profile transitions, scope changes, feeds, snapshots, archive and restore |
| [Connector broker](lld/CONNECTORS.md) | Discovery, grant lifecycle, provider translation, coverage, direct and MCP read plans |
| [Knowledge and optional intelligence](lld/KNOWLEDGE.md) | Observations, exact claims, dependency invalidation, retrieval and model limitations |
| [Runs, reviews and recovery](lld/RUNS.md) | Assignment, lease, review manifest, one-use approval, target reservation, uncertain outcomes and isolation |
| [Assistant and engineering workflows](lld/ASSISTANT.md) | Intent selection, explicit project binding, retry simulations, unsent incident updates and bounded read plans |
| [Private documents and review](lld/DOCUMENTS.md) | Revisions, interactive blocks, editor isolation, thread anchors, stale decisions and recovery |
| [Relay fixtures](lld/RELAY.md) | Time-ordered inputs and controller assertions for the first local proof through four transports |
| [Traceability and verification](lld/VERIFICATION.md) | All backlog IDs, fictional answer groups, adverse cases, evidence and measurements |

## What changed in v1.2

The daemon remains the only writer. Negotiate [optional operations](lld/CLIENTS.md#operations-and-scope) through `project.list`. The [current migration ledger](../src/workspace.ts) applies 001–007 in order. An existing compatible 003 store adds 004 for workflow drafts, 005 for documents, 006 for the capability catalog and 007 for checkpoint context. These tables do not enter the metadata feed. The fixture actor uses two local clients with separate sessions. A terminal reply and a Mac decision contend for the same thread even under one principal.

| Approved interaction | Product behavior | Boundary to verify |
| --- | --- | --- |
| Ask, resume or choose among several projects | Select an explicit permitted task. Build context from saved work and approved facts. Show briefings without changing focus. | No persistent transcript, inferred checkout or implicit project transfer. Voice remains a fictional editable sample. |
| Develop and investigate in parallel | Simulate a feature policy, inspect an inert proposal and record a separate unsent incident update. Delegate bounded independent reads after confirming a plan. | No source modification, execution, live alert acknowledgement or outgoing message. |
| Create, explore and review a document | Review typed evidence and confirm one private creation. Use the same block semantics, revisions and decisions on both clients. | Scripts and styles belong to the bundled application. Scenario controls cannot change a document. The web study remains disconnected. |
| Recover after interruption | Reload acknowledged drafts by task and session. Reinspect a pending suggestion. Reject stale text or discussion before changing anything. | No stale confirmation survives a restart. Pending body drafts block acceptance. An independent work draft does not. |

### Interruption and review sequence

```mermaid
sequenceDiagram
  participant M as Mac
  participant D as Local daemon
  participant L as SQLite
  participant T as Terminal
  M->>D: Select DEV-284 and inspect the evidence
  D-->>M: Expiring preview of RFC-12
  M->>D: Confirm creation and open a thread
  D->>L: Commit body 1 then thread 1 with separate receipts
  M->>D: Prepare A and save unfinished feature checkpoint draft
  M->>D: Switch to INC-42 and save unsent update
  Note over M,T: Restart and reacquire contexts and grants
  M->>D: Restore drafts and inspect A at body 1 thread 1
  T->>D: Reply on thread 1
  D->>L: Commit thread 2 and invalidate A
  M->>D: Attempt stale A before invalidation arrives
  D-->>M: Conflict with zero body changes
  M->>D: Inspect B then explicitly accept at body 1 thread 2
  D->>L: Atomic body 2, thread 3, decision and receipt
  Note over D,M: Drop the acknowledgement
  M->>D: Query original request status
  D-->>M: One committed revision
  T->>D: Read body 2 with thread 3 still open
```

See the [exact Relay input](lld/RELAY.md), [decision contract](lld/DOCUMENTS.md) and [workflow checks](lld/VERIFICATION.md#workflow-acceptance). If the receipt cannot be established, leave the outcome unresolved and block a second decision.

## One end-to-end request

The requester asks “What is waiting on @sam, and can the change ship?” in the fictional North project. A permitted account lookup identifies the reviewer. Rig checks an exact revision against current CI evidence. Each component can return unknown without substituting another user, project, version or provider.

```mermaid
sequenceDiagram
  participant U as Terminal or SwiftUI
  participant D as Daemon
  participant S as Access service
  participant B as Connector broker
  participant F as Fictional sources
  participant K as Evidence store
  U->>D: project.list then select project and work item
  D-->>U: Local checkpoint and permitted snapshot
  U->>D: identity.resolve for @sam
  D->>S: Resolve under caller scope
  S-->>D: Visible principal and version tuple
  D-->>U: Scoped identity choice with managedView
  U->>D: investigation.start for selected subject
  D-->>U: Investigation handle
  D->>B: Approved review and CI reads
  B->>F: Resolve assignment, head and suite coverage
  F-->>B: PR-71, rev-B, ci-snapshot, ci-1
  B->>S: Revalidate access and revision before recording
  alt Still eligible
    B->>K: Record only permitted observations
    K-->>D: Missing integration result on rev-B
    U->>D: Fresh investigation.get
    D->>S: Recheck every contributing grant and current version
    alt Authorized at delivery
      D-->>U: Evidence, as-of time, decision gap and managedView
    else Grant or version changed
      D-->>U: Clear protected result and require refresh
    end
  else Visibility changed
    B-->>D: Drop result and invalidate dependent views
    D-->>U: Access unavailable
  end
```

The prior green integration result is for rev-A. If the rev-B listing is partial, report “Could not verify integration” instead of “Integration result missing.” Missing a required check prevents action approval. Neither the task owner, CI bot nor selected reviewer becomes the caller.

## Version and transaction rules

| Boundary | Owner and invariant |
| --- | --- |
| Local request v2 | Daemon. Bootstrap by `project.list`. Use project IDs for every project-bound operation. The context ID belongs to the active profile and daemon lifetime only. Request IDs identify operations and never grant authority. |
| Shared request v2 | Verified session binds organization, principal and registered device. Require incarnation, visibilityVersion and policyVersion on scoped calls after open. A change requires revalidation. No local context, path or raw draft crosses this boundary. |
| Storage migrations | Independent per-store migration ledger, ordered checksums and minimum writer. Refuse unknown or partial generations. An API or model upgrade cannot silently reinterpret stored history. |
| Metadata event v1 | Immutable event ID, project, type, expected revision, permitted payload and source time. Transactional receipt and order are authoritative. Wire contract version and provider protocol version are independent. |
| Observation and connector contract v1 | Identify evidence by source object, revision, semantics, coverage, projection scope and digest. Keep route authority separate. Pin `grantId`, `grantRevision`, `bindingId`, `bindingRevision`, `capabilityId` and `mappingVersion`. Recheck each at commit and delivery. |
| Claim decision v2 | Exact claim, supporting basis and current decision revision. Applies to a stated fact and audience. No right to act. |
| Action approval and manifest v2 | Bind the exact target, actor account, normalized arguments, content, evidence and grants. Only the control plane consumes approval. The proposed build exercises dispatch against an inert ledger only. |

Use positive integer schema versions. Represent nonnegative counters as canonical decimal strings on the wire. Reject leading zeros except `"0"`, negatives, fractions and values above signed 64-bit range. Preserve provider validators as opaque strings. Send UTC instants with millisecond precision and accept whole seconds. Examples use abbreviated synthetic aliases where noted. Approved adapters map aliases at fixture setup.

Where an immutable digest is required, use [RFC 8785 canonical JSON](https://www.rfc-editor.org/rfc/rfc8785.html) with I-JSON values and SHA-256 over the versioned payload. Hash binary artifacts as exact bytes. Use the same fixed examples for TS and Swift and compute authoritative digests in the daemon or control plane. Reject duplicate JSON keys, nonfinite numbers and lossy coercion. Never sign off a diff truncated for display. Omit only specified transport data such as the ephemeral local context from mutation identity. Changed business inputs under one ID conflict.

## Revision ownership and concurrency

| Compare-and-set operation | Required precondition | Conflict behavior |
| --- | --- | --- |
| Relink a checkout | Local project revision and current checkout generation | Keep existing binding. A changed root invalidates prior grants regardless of command success. |
| Save a draft or checkpoint | Draft revision for edits. Exact draft revision, base and current head for commit. | Retain the draft and compare against current state. Distinct tasks have separate heads. |
| First share | Confirm live preview and destination versions. Record the source journal and request before sending. | Keep the project blocked on uncertainty. Only a verified outcome installs shared authority. Only a durable server fence proving no effect releases a failed registration. |
| Archive a shared project | Current shared revision, incarnation and administrator authority | Refresh lifecycle. A local revision cannot authorize a remote transition. |
| Decide a claim or review | Exact subject revision, evidence basis and current authority | Reject stale or withdrawn evidence. Recompute from current inputs. |
| Accept a run or effect | Active task revision and lease generation, immutable manifest and target precondition | Fence late reports. Resolve any potentially applied effect before another dispatch. |

Serialize local state transitions on the database writer. Commit changes, originating request receipt and permitted events together. For shared operations lock organization, project and dependent rows in the [run lock order](lld/RUNS.md). Do not hold locks while waiting for network, model or human responses. Recheck scope at every asynchronous boundary. If the authority is unavailable, stop consequential operations.

Use separate cursors for local view invalidations, shared metadata and upstream listings. A view sequence is contiguous only within its authorized subscription. Never expose a global organization position. Reset cursors on profile change or missed history. A new snapshot and its watermark come from the same view. Recheck current authorization outside that snapshot before each page and installation. Verify lifecycle live before pushing. Missing offline rows cannot prove deletion.

```json
{"eventVersion":1,"kind":"checkpoint.changed","projectId":"checkout","subjectId":"task-7","revision":"8","sequence":"31","incarnation":"demo-incarnation","visibilityVersion":"9","policyVersion":"3","occurredAt":"2026-12-01T10:00:00.000Z"}
```

This example is an authorized local invalidation. The event causes a fresh read and carries no note, email, raw source body or permission grant. For a strictly local view the daemon supplies a fresh stream incarnation and local policy counters. An expired subscription requires resnapshot.

## Operating assumptions for review

These are proposed fixture settings. They need measurements and owner agreement before operational use.

| Concern | Design default |
| --- | --- |
| Transport | 256 KiB request and 1 MiB response including envelopes. Five seconds total for ordinary requests, including retries and authorization. Use immediate handles for longer work. Event polls wait up to ten seconds with a 12-second client deadline. Narrower limits win. |
| Investigation | At most 12 source calls including retries in 20 seconds, 256 KiB per normalized observation and 2 MiB aggregate. Page results. A fresh, authorized read is required for completed work. See [connector budgets](lld/CONNECTORS.md#budgets-and-delivery). |
| Protected content | Require `result.managedView` on every protected page. Measure `validForMs` from client monotonic request start, at most 30 seconds. Recheck by 15 seconds or earlier within the lesser of five seconds and remaining life. Clear on failure, invalidation, expiry, disconnect, logout or sleep. Keep offline-safe state separate. |
| Concurrency | One preparation per device by default, two per principal. One outstanding mutation per canonical target across aliases. Human review consumes no worker or model slot. |
| Recovery | Renew 30-second preparation leases every ten seconds. Require independent durable journal acknowledgment before a send. Restore with a new incarnation and reconstruct holds from the snapshot and journal. Missing coverage blocks dispatch. No replay of uncertain effects. |
| Retention | Synthetic snapshots five minutes, feed cursors seven days and full metadata receipts 30 days. Destroy disposable lab state after the run. Real data retention and backup policies remain unapproved. |
| Runtime | TypeScript and Node, SwiftUI client, SQLite and optional PostgreSQL. Direct and MCP reads against fictional services. Models and vector retrieval are optional. No additional language in the core path. |

## Design exit and remaining decisions

The owner approved the [build scope](ROADMAP.md#current-review-scope). The [acceptance evidence](ACCEPTANCE.md) records coverage against the [failure schedule](lld/VERIFICATION.md#failure-schedule).

## Implementation constraints found during review

- The original parser failures and fixed-path host control have been corrected. The [safety boundary](SECURITY.md#host-probe-warning) still excludes actual guest trials and agent writes.
- Versioned claims use typed source families, content, evidence membership and change epochs. A legacy claim without a v2 basis cannot become current evidence by being read.
- The current SQLite upgrade backs up the legacy registry, imports project checkpoints and keeps v1 notes as a compatibility surface. Seven migration records cover identity, work, evidence, flows, documents, the ranked capability catalog and checkpoint context. A separate receipt seal detects restoration behind the last acknowledged v2 edit. A complete device loss and restoration of every file together need independent recovery evidence.
- Team state uses scoped fixture aggregates and an independent inert ledger. No live provider, operating policy, deployment sizing, commercial agreement or production recovery guarantee has been validated.
