# Local RPC and client behavior

This [low-level design](../LOW_LEVEL_DESIGN.md) specifies v2 for DATA-1, WORK-1 and WORK-2. The [daemon](../../src/daemon.ts) serves both v2 and legacy project operations. [Studio](../../src/studio.ts) and the [Mac bridge](../../mac/Sources/HarnessMac/RigState.swift) share a bounded stdin transport for v2. See [implemented operations](../../src/operations.ts) and [acceptance evidence](../ACCEPTANCE.md) for current coverage.

## Wire contract

Both clients use HTTP/1.1 `POST /v2/rpc` with `application/json` over the private Unix socket. Verify same-user ownership, a private state directory (0700) and socket (0600). Refuse a blank or relative override, symlink substitution or ownership mismatch. No TCP fallback. The OS account is trusted locally. The daemon resolves the authenticated organization, principal and device independently of request fields or headers.

The TUI uses the shared Node client. SwiftUI calls the same transport through a bundled, version-matched Node bridge using a fixed executable and script from the installation. Send one bounded request through stdin, close it, read one response from stdout and drain diagnostics separately. Never use a shell or put request data in arguments, environment or temporary files. Pass only required runtime and private state configuration. A valid daemon error survives the bridge. Launch failure, malformed output or a mismatched request ID is a transport failure.

The synthetic INC-42 queue delay has its own read-only transport. [The Mac view](../../mac/Sources/HarnessMac/TransientMetric.swift) sends `lab.transientMetric` over [the same private socket](../../mac/Sources/HarnessMac/TransientTransport.swift) using `POST /v2/view`. Require the current project, task, work item, session, context and expected grant revision. The ordinary RPC and CLI reject this operation. Only the ephemeral read returns the metric. Its project UUID identifies this fixture incarnation. A new request needs an explicit click. The view expires within 1,200 ms including connection time, clears on losing focus and checks access while displayed. The queue sample is independent of the offline-safe p95 series.

The web concept is a labeled, offline walkthrough of fictional states. Keep interactions in memory only. It has no daemon or service connection, storage, telemetry, external assets or real actions. A simulated decision supplies no approval or acceptance evidence.

### Example checkpoint save and alternative responses

```json
{
  "version": 2,
  "requestId": "819f517c-ae5c-4819-8bc5-67914bb23d17",
  "operation": "work.save",
  "projectId": "10000000-0000-4000-8000-000000000001",
  "input": {
    "contextId": "ctx-demo",
    "workItemId": "40000000-0000-4000-8000-000000000004",
    "taskId": "20000000-0000-4000-8000-000000000002",
    "sessionId": "50000000-0000-4000-8000-000000000005",
    "draftId": "60000000-0000-4000-8000-000000000006",
    "draftRevision": "3",
    "expectedRevision": "7"
  }
}
```

```json
{"version":2,"requestId":"819f517c-ae5c-4819-8bc5-67914bb23d17","ok":true,"result":{"workItemId":"40000000-0000-4000-8000-000000000004","taskId":"20000000-0000-4000-8000-000000000002","revision":"8","savedAt":"2026-12-01T10:00:00.000Z"}}
```

```json
{"version":2,"requestId":"819f517c-ae5c-4819-8bc5-67914bb23d17","ok":false,"error":{"code":"STALE_REVISION","message":"Refresh to compare your draft with the current checkpoint.","retryable":false}}
```

- Accept one UTF-8 object. Limit requests to 256 KiB and responses to 1 MiB including envelopes. Bound bytes while streaming. Reject invalid encoding, duplicate keys, unknown request fields or operations and unsupported versions before dispatch. Page long lists and diffs. An incomplete diff cannot enable approval.
- Return HTTP 200 for success. Use 400 for malformed input, 401 for invalid context, 403 for denied operations, 404 for unavailable objects, 409 for conflicts, 413 for oversize and 5xx for service failures. Use the error envelope whenever a valid request ID can be recovered. Otherwise return an empty error body. Never echo rejected data.
- IDs are opaque strings. Use canonical unsigned decimal strings for revisions and sequence numbers, preserving values beyond JavaScript's safe integer range. `"0"` means absent in a create precondition. Use UTC RFC 3339 timestamps ending in Z with optional milliseconds. Omit optional fields unless the contract explicitly permits null. Clear editable text with an empty string.
- Match every response to the originating request, context and view generation. Ignore additive response fields. Unknown required states, missing fields or incompatible versions disable affected actions and prompt refresh or upgrade. Never silently fall back to v1. Retire v1 mutations before a migrated store admits v2 writers.

