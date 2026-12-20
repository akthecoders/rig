# Runs, review and external actions

**Proposed v2 contracts · RUN-1, RUN-2, REVIEW-1, SAFE-1, SAFE-2, AGENT-1.** Part of the [low-level design](../LOW_LEVEL_DESIGN.md). The [authority decisions](../DESIGN_REVIEW.md) separate preparation, human review and dispatch. A local project can prepare a proposal. Shared assignments, cancellation, approvals and action reservations require the live control plane. An outbox entry can never authorize execution.

## Existing state and migration

The [fixture job table](../../server/tasks.sql) has an owner, project, phase, device and lease generation. The [handler](../../server/tasks.ts) locks an owner feed row, lists the newest 100 jobs and rolls back its expiry sweep on a rejected finish. It cannot resolve uncertain work. The pending [SQLite claim decisions](../../src/registry.ts) review individual facts. Neither a claim decision nor an upstream PR approval is a Rig action approval.

Disable v1 writers, drain transactions and close dispatch server-wide. Snapshot and count rows by owner and phase. Copy original records into a restricted, read-only legacy table keyed by `(owner_id,id)`. Preserve completed and cancelled history. Freeze queued jobs for explicit resubmission. Create one recovery case per running or unresolved job with no live lease. Verify counts and duplicate-free rerun. Roll back only before v2 writes, with writers fenced.

V1 lacks canonical targets. Keep dispatch closed across all projects until every open case has a verified target hold or conclusive no-effect resolution. Require verified organization, principal, project and target mappings before attaching history. Quarantine unknown mappings. Never infer identity from a token digest or import an approval.

## Shared records

Use PostgreSQL. In the table below, **S** means `(org_id,project_id)`. Prefix each primary key, unique constraint, index and project foreign key with S unless explicitly stated. Use UUIDs, positive bigint revisions and generations, UTC timestamps and constrained state values. Require same-task composite references through unique keys on `(task_id,child_id)` for each child. Verify principal and device references within the organization.

| Table and primary key after S | Required data and constraints |
| --- | --- |
| `run_tasks(task_id)` | Opaque work_item_id, requester_id, assignee_id, device_id, target_id, input_digest, phase, revision, last_generation initially zero, created_at, updated_at. Index queued rows on (device_id,created_at,task_id) and inbox on (phase,updated_at,task_id). |
| `run_dependencies(task_id,requires_task_id)` | Both reference tasks. Reject self-reference, cycles and cross-project links. Freeze the graph on submission. |
| `run_attempts(attempt_id)` | task_id, kind (prepare or dispatch), principal_id, device_id, generation, incarnation, policy_version, visibility_version, checkout_generation, base_ref, input_digest, adapter_version, optional model_version, state, lease_until, deadline, checkpoint_ref. Unique (task_id,generation), partial unique active (task_id), expiry index on lease_until for active rows. |
| `run_proposals(proposal_id)` | task_id, prepare_attempt_id, manifest_version, manifest_digest, immutable manifest, artifact_ref, created_at. Unique prepare_attempt_id. |
| `action_approvals(approval_id)` | approval_version (2), task_id, proposal_id, manifest_digest, decision, reviewer_id, reviewer_visibility_version, decided_at, expires_at, consumed_at, invalidated_at. Unique proposal_id. A rejection cannot be consumed. |
| `action_intents(action_id)` | task_id, dispatch_attempt_id, approval_id, broker_instance_id, request_digest, target_key, expected_target_version, state, revision, reserved_at, started_at, deadline. Unique approval_id and dispatch_attempt_id. Index unresolved (state,reserved_at,action_id). |
| `action_receipts(action_id)` | Immutable verified provider reference, response digest, observed target version, outcome and observed_at. |
| `action_resolutions(resolution_id)` | action_id, prior_revision, resolver_id, outcome, evidence_ids, reason, resolved_at. Unique action_id. |

One private server-wide `target_holds` table has primary key `target_key` and an optional composite foreign key to the scoped intent. Derive the key from the verified origin, upstream tenant and immutable repository or service identity, including environment for services. Serialize the whole repository across aliases and branches. Never derive it from a folder, project name or credential. Reject ambiguous identity. Holds survive lease expiry.

Private server-wide `recovery_cases(case_id)` stores origin, unique source key (legacy owner and job or scoped action ID), verified scope when known, revision, state and optional hold reference. Index open cases by target. Under the target lock, retain a hold until both the live intent and every attached case are resolved. A recovery case never authorizes dispatch.

## Wire contract

Local clients use Unix socket `POST /v2/rpc` with the [client context](CLIENTS.md) in every input. Example request and response for a fictional task follow.

