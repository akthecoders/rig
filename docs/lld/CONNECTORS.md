# From a question to verified evidence

Baseline contract retained in [LLD v1.2](../LOW_LEVEL_DESIGN.md). Covers LAB-1, FIND-1, FIND-2, WHO-1, REVIEW-1 and OPS-1. Keep [the existing fixture adapter](../../src/evidence.ts) behind the same daemon broker as future MCP and direct adapters. The broker receives a verified caller, project, purpose and destination from the [session and grant checks](SYNC.md). The transport translates an approved operation. It cannot add access.

## Catalog records and calls

Scope local records to the profile and project. Shared records require `(org_id,project_id)` on every key and relationship. A service uses one stable source ID across transports only after review of its origin, upstream tenant, environment and data semantics. Store the following in the relevant local or shared database only where persistence is permitted. Otherwise retain the permitted subset in transient memory.

| Record and scoped key | Fields and invariants |
| --- | --- |
| `source_binding(binding_id,revision)` | source_id, environment, approved origin ID, transport, connection profile, adapter version, account ID, status, expiry. Local credential references stay in the device store. No raw commands or passwords. One active revision per binding. |
| `catalog_entry(binding_id,generation,native_kind,native_id)` | descriptor digest, schema digest, normalized label and purpose, protocol, upstream revision, observed_at, valid_until. Scope each generation to its authorized account, purpose, visibility and policy version. Index by source and kind. |
| `mapping(binding_id,binding_revision,capability_id,mapping_version)` | Reference the scoped source binding and revision. Store contract version, native ID, schema digest, canonical argument and result schemas, unit conversion, effect class, deadline, reviewer and state. Changing semantics creates a new mapping version. |
| `device_grant(grant_id,grant_revision)` | Reference the entire scoped mapping key. Store principal, exact target, optional checkout generation, purpose, destination, state, expiry and optional revoked_at. Unique active revision per grant. Index on active scope. Device consent can only narrow server authority. |
| `catalog_run(discovery_id)` | bound account and version tuple, generation, requested kinds, progress, started_at, deadline, outcome. Raw cursors and protected descriptors stay transient. |

Local operations take `contextId` and project ID per [client contract](CLIENTS.md). The project administrator controls published mappings. The engineer controls additional device consent.

- `source.preview` receives an explicitly selected local configuration or managed catalog reference. Return sanitized candidates, provenance, warnings and a short-lived selection handle bound to the inspected content. Never execute a discovered command. The preview handle expires in 60 seconds or immediately on any change of source or context. `source.bind` confirms the handle, expected revision and exact origin. Restrict the lab to installed bundled stdio programs and registered per-run loopback listeners. A changed origin, executable, publisher or account invalidates confirmation.
- `source.grant` and `source.revoke` take `grantId` and `expectedRevision` (initially `"0"`). The exact mapping and data destination must be visible at confirmation. Lock the current head, compare revision and atomically retire it, append the next revision and fence prior operations. Return `grantId` and `grantRevision`. Evict affected views before acknowledging. Revocation is terminal for this ID. Rebinding or renewed consent requires a new grant.
- `catalog.discover` takes binding IDs and kinds and returns discoveryId. `catalog.status` returns authorized progress, generation, complete flag, failure categories and a page of eligible descriptors. The same active request joins existing work. `catalog.cancel` detaches that observer. Stop unneeded upstream work when its last observer leaves.
- `evidence.read` takes a versioned capability, reviewed mapping, typed target and arguments. A project grant does not authorize arbitrary URLs, tool names or parameters. Return one normalized observation or a typed failure. Derive the account from the approved binding. Resolve source aliases internally.
- `investigation.start` takes taskId, question, asOf and approved purpose. Return investigationId immediately. `investigation.get` returns progress, evidence groups, unresolved subquestions, conclusion and cursor. `investigation.cancel` invalidates pending responses and prevents subsequent reads. A read plan has a maximum of 12 source calls including retries, four concurrent calls, two per source, 2 MiB aggregate normalized data and 20 seconds wall time. Stop at the first exhausted bound and identify gaps.

### Budgets and delivery