## Operations and scope

`project.list` bootstraps the current profile. Return a daemon-issued `contextId`, `deviceId`, local or shared `principalId`, optional `orgId`, authorized project summaries and optional `suggestedId`. Only this request may carry a launch directory hint. Echo `contextId` inside every subsequent input. Bind it to the profile and daemon lifetime. Reject expired contexts on profile switch, logout or restart. A context cannot replace live permission checks. Require top-level `projectId` for each project-bound operation. Check that all nested IDs belong to that scope.

**Optional v1.2 operations.** The `project.list` response may include `capabilities`, an array of distinct string identifiers. Advertise only implemented families. `assistant.v1` covers routing and previews, `flow.v1` covers feature and incident work, `assistantPlans.v1` adds bounded investigation plans, and `documents.v1` covers local documents, threads and suggestions. An absent list means none of these extensions. Ignore unknown capabilities and disable missing actions. Check current authority on every invocation. Use [Assistant operations](ASSISTANT.md) and [document operations](DOCUMENTS.md) with this same v2 envelope. An unfiltered `assistant.route` request has no top-level project and can only return choices within the active profile. A project filter uses top-level `projectId`. An explicit selection must identify the chosen project.

| Operation | Input and result |
| --- | --- |
| `project.add`, `project.get`, `project.relink`, `project.archive` | Add takes an explicit local folder and private label, returning a new ID. Get returns availability, authority, localRevision, checkoutGeneration, optional sharedRevision and permitted actions. Relink requires a selected folder, current checkoutGeneration and local expectedRevision. For archive, send the displayed authority and its expectedRevision. A shared archive requires sharedRevision, a current binding and an online decision. Reconfirm on conflict. |
| `profile.select` | Select a daemon-known local profile by opaque handle. On switch flush permitted edits, drop the previous context and protected results, then repeat `project.list`. |
| `sync.share`, `sync.link`, `sync.unlink` | Preview audience and validated public alias before sharing. Link an authorized remote ID to an explicitly selected existing folder. Unlink removes a device binding. Confirm the displayed revision of the affected record. |
| `sync.start`, `sync.status` | Start returns a `syncId`. Status reports progress, connection state and permitted conflicts for the profile. |
| `work.list`, `work.create`, `task.create`, `session.open` | List project work. Create an objective, add a separately targeted task and open a new or identified session. Each result carries the assigned IDs. |
| `session.resume` | Read one existing session by all three scoped IDs. Return current session revisions, checkpoint, authorized flow drafts and the first document page from one transaction. Reuse `document.list` for subsequent pages. No session creation or evidence acquisition. |
| `context.get` | Validate an existing context and return identifiers for the local recovery marker. This avoids opening another context for every helper process. |
| `work.review` | Submit the seen token returned by `work.get` as `reviewToken` in the current session. Reject stale tokens. Preserve unresolved work. |
| `work.get`, `work.saveDraft`, `work.save`, `work.discardDraft` | Load a checkpoint and permitted drafts by work item and task. Mutations also identify session and draft. Preserve authoritative revisions as described below. |
| `inbox.list`, `identity.resolve` | Return scoped attention items or visible identity choices. A resolved subject filters results under the caller's permissions. Never switch principal. |
| `catalog.discover`, `knowledge.search`, `evidence.read` | Return approved capabilities, supported claims or a bounded source observation. Show source, scope, observed time, completeness, conflicts and unavailable checks. |
| `knowledge.decide` | Record a factual decision on an exact claim version. It conveys no action authority. |