```json
{"version":2,"requestId":"6b885b82-2d3d-4128-bde2-858aa5d2f7cd","operation":"run.status","projectId":"10000000-0000-4000-8000-000000000001","input":{"contextId":"ctx-demo","taskId":"20000000-0000-4000-8000-000000000002"}}
```

```json
{"version":2,"requestId":"6b885b82-2d3d-4128-bde2-858aa5d2f7cd","ok":true,"result":{"managedView":{"scopeId":"task-demo","contextId":"ctx-demo","generation":"4","incarnation":"i1","policyVersion":"3","visibilityVersion":"9","validForMs":12000},"taskId":"20000000-0000-4000-8000-000000000002","phase":"waiting_review","revision":"4","proposalId":"30000000-0000-4000-8000-000000000003","updatedAt":"2026-12-19T10:00:00.000Z"}}
```

The daemon posts to `/v2/projects/{projectId}/{runs|reviews|actions}/{verb}` using the local suffix as verb, except for the dispatch sequence below. Carry `version`, `requestId`, `incarnation`, `policyVersion`, `visibilityVersion` and `input`. Derive `orgId`, `principalId` and `deviceId` from authentication. Reject mismatched bindings. Encode counters as decimal strings. Git object IDs and provider validators are opaque strings. Bound requests to 256 KiB, responses to 1 MiB and control calls to five seconds.

| Local operation | Input and result |
| --- | --- |
| `run.submit` | taskId, workItemId, targetId, inputDigest, requiresTaskIds and approved input references. Assign the authenticated device. Return task status. |
| `run.list`, `run.status` | Optional phase, limit and opaque cursor for lists, taskId for detail. Page by (updated_at,task_id) within a scoped snapshot, default 25 and maximum 100. Query needs_reconciliation independently, including archived projects for authorized resolvers. |
| `run.cancel`, `run.resume` | taskId and expectedRevision. Resume requires fresh inputs and starts preparation only. Return current phase and revision. |
| `review.get` | taskId, proposalId and optional cursor. Return manifest, digest, normalized effect arguments, target, actor account, exact diff pages, previous revision changes, affected callers, incomplete coverage and checks. Reject an incomplete review on decision. |
| `review.decide`, `action.dispatch` | taskId, expectedRevision, proposalId and manifestDigest. Include decision (approve or reject) for review and approvalId for dispatch. Return approvalId on approval or actionId and state for asynchronous dispatch. |
| `action.status`, `action.resolve` | actionId. Resolution adds expectedRevision of the intent or recovered case, outcome (applied or not_applied), evidenceIds and reason. Return outcome and revision. |

Validate contextId against the active daemon profile and lifetime, then strip it before forwarding. For mutating commands store a scoped receipt keyed by principal, device and request ID with operation and payload digest in the state transaction. Use distinct request IDs for reserve, begin and receipt, linked to the originating local request. Reject a changed replay. On identical replay reauthorize and return only current status, never dispatch permission. Recheck visibility before delivery. Clear restricted views on change or disconnect and enforce the 30-second display cap. Keep protected proposals out of local durable storage.

Only the assigned principal and device may prepare or dispatch. Allow cancellation by the requester or project administrator. Require separate reviewer and resolver grants for their respective actions. Check the configured separation of duties against stable principal IDs. Deny unknown policy. A project administrator may archive but cannot thereby approve or resolve.

## State transitions and concurrency

| Task phase | Event and required result |
| --- | --- |
| New → queued | Authorized submission. Only completed dependencies permit claim. |
| queued → preparing | Assigned daemon claims the oldest eligible task. Create an active preparation attempt and advance generation. |
| preparing → waiting_review | Accept a validated immutable proposal. Close the attempt and release all compute slots. A read-only task may instead complete with verified evidence. |
| preparing → failed | Deadline, crash or lease expiry before publication. Discard late results. |
| waiting_review → approved or rejected | Authorized human decides once on the current proposal. |
| waiting_review or approved → stale | Changed prerequisites or expired approval. Invalidate the old decision. |
| failed, stale or rejected → queued | Explicit resume after new validation. Require a new proposal and decision. |
| approved → dispatching | Reserve target, approval and new dispatch attempt atomically. |
| dispatching → complete or failed | Verified applied or definitive no-effect receipt. Release hold and close attempt. |
| Any unfinished task → cancelled or needs_reconciliation | Cancellation, archive or access loss fences attempts and approvals. Outstanding intents keep the hold and require reconciliation. Dispatch expiry or uncertain result follows the same rule. |
| needs_reconciliation → complete or failed | Authorized evidence-based resolution only. No automatic retry or reassignment. |