The [RPC limits](CLIENTS.md#wire-contract) include envelopes. An ordinary read has one five-second deadline from receipt through access checks, attempts, decoding, final authorization and delivery. Limit a normalized observation to 256 KiB. Stop streaming on overflow, return `RESULT_TOO_LARGE` and never treat a truncated value as evidence. Page aggregate results below 1 MiB per response, including metadata. A smaller bridge or upstream limit wins. Incomplete pages cannot establish coverage.

Use discovery or investigation handles for long work. Keep handles in memory bound to context, caller, device, project, purpose, destination, authorization versions and the exact grants used. Expire at the earliest grant expiry, scope change, cancellation, restart or 60 seconds after completion. Return only an opaque handle at start. Each status or get request has its own five-second deadline. Require a fresh request after completion and revalidate evidence and permissions before returning each page with [protected view metadata](CLIENTS.md#live-views-and-privacy). Withhold expired results even on a previously valid cursor. Purge protected buffers on loss of authority. Cancellation detaches the observer and fences its response even if an upstream call continues.

## Discovery and selection

```mermaid
sequenceDiagram
  participant D as Daemon
  participant G as Access and grants
  participant C as Catalog
  participant A as Approved adapter
  D->>G: Check caller, origin, destination and purpose
  G-->>D: Bound access versions or deny
  D->>A: Discover declared kinds, follow bounded pages
  A-->>C: Stage a candidate generation
  C->>G: Recheck account, versions and access
  alt All pages and schemas valid
    C->>C: Activate this generation and diff mappings
  else Gap, expiry, denial or drift
    C->>C: Mark incomplete or withdraw affected entries
  end
  D->>C: Rank eligible capabilities for each subquestion
  D->>G: Recheck mapping and exact request
  D->>A: Perform permitted read
  A-->>D: Typed value, source revision and coverage
  D->>G: Check before use, storage and disclosure
```

| Transition | Required behavior |
| --- | --- |
| configured → confirmed → discovering | Require explicit binding and current local or managed access. Use the [approved protocol behavior](../INTEGRATIONS.md#mcp-compatibility) for modern discovery or a separately configured legacy handshake. Direct services implement the same describe, list and read operations. No protocol downgrade on denial. |
| discovering → complete | Follow opaque cursors including an empty string. Reject loops. Cap at 20 pages per kind, 1,000 descriptors per binding, 256 KiB per page and 30 seconds per scan. An absent final cursor and consistent snapshot or revalidation are required for complete coverage. |
| discovering → partial or failed | Preserve only permitted observations. No new mapping is enabled, no unseen entry is assumed deleted and no absence claim is made. A stale entry needs live revalidation before it can be used. |
| complete → stale | Invalidate changed schemas, affected mappings, examples, dependent answers and grants. Refresh on change notification, missed event, reconnect or expiry. Default ceiling five minutes for public catalog metadata, shortened by source policy. [Protected display limits](SYNC.md) always take priority. |
| any → revoked | Purge affected entries and derivatives, cancel reads and invalidate paged handles. Reject late completions even if schema and result bytes are identical. Rebinding creates a new revision. |

Normalize MCP tools, resources, templates, prompts and advertised skill extensions independently. Keep the originating schema and source capability type. A tool's descriptive hint cannot prove that it is read-only. Acquire feature-specific approval before using advertised extensions. A direct API operation and an MCP call can share one mapping family if effects, units, error treatment and evidence identity match. Never make a duplicate call just to increase confidence.

Filter before ranking. Exclude hidden, stale, incompatible, unreviewed or out-of-budget mappings. For each required capability sort by exact target and revision fit, authoritative source, least disclosed data, verified applicability, reliability, latency and finally stable ID. Count only independently verified, distinct cases in reliability. Unknown reliability is neutral. Require user selection on ambiguous service or environment. An optional model may propose synonyms or eligible IDs. The broker recomputes the final eligible set. No feedback can elevate an ineligible operation.

## Wire example and evidence semantics

The fictional North directory has resolved a visible person to a confirmed forge account. The following examples use short fixture aliases. The broker verifies the person reference and pins the six grant and mapping fields below before constructing this internal read. Keep the authorization stamp in the broker. Pass only approved native parameters upstream. A returned value cannot supply or replace the stamp.

```json
{"contractVersion":1,"grantId":"device-review","grantRevision":"2","bindingId":"forge-direct","bindingRevision":"4","capabilityId":"reviews.requested","mappingVersion":"3","sourceId":"forge","projectId":"checkout","target":{"accountId":"g-7"},"arguments":{"state":"open"},"asOf":"2026-12-01T10:00:00.000Z"}
```

```json
{"evidenceVersion":1,"sourceId":"forge","projectId":"checkout","kind":"review","objectId":"PR-71","sourceRevision":"snapshot-12","observedAt":"2026-12-01T10:00:00.000Z","complete":true,"coverage":{"requestedFrom":"g-7","state":"open"},"value":{"reviewedRevision":"rev-B","requiredChecks":["unit","integration"]}}
```

A binding supplies the tenant, environment and source revision semantics. Match the reply to the broker's original request. Recheck all six fields against the active grant, mapping and binding, plus current server grant and caller authority, before commit and each delivery. Two accounts at binding revision `"4"` cannot substitute for each other. In this synthetic read the service supplies a snapshot validator distinct from the code revision. If completeness or an immutable version cannot be established, mark the corresponding coverage unknown. Never invent a revision from the client's clock.

| Capability group | Required joins and stopping rule |
| --- | --- |
| Directory, tracker and review | Join by verified source account and assignment. Resolve a typed email or username only within the visible directory. Preserve author, reviewer, assignee, on-call responder and automation as distinct relationships. |
| Source and CI | Bind PR base and head to immutable repository IDs. Compare required suites against complete results for that head, environment and attempt. With a partial list return unverified. A prior green build cannot satisfy an absent suite. |
| Reuse and impact | Join contract and callers by reviewed service identity, method, path, applicable version and effective time. Compare integer byte limits. Require evidence for every cited caller and mark missing coverage. |
| Release and incident | Link exact build artifact to deployment and rollback before the requested instant. Select matching service, environment, metric, units, percentile and equal windows. A flag, customer exposure and causal explanation require separate evidence. |

Default source read deadline four seconds within the enclosing budget. Permit one retry of a proven idempotent read on transient transport failure only if time remains. Honor rate limits. Never try a different account to evade a denial. Reject malformed, oversized or duplicate replies, redirects, unrecognized schemas, partial tool errors and unsupported units. Return `ACCESS_DENIED`, `ACCESS_UNKNOWN`, `SCHEMA_CHANGED`, `RATE_LIMITED`, `SOURCE_TIMEOUT` or `PARTIAL_RESULT` as applicable, without upstream payloads. No negative answer from an incomplete set.

## External read-only bridge

Disabled by default. Bind a registered client instance, exact project, approved operation, exportable fields, destination and expiry. Expose only `rig.resume.get`, `rig.knowledge.search` and `rig.capabilities.list` through the same broker. Hard cap 25 results, 64 KiB response, five seconds. Suppress online-only content, credentials, paths, drafts and raw model turns. Reject arbitrary proxying and client-supplied identity. Invalidate pending reads on disconnect or revocation. Record a permitted export reference without the payload. Copies already given to another client cannot be recalled. [Verification](VERIFICATION.md) covers both [fictional datasets](../FIXTURES.md).