Unless an operation specifies otherwise, lists use an opaque `cursor` and optional `limit` (default 25, maximum 100). Omit `nextCursor` at the end. Invalidate cursors on filter or scope changes. Keep `contextId` local, including when translating a request for another service.

Bind mutation deduplication to a UUID `requestId`, caller, scope, operation and input. Reject conflicting reuse. After a lost reply query `request.status` with `originalRequestId` under a valid matching profile. Return a permitted status and receipt reference. Treat missing or ambiguous receipts as unresolved. Never automatically repeat a mutation. A read may be retried within its deadline when `retryable` is true.

**Catalog feedback.** The local `catalog.rank` result includes `catalogVersion`, bound to the project, grant revision, discovery time and complete snapshot. `catalog.feedback` requires that version, a capability ID and a boolean `helpful`. Changed data, including a vote from a different client, requires a new ranking. A feedback preference never adds a read permission.

**Client recovery across process loss.** Before a proposed durable v1.2 edit, retain the pending request ID, operation, profile, device, store generation and opaque target IDs in the client's private local recovery state. Return the opaque local store generation with `project.list` for capable clients. Rotate it on restore. Write the marker atomically before sending. No payload, source text, access token or replayable confirmation. After a definitive result clear that marker. After interruption rebind the current context, look up the request under the matching authorized principal and fetch fresh state. An earlier request with an unknown outcome remains fenced pending reconciliation. Keep these markers separate from the daemon's authoritative transaction receipts.

For local-only flow, document, thread and suggestion changes, offer explicit `request.fenceLocal` after an unresolved lookup. Bind to the same caller, device, original ID, operation, project and intact store generation. Under the same serialized writer, return an existing authorized receipt if present. Otherwise durably reserve the original ID as cancelled before reporting no effect. Late commits must recheck that reservation inside their transaction and abort. Repeated fence queries return the same outcome. Allow a new user decision with a fresh ID only after a definite outcome. Never use this for shared effects, external writes, a restored or incomplete receipt history, or to infer absence from a timeout.

## Navigation and recovery

| Transition | Terminal and Mac behavior |
| --- | --- |
| Starting → disconnected or incompatible | Explain how to start the daemon or update the client. Offer Retry. Never create a second registry automatically. |
| Connected → picker | Show active profile, search, Add, Link and inbox. Empty state offers an existing folder. Distinguish duplicate labels by safe identifiers. Numbered terminal choices bind to the displayed IDs. A directory match is a hint only. |
| Picker → project → work → task | Confirm the project and local target. Show independent feature, incident and review sessions in the same repository. A missing or replaced checkout permits local history. `RELINK_REQUIRED` blocks checkout reads and actions until explicit relink and fresh grants. |
| Task → another tab or inbox | Keep draft, selection and scroll position per session. Closing a tab leaves runs intact. Show why each inbox item needs attention. An incoming event never moves focus or redirects work. |
| Shared service unavailable → local view | Keep permitted drafts and local history editable. Label unsynced changes. Disable shared actions and hide protected views. On reconnect restore policy, visibility and lifecycle before submitting pending work. |
| Archived or denied | Close affected views and clear protected material. Offer recovery of permitted private drafts separately. No automatic re-registration or reassignment. |

Use an independent view generation for each selection. Increment it before changing targets. Cancel outstanding view reads and discard stale callbacks, including an earlier save that would reopen the wrong tab. Preserve mutation status by request ID outside view state.

On narrow terminals, present one linear list or detail at a time. Keep the current project, task and available keys visible. Freeze numbered choices while a prompt is open. Queue ordinary refreshes until the prompt ends, then recheck the selected ID and revision before acting. Revocation and expiry interrupt immediately. Cancel invalid choices without redirecting the input.