Lock organization, project, task, attempt, approval, target and intent in order, sorting peer keys. Serialize quota checks under the organization lock. Increment task revision on each transition and commit the corresponding event with it. Never wait for an external call inside the transaction. Default to one preparation per device, at most two independent preparations per principal. Test two per device only under an explicit budget. Cap preparation at five minutes, 20 approved reads and one optional model request. Exhaustion saves a permitted checkpoint and fails the attempt.

Daemon-only `runs/claim` returns attemptId, generation, leaseUntil and deadline. `runs/heartbeat`, `runs/publish` and `runs/fail` require taskId, attemptId, generation and the original live binding. Use server time, a 30-second lease, heartbeat every ten seconds and no renewal beyond deadline. Stop work on loss of authority. Check expiry on every transition. Independently sweep overdue rows every five seconds, committing expiry even when a stale caller receives `STALE_LEASE`.

## Exact review and dispatch

Manifest v2 binds the fields in the example below. Resolve the exact [connector mapping](CONNECTORS.md) by capabilityId, mappingVersion and bindingId. Pin bindingRevision, actor accountId, canonical targetKey, environment and every required grantId and grantRevision pair. Sort grants by ID. Use repository-relative paths only. Show the exact authorized arguments, including defaults and destination, and immutable artifact bytes. If any effect is hidden, refuse approval.

Digest normalized arguments and exact artifact bytes separately. Compute requestDigest over the canonical object containing manifestVersion, accountId, targetKey, expectedTargetVersion, operation, argumentsDigest and artifactDigest. Compute manifestDigest over the entire manifest including requestDigest. Use SHA-256 and RFC 8785 canonical UTF-8 for JSON. At reserve and begin reconstruct the effective operation from the pinned mapping and current authority. Require both digests and the outgoing effect to match or return `STALE_APPROVAL`.

Require explicit sharing permission for the manifest, artifact and evidence. Upload with `runs/chunk` in chunks of at most 128 KiB before base64 encoding. Bind each chunk to proposal, attempt, generation, index, count and digest. Reject mismatched duplicates, gaps and aggregates over 8 MiB. Seal the artifact only when its assembled digest matches. Require a complete digest-checked preview and track page delivery against reviewer, device, proposal and visibility. Delivery cannot prove human attention. Require explicit confirmation, current reviewer rights, every required check on this revision and unchanged evidence for approval. In [PR-71](../examples/work-scenario.json), integration on rev-A cannot satisfy rev-B. Expire approvals after 15 minutes or earlier policy expiry.

```mermaid
sequenceDiagram
  participant B as Device broker
  participant S as Control plane
  participant J as Independent journal
  participant U as Inert ledger
  B->>S: actions/reserve with actionId and exact approval
  S->>S: Consume once, save intent, hold target
  S-->>B: Fresh dispatch lease
  B->>S: actions/begin with attemptId and generation
  S->>J: Append reserved action and await durable acknowledgment
  S->>S: Revalidate and transition once to sending
  S-->>B: One live response permits one send
  B->>U: Conditional operation keyed by actionId
  alt Definitive result
    B->>S: actions/receipt with verified result
  else Missing or uncertain result
    B->>S: actions/uncertain or lease expiry
  end
```

1. Generate actionId before reserving. Bind brokerInstanceId to the authenticated broker process, renewed on restart. Revalidate the approval, reviewer and executor grants, active project, checkout, isolation and target precondition. Require conditional update and target-enforced single-use expiry before reservation or return `PRECONDITION_UNAVAILABLE`. Atomically acquire the hold, consume the approval and create the reserved intent and dispatch lease. A busy target rolls back everything and returns `TARGET_BUSY` without naming the competing task.
2. Post-reservation commands carry taskId, actionId, attemptId, generation, brokerInstanceId and intent expectedRevision. Increment intent revision on each change. On begin, journal the committed reservation outside the transaction as described below. After durable acknowledgment repeat the checks and conditionally transition reserved to sending once. Failure after reservation keeps the hold pending reconciliation.
3. Only the original live broker may send immediately. Bind the one-use authorization to brokerInstanceId, actionId, incarnation, generation, targetKey, requestDigest and absolute expiry at the earliest of reservation plus 30 seconds, lease, approval and grant deadlines. Reject delayed or replayed replies. Allow at most ten seconds within the remaining budget, with no retries. The ledger atomically checks the authorization, current incarnation, expiry and expectedTargetVersion at effect time and records the outcome by actionId.
4. Commit receipt, outcome, event and eligible hold release together. Cancellation cannot recall an applied effect. Late receipts are reconciliation evidence. On lost replies query status by task or action ID. Never resend. Example failure follows.

```json
{"version":2,"requestId":"4d5102e2-8677-449b-af0d-d2870bfa45af","ok":false,"error":{"code":"OUTCOME_UNKNOWN","message":"Check the action record before proceeding.","retryable":false}}
```

