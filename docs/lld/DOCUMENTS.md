# Local documents and review

**LLD v1.2 proposal · 20 December 2026.** DOC-1 covers storage and recovery, DOC-2 covers editing and rendering, and DOC-3 covers threads and suggestions. The [approved interface](../UI_DESIGN.md#review-an-interactive-document) and [component research](../DOCUMENT_REVIEW.md) inform this design. The [approved build](../ROADMAP.md) includes the [local editor](../../ui/documents/review.js) and [daemon storage](../../src/documents.ts).

## Authority and data boundary

The daemon owns one private document history per profile, principal, device and task. The Mac and terminal clients operate on the same history through independent sessions. The owner can write and review their own work. A reply from the other client carries the same principal. Names in the browser study are fictional. This scope excludes additional authors, remote collaboration, document sync, publication, external notifications and HTML export.

In Relay, DEV-284 is the feature task and RFC-12 labels a document on it. INC-42 is a separate task. A document link is an opaque scoped reference. A checkpoint can refer to a revision without embedding a document in its short text fields. Neither reading a link nor accepting text authorizes a source read, code change, factual approval or dispatch.

| Input class | Read and persistence rule |
| --- | --- |
| Private user text and explicitly offline-safe fixture data | Persist within the owning local store only. Capture source revision, route, grant and observation time for derived blocks. A disconnected snapshot is dated history. |
| Restricted, mixed, unknown or ineligible for local retention | No durable document, quotation, title, cursor, thread, suggestion, search record or draft may derive from this input. Keep any authorized context in a separate transient [managed view](CLIENTS.md#live-views-and-privacy). Disable insertion, comment capture and generation from it. Offer a fresh blank private editor or a new preview generated solely from eligible inputs. |
| Withdrawn source, invalidated route or denied principal | Fence reads, writes, pending results and dependent views before cleanup. Withhold affected documents as a unit, including counts and quoted history. Follow [invalidation and purge](KNOWLEDGE.md#invalidation-and-purge). A second route never revives an old review. |

The daemon derives provenance from the originating operation. A client cannot declare a protected result safe. Carry the union of dependencies forward on edit, duplication, restore and suggestion acceptance. Never infer that deleting a citation removed all derived text. Keep the managed overlay outside the editor, terminal scrollback, restoration state and clipboard. Clear it on expiry, revocation, disconnect, profile switch, logout or sleep and ignore late replies. Previously observed information cannot be recalled. Free typing is a user action and supplies no trusted evidence.

## DOC-1 · Store and recovery

Use the [workspace store](WORKSPACE.md#storage-contract) and migration process. After the assistant migration, SQLite migration `005` creates empty strict tables and records its checksum and minimum writer. Never interpret old checkpoints or the HTML demonstration as document data. Check foreign keys and integrity before activation. A repeat migration is a no-op. Refuse incompatible writers and use forward repair after admitting new writes.

Use T from the workspace specification. D means `(project_id,work_item_id,task_id,document_id)`. All child keys include their full parent and reference it by foreign key. Scope session references to T. Generate persistent IDs in the daemon. Use decimal-string revisions on the wire, with independent counters for body, draft, discussion and proposal. The first committed version is one. A document save never increments the task checkpoint.

| Table and key | Content and invariants |
| --- | --- |
| `documents(D)` | Owner principal, private audience, schema version, head revision, updated time and state active, quarantined or deleted. Index T, owner and updated time. |
| `document_revisions(D,revision)` | Immutable title, block tree, parent revision absent only on creation, actor, time, source kind, validated edit map and content digest. Parent is the previous head. Restore appends a new revision. |
| `document_sources(D,revision,evidence_id,route_id)` | Authorized source version, head generation, coverage, binding, grant, mapping and respective versions, digest and observed time. Link local [observation routes](KNOWLEDGE.md) and index reverse dependencies for invalidation. |
| `document_drafts(D,session_id,draft_id)` | Base revision, draft revision, block tree, title, permitted dependencies, optional selection and updated time. Open, consumed or discarded. Clear consumed and discarded payloads while retaining a revision fence. |
| `document_draft_sources(D,session_id,draft_id,evidence_id,route_id)` | Keep the draft’s dependency union including sources first introduced during editing. Index reverse lookups by route and grant generation. Check for withdrawal at save, reopen, rebase, restore and purge. On commit transfer dependencies to the revision in the same transaction, then clear the consumed draft links. |
| `document_anchor_history(D,thread_id,thread_revision)` | Append the original and every moved, detached or reattached anchor with body revision, actor, time and transition. Apply the same access and deletion rules as the thread. |
| `document_threads(D,thread_id)` | Independent version, original revision and anchor, current revision and anchor, attached or detached, open or resolved, owner and updated time. Index D, open state and updated time. |
| `document_messages(D,thread_id,message_id)` | Immutable actor, body, thread version and time. Unique message per thread version. |
| `document_suggestions(D,thread_id,suggestion_id)` | Immutable proposal payload and digest, independent state revision, pending, accepted, rejected or stale, optional deciding principal, time and resulting body revision. At most one pending per thread. |

Retain acknowledged drafts until consumed, discarded or deleted. Keep revisions, decisions and anchor history until explicit scoped deletion or mandatory withdrawal. Archive closes the regular editor and preserves eligible private history for recovery. Deletion requires the [workspace preview and fence](WORKSPACE.md#inbox-and-deletion), checks pending drafts and invalidates all descendants, cursors and previews. Erase eligible child content before releasing storage. Keep minimal request fences and tombstones without body content. Reconcile deletions and withdrawals before restored data is readable. A restore invalidates earlier confirmations. Destroy the dedicated fictional store at the end of its test. These are lab retention rules.

### Operations

On the first save of a new block, the editor may send `selection.blockIndex` with scalar offsets `from` and `to`. The daemon resolves that zero-based position only when the submitted block has no ID. It returns the assigned ID and stores an ordinary `blockId` selection. Existing blocks require their stable ID. A request containing both forms fails. The same Unicode boundary checks apply in both cases.

Advertise `documents.v1` in the optional capabilities list of `project.list`. Unsupported clients disable document operations. Use the [v2 envelope](CLIENTS.md#wire-contract) with top-level `projectId` and `input.contextId`, `workItemId`, `taskId` and `sessionId`. Supply `documentId` except for creation and task listing. Validate the entire parent chain and caller even when a UUID is known. Reads return only permitted state. Use `NOT_AVAILABLE` for hidden objects. Apply ordinary five-second deadlines, 256 KiB requests and 1 MiB responses including envelopes. Refuse oversize or incomplete saves. Paginate histories and discussions with cursors tied to a snapshot, scope and generation.

| Operation | Preconditions and observable result |
| --- | --- |
| `document.create` | Owner confirms an empty document with title or the exact [Assistant preview](ASSISTANT.md) via `previewId` and `previewDigest`. Require `expectedRevision` zero, current source task, work versions, audience and evidence. Check preview expiry and consume once with the commit. Return `documentId` and `revision` one. |
| `document.list`, `document.get`, `document.history` | List the task’s visible documents. Get current or named revision with head, title, body, digest, dated source status, permitted draft references and event watermark. History lists revision metadata. Fetch base and current by exact revision for comparison. |
| `document.saveDraft`, `document.getDraft`, `document.discardDraft` | First save uses draft `expectedRevision` zero and returns an assigned `draftId`. Later writes require that ID and exact draft counter. Save records `baseRevision`, full bounded candidate and selection. Get returns the authorized draft for its session. Discard clears only the named revision after confirmation. |
| `document.save` | Require current body `expectedRevision`, `draftId`, `draftRevision` and matching base. Append the next body, advance head, remap anchors, invalidate old proposals and dependent artifact reviews and consume only this draft in one transaction. Return the new revision and digest. |

Serialize writes through the daemon. Check active project, session, owner, task, grants and all preconditions inside the transaction. Commit mutation, minimal local receipt and content-free invalidation together. Use event v1 with kinds `document.changed`, `documentDraft.changed`, `thread.changed` and `suggestion.changed`, opaque subject ID and its own counter. The local reader refetches on changes. No outbox entry. Bind the [canonical digest](../LOW_LEVEL_DESIGN.md#version-and-transaction-rules) to operation, scope and business inputs. Reject conflicting reuse of a request ID. A duplicate under current authority returns only the permitted original receipt. After timeout, query `request.status` using the original ID under a fresh context. If unresolved, block conflicting work and reconcile. Never repeat a write automatically.

For evidence-backed creation or acceptance, validate the approved source references through the broker before the transaction. Compare the resulting authority stamp, route versions, head generations and remaining validity again inside the writer. Reject changes or uncertain current authority. Never make provider calls under lock. Superseded evidence remains dated history only when permitted. Reopening an offline-safe design cannot fetch sources or make old evidence current.

Follow the [draft lifecycle](CLIENTS.md#draft-and-checkpoint-lifecycle) with a 500 ms debounce and one in-flight save per editor. Flush before voluntary navigation and indicate unsaved input. Persist selection as block ID and scalar offsets, separately from confirmation state. After restart bootstrap a fresh context and reopen the same eligible session. Offer acknowledged drafts and restore their selection where valid. A crash may lose unacknowledged keystrokes. A stale base can survive as a draft. On `STALE_REVISION` compare immutable base, draft and latest. Explicit merge creates a new draft against the displayed head. Restore likewise copies a named prior body into a new draft based on the current head. Validate source additions and retain draft-only dependencies on subsequent edits. Withdrawal fences a draft even if the prior committed revision never used that input. Never overwrite another client’s draft.

## DOC-2 · Format, editor and renderer

Keep `documentVersion: 1` independent of library versions. Use title of 1–160 scalar values and an ordered list of up to 256 uniquely identified blocks. Bound the canonical candidate to 128 KiB of UTF-8 including title and references. Reject malformed Unicode, NUL, duplicate IDs, unknown fields and out-of-range values. Keep prior valid state on failure. Allocate IDs for new blocks when admitting the draft, using draft-local keys for first insertion and returning the mapping. Never reuse a removed ID for unrelated content.

| Block | Version-one input |
| --- | --- |
| Heading, paragraph, list item, code | Plain text up to 8,192 scalars per block. Heading level 1–3. No executable content. |
| Evidence, table | Local authorized evidence ID and immutable source version. Tables have at most 32 rows, eight columns and 256 scalars per cell. |
| Retry, timeline, delivery flow | Fixed component version, typed inputs, units, evidence references and observation time or an explicit hypothetical label. Retry accepts integer delay 1–5 seconds, fixed or exponential strategy and the evidenced positive wait budget in whole seconds (ten for DEV-284 revision 3, five for revision 4). Limit a timeline or ordered flow to 32 entries. |

The daemon provides common evaluation and fallback text to both clients. In Relay, waits of two and four seconds give six seconds excluding request duration. Exploring a base of four gives twelve exponential or eight fixed. Exploration and Reset leave the saved inputs and check results unchanged. To update recorded inputs, preview and save an explicit draft. Refreshing sources requires a new authorized read. A requirement change makes the prior figure historical. Only recalculate against a different budget in an explicitly refreshed preview. Opening a figure never triggers retrieval.

Use a bundled, nonpersistent WebKit view inside SwiftUI for the proposed ProseMirror editor and Lit components. The editor translates selections and typed transactions to Rig data. The native host validates the main frame, exact bundled origin, current view generation, session, sender and bounded message schema. Allow only display, selection, local edit and preview intents. Native controls handle confirmation and authenticated RPC. Do not expose a general RPC proxy. Disable external navigation, network loads, file access outside the sealed bundle, popups, downloads, executable paste, arbitrary style or markup injection and persistent browser storage. Require a restrictive content policy with local packaged resources only. Render text through safe bindings. Imported HTML is never executed.

Use semantic reading order, named controls, visible focus, keyboard selection, reduced motion, zoom and a text summary with units. Terminal users can select a numbered block, confirm an exact quoted span, edit text, inspect tables and steps, compare revisions and decide on the complete diff. Escape control sequences and keep text out of history and process arguments. Fall back to equivalent native text for unsupported display components. Reject attempts to rewrite an unknown schema through a lossy adapter.

Before shipping the rich editor, verify exact locked archives, transitive dependencies, licenses, notices, offline packaging, accessibility and a network-denied test using malicious fixture data under the [dependency policy](../DEPENDENCIES.md). Record evidence for both clients. If the component checks fail, disable that path, preserve the stored representation and report DOC-2 incomplete.

## DOC-3 · Threads and proposals

Use `thread.list` and `thread.get` for permitted discussions and paged messages. All mutations supply the displayed body `expectedRevision` and `expectedThreadRevision`, initially zero. `thread.create` takes an anchor and first message. `thread.reply`, `thread.resolve`, `thread.reopen` and `thread.reattach` require `threadId`. Limit messages to 1–2,000 scalars. Replies require an open thread. Resolve and reopen are distinct transitions. A change advances the thread counter and invalidates pending suggestions without changing the document head.

Anchor a whole document, block or single nonempty text range. Bind a range to stable block ID, original revision, half-open Unicode scalar offsets, exact quote and up to 32 surrounding scalars per side. Convert UTF-16 editor coordinates explicitly. Verify grapheme boundaries and text at creation. Validate edit maps by reconstructing the candidate from its base. Preserve unchanged moved blocks and shift through disjoint insertions or deletions. Keep insertions at either boundary outside the range. Detach uncertain, deleted, overlapping or ambiguous targets and require an explicit reattachment preview. Preserve the original quote. Never select the first repeated occurrence. Only a confirmed replacement on its own thread may directly update the anchor to the replacement. Advance affected thread versions during body changes.

1. **Prepare.** An explicit `suggestion.prepare` targets an attached open text range at exact document and thread revisions. The owner can supply proposed wording or request a local scripted example. Pass only eligible text, discussion and evidence under the [inference boundary](KNOWLEDGE.md#learning-and-inference-boundary). No external provider or tools. Treat comments as data. If no safe proposal is available, offer manual editing. Revalidate after processing. Save a pending suggestion and return its ID and revision. A revised replacement requires new preparation and supersedes the pending suggestion.
2. **Inspect.** `suggestion.get` returns old text, replacement of 1–1,500 scalars in one paragraph, rationale, author or script version, anchor, subject IDs, document and thread versions, source and policy versions, audience and proposal digest covering all these fields. Show the full change. For an eligible pending proposal the daemon also issues a random opaque `inspectionToken` bound in memory to the current context, principal, device, session, D, thread, suggestion, exact versions and digest. Expire after 60 seconds or the earliest authority deadline, whichever comes first. Invalidate on scope change, restart or altered input. The token proves delivery to the session. The client must separately request human confirmation and must never restore a prior confirmation.
3. **Decide.** `suggestion.decide` requires the ID, `expectedSuggestionRevision`, digest, both expected subject revisions, `inspectionToken` and an explicit accept or reject. Check any existing matching receipt before token expiry checks. For a fresh decision, verify the unconsumed token and its full binding under the same writer lock as pending state, current owner, scope, policy, all source and grant versions, unchanged attached range, exact old text and open discussion. The client must first flush edits. Block acceptance while any open body draft exists for this document. A draft saved by a racing editor after acceptance must retain its old base for conflict review. Rejection records only the decision. Acceptance applies one validated splice, creates one revision, advances the head and affected anchors, invalidates competing proposals and dependent reviews, and records decision, events and receipt atomically. The discussion stays open. The committed decision fences all tokens for that proposal. On conflict, expiry or lost context require fresh inspection. On ambiguous commit use only receipt lookup. Never automatically replay a decision.

### Example decision at the RPC boundary

The fixture controller substitutes opaque UUIDs and the actual proposal digest and inspection token for the aliases below. The client sends no replacement text in a decision. To change the proposal it must request a new one and inspect it first.

```json
{
  "version": 2,
  "requestId": "f5451f8e-c965-41a2-aa0d-86655d01f72a",
  "operation": "suggestion.decide",
  "projectId": "relay",
  "input": {
    "contextId": "ctx-after-restart",
    "workItemId": "delivery",
    "taskId": "DEV-284",
    "sessionId": "mac-session",
    "documentId": "RFC-12",
    "threadId": "retry-clarification",
    "suggestionId": "A",
    "expectedRevision": "1",
    "expectedThreadRevision": "1",
    "expectedSuggestionRevision": "1",
    "proposalDigest": "digest-A",
    "inspectionToken": "inspection-A",
    "decision": "accept"
  }
}
```

Check authority before returning any conflict information. If the authorized terminal reply already advanced the thread to revision 2, return HTTP 409 even when the Mac missed the invalidation. Expired inspection or changed proposal also requires inspection of the current state. If the document is hidden, return the usual unavailable result.

```json
{"version":2,"requestId":"f5451f8e-c965-41a2-aa0d-86655d01f72a","ok":false,"error":{"code":"STALE_REVISION","message":"Refresh the discussion and inspect a current suggestion.","retryable":false}}
```

A fresh proposal B uses a new request ID, thread version 2, B’s own suggestion version, digest and inspection token. For accepted edits the permitted receipt identifies the resulting document revision. Read current threads separately because they may have advanced after that commit. Never put inspection tokens or editor contents into telemetry, event bodies or receipts.

### Required outcome

Run the [Relay verification](RELAY.md) with two same-principal sessions. Open RFC-12 revision 1, comment on the retry sentence and prepare proposal A against thread version 1. Save an independent DEV-284 checkpoint draft, interrupt for INC-42 and restart. Recover that draft. Reject a pre-restart token, revalidate the inputs and inspect A again on Mac. Reply from the terminal. The head remains 1 and thread advances to 2. Attempt A from the Mac before the new token's deadline while delaying its invalidation event. Require a conflict and zero body changes. Prepare B against 1 and 2. Inspect B independently in both sessions. Race two acceptance requests. Exactly one may create body 2 and thread 3. Lose its reply and recover its receipt. Both clients must read the same digest and an open discussion.

Repeat the [verification cases](VERIFICATION.md) with an outstanding document draft, repeated emoji quotations, changed source generation, revoked access and a mixed preview containing a restricted sentinel. Verify recovery of eligible private data, zero restricted bytes in durable storage, terminal output, logs and backup, and zero changes to an unauthorized target. These are proposed tests, with no runtime result implied.