For first use, choose Local, select an existing folder in the Mac picker or type its path at the terminal prompt, then confirm the label. Create an objective and task. The checkpoint shows branch, revision, last verified result, failed approaches, blocker, pending decision, next step and changes since the previous checkpoint. Mark unavailable fields unknown. Grant no tools and enable no sharing on creation.

For a handover, [resolve the recipient](SYNC.md) in the active organization. Disambiguate visible matches using permitted labels. Show a preview limited to both parties’ access, invalidate it on visibility change and require separate authorization before sending.

## Draft and checkpoint lifecycle

Keep the editor outside a revision-keyed Swift view. Use an in-memory client store backed by daemon-owned private drafts, keyed by profile, device, project, work item, task, session and draft. Each editor creates its own `draftId`. Reloading lists never resets an editor. Terminal edits use a prompt without history or bounded stdin, keeping text out of shell arguments.

1. **Clean → dirty.** Start from an offline-safe checkpoint revision. Edit objective, failures, blockers and next step separately from daemon-supplied verified evidence. Store the base revision and permitted base text for comparison.
2. **Dirty → saving → saved locally.** Debounce private draft writes by 500 ms, serialize per editor and flush before close. Send changed fields, `baseRevision` and `expectedRevision` for the draft, initially `"0"`. Apply acknowledgments only to the submitted edit generation. Later keystrokes remain dirty. A failed flush offers Keep editing or explicit Discard. Unacknowledged changes can be lost in a crash.
3. **Saved locally → checkpoint.** On explicit Save, flush and submit the acknowledged `draftRevision` with checkpoint `expectedRevision`, initially `"0"`. Atomically verify both versions, commit the permitted checkpoint and consume only that draft revision. Show sharing status independently.
4. **Conflict → compare.** On `STALE_REVISION`, retain the draft. Fetch current state, compare base, draft and latest per field, then offer explicit merge or discard. A merge creates a new draft against the displayed latest revision. Repeat checks on save. After restart, offer acknowledged drafts for the matching profile.

## Live views and privacy

Start from the snapshot and matching event watermark returned by `project.list` or `work.get`. Send the watermark as `cursor` in `events.read`. Long poll at most 10 seconds with a 12-second client deadline on a separate connection. Other calls default to 5 seconds. Use immediate job handles for long work. Return ordered invalidations with project, resource ID, scoped sequence, `incarnation`, `visibilityVersion`, `policyVersion` and next cursor. Ignore duplicates. On gap, disconnect, changed scope or `RESYNC_REQUIRED`, drop protected content and reload an authorized snapshot. Never infer missing records from sequence gaps.

Every protected result, including each page and any mixed or derived result, carries `result.managedView`. Its value has this shape.

```json
{"scopeId":"scope-demo","contextId":"ctx-demo","generation":"7","incarnation":"i1","policyVersion":"3","visibilityVersion":"9","validForMs":12000}
```

The daemon binds opaque `scopeId` to the authorized resources, purpose and destination. Its decimal-string `generation` changes when that authorization is invalidated. Track it separately from local selection changes. Accept only a current request for the active context and matching [access versions](SYNC.md). Reject missing or malformed protection metadata, invalidated scopes and late pages. Never combine generations. A protected response may be discarded as a unit. Keep the offline-safe checkpoint separate.

1. Each process measures its own monotonic elapsed time. Never compare clocks across processes. The daemon returns integer `validForMs` from 1 to 30,000, capped by the remaining authorization window and the earliest remaining lifetime of **every** contributing source or grant. Withhold content when no positive safe interval can be established.
2. Start the client deadline at the monotonic request start, including bridge and transport time. A 12,000 ms window with 4,000 ms elapsed leaves at most 8,000 ms. Recheck before every render. Long jobs return a handle. Fetch completed content through a fresh authorized read such as `investigation.get`.
3. Revalidate through a fresh read at 15 seconds from request start or earlier for shorter windows. Limit the refresh to five seconds or the remaining lifetime, whichever is shorter. Polling events, paging and repainting never extend an existing deadline. Clear immediately on failed refresh, invalidation, expiry, logout, disconnect or sleep. If a timer was missed, clear before repaint and require a new read. Discard outstanding replies for the cleared view.