### Example review binding

For a synthetic review use an independently generated eligible proposal. PR-71 as supplied fails its CI requirement. Never turn that failed case into an executable example. In this illustration digests, revisions and IDs stand for fixture-provided values. The server constructs the manifest from authoritative records and compares exact canonical bytes.

```json
{
  "manifestVersion":2,
  "orgId":"north","projectId":"checkout","taskId":"task-7",
  "prepareAttemptId":"attempt-1","proposalId":"proposal-2",
  "principalId":"n1","deviceId":"dev-a",
  "incarnation":"lab-a","policyVersion":"3","visibilityVersion":"9",
  "targetId":"fixture-ledger","checkoutGeneration":"6","baseRef":"rev-C",
  "targetKey":"fixture-origin/tenant-a/ledger/lab","environment":"lab",
  "bindingId":"ledger-binding","bindingRevision":"5","accountId":"actor-a",
  "grants":[{"grantId":"fixture-grant","grantRevision":"2"}],
  "capabilityId":"ledger.record","mappingVersion":"3",
  "expectedTargetVersion":"ledger-4","operation":"fixture.record",
  "argumentsDigest":"fixture-args-digest","requestDigest":"fixture-request-digest",
  "allowedPaths":[],"artifactDigest":"fixture-artifact-digest",
  "evidence":[{"id":"synthetic-complete-checks","revision":"results-C"}]
}
```

For this example the reviewer sees the normalized arguments `{"entry":"reviewed","ledger":"fixture-ledger"}`. The test controller injects an inert ledger. Production `action.dispatch` stays disabled. Do not expose test helpers through the production socket, configuration or connector catalog. Fixture receipts and decisions cannot be imported as real authority.

## Recovery and isolation checks

Before granting a send, append a v1 record to a restricted journal independent of the server backup. Key it by orgId, projectId and actionId. Include taskId, attemptId, generation, brokerInstanceId, incarnation, targetKey, deadline, manifestDigest and requestDigest. Assign contiguous positions at durable append. Reject changed duplicates. Never journal credentials or payloads. Missing acknowledgment denies the send. Capture the journal head as the backup watermark before starting the database snapshot.

After restore, isolate old writers and rotate incarnation outside restored state and at the ledger. Invalidate prior approvals, leases and cursors. Verify contiguous journal coverage from the backup watermark through the fenced head. Include outstanding snapshot intents. Before reopening dispatch, restore holds and mark uncertain intents `needs_reconciliation`. For missing intents create restricted recovery cases and holds from journal records, without recreating authority. Keep dispatch closed on a gap or unmapped target.

On timeout, restart or cancellation with an open intent, mark it `needs_reconciliation` and fence the attempt. Require independent final evidence. For `not_applied`, also prove target-enforced expiry or durable invalidation of the original send and no pending effect. An empty list or expired local lease is insufficient. Inconclusive cases stay blocked. Commit resolution, outcome, event and eligible hold release together. Consumption is irreversible.

List recovered scoped cases under `needs_reconciliation` even when the task is absent. Use `action.status` and `action.resolve` with the case revision. Legacy jobs require a separately authorized operator. For both, write an immutable audit entry keyed by case ID with prior revision, verified mappings, outcome, resolver, evidence IDs, reason and timestamp. Resolve each case once under lock. Never synthesize a v2 approval.

The [baseline warning](../SECURITY.md#host-probe-warning) still governs testing. Pending [gate edits](../../src/isolation.ts) propose pre-start inspection and additional evidence checks. They have no acceptance here. Require independent review of runtime, guest, worker executable, launcher, evaluator and probe. Call `workerPermission()` before launch. Deny missing, stale or mismatched proof with `ISOLATION_REQUIRED`. Require an approved non-root, resource-limited guest, no network, credentials, host socket or extra mounts, a read-only export and a bounded artifact directory. Reject traversal, links, devices, unexpected files or outputs above 8 MiB. Remove only verified run-owned resources. No worker performs external dispatch.

For acceptance race two aliases, replay an approval, change the base during review and require `STALE_APPROVAL`. Revoke a principal mid-read and expect `ACCESS_DENIED`. Lose each dispatch response, restore a pre-reservation snapshot and try a delayed finish. Confirm zero duplicate effects. Add 101 newer jobs and locate the original unresolved action. Reject stale resolutions and verify a single authorized resolution frees the target. Demonstrate safe host controls and pre-start refusal before any worker trial.

In the inert lab, swap accounts under the same mapping version and require fresh review. Pause after begin past expiry with the base unchanged and assert zero late effects. Restore without the intent and resolve the reconstructed case once. Remove a journal entry and verify dispatch stays closed. Migrate two unknown jobs for one target and verify a second project remains blocked until both resolve.