Remove dependent summaries, selections and accessibility content with the overlay. Keep protected data out of drafts, indexing, notifications, logs and UI restoration. Withhold it from unmanaged terminals, scrollback and redirected output. An alternate screen alone cannot ensure erasure. Use a managed transient view or a separately authorized export. Previously exported copies cannot be recalled.

## Review, execution and interruption

- Use `run.submit`, `run.list` and `run.status` to track [preparation and dispatch](RUNS.md). `run.cancel` requests cancellation. `run.resume` starts fresh preparation only for eligible failed, stale or rejected work.
- At `waiting_review`, `review.get` shows the target, base, immutable diff, changed evidence, required checks, expiry and risk. In [PR-71](../examples/work-scenario.json), the integration pass on rev-A cannot satisfy rev-B. Returning after interruption requires reloading the exact proposal. Never restore a checked confirmation.
- `review.decide` sends `taskId`, task `expectedRevision`, `proposalId`, `manifestDigest` and approve or reject. `action.dispatch` requires a separate confirmation, refreshed task revision and `approvalId` for that manifest. Disable dispatch offline or without the required isolation and target preconditions. Only the daemon can obtain a reservation. On `STALE_APPROVAL`, show what changed and request new review.
- On `OUTCOME_UNKNOWN`, show `action.status` and a persistent reconciliation entry accessible through `run.list` filtered to `needs_reconciliation`. Block conflicting actions. Archiving closes ordinary views. A separate resolver grant retains a path from the inbox to this filtered list and action detail for the named project. Only a currently authorized resolver may submit `action.resolve` with action ID, action revision, evidence, outcome and reason.

### Implemented synthetic resolver

The inbox advertises a fixed `resolutionView` on team profiles. A list read includes no remote identifiers, case counts or server request. Studio directs the operator to **Review holds** on Mac. The following operations use the private Unix socket and `Cache-Control: no-store`. Ordinary RPC refuses them.

| Socket operation | Contract |
| --- | --- |
| `POST /v2/view` · `team.resolutions` | Supply the current context and an optional opaque cursor. Return at most five authorized active, archived or retained references. An explicit resolver grant is required for each project. The server binds pagination to the principal, authority versions and exact visible case set and checks it again at delivery. A `check` poll returns protection metadata and an empty list. |
| `POST /v2/view` · `team.resolutionDetail` | Supply context, generation, project, action and revision. Check membership around `actions/status`. Only a final independent receipt can produce a single-use decision handle. A new inspection replaces the earlier one. |
| `POST /v2/resolution` · `team.resolve` | Accept only the context, decision handle and explicit confirmation. The daemon supplies the reviewed evidence, revision, outcome and fixed reason. Consume the handle before transmission. Recheck membership, deadline and live review before the one attempt. On uncertainty refresh status without replay. |

The [Swift overlay](../../mac/Sources/HarnessMac/ResolutionPanel.swift) caps each display at 12 seconds from the initial request and checks access every second. Paging and inspection cannot extend this window. Failed checks, scope changes, loss of focus, sleep and teardown discard the displayed state. The [loopback test](../../test/resolution.test.ts) checks denial, loss of a successful reply and absence of private markers on disk.

## Accessibility and verification

Support keyboard-only navigation, explicit Save, Escape to back out and a neutral default on confirmations. Preserve focus after refresh. Use named controls, scalable text, VoiceOver reading order, text status alongside color and a linear terminal mode. Sanitize terminal control sequences. Announce significant changes once. Never silently alter an approval diff to fit the screen.

Check identical JSON fixtures through TypeScript and Swift decoders, including Unicode split across chunks, large revisions, omitted fields, unknown statuses and malformed replies. Exercise both entry points with concurrent edits, account switch during search, delayed events, a lost save receipt and a suspended review. Verify keyboard and screen reader paths on a live Mac. Record results separately from this specification.
