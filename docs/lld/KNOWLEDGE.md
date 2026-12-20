# Evidence, retrieval and assisted work

Baseline contract retained in [LLD v1.2](../LOW_LEVEL_DESIGN.md). Covers KNOW-1, SEARCH-1, LEARN-1, SDK-1 and MODEL-1. Preserve [the evidence rules](../KNOWLEDGE.md) and [retrieval decision](../RETRIEVAL.md). This design must support operation with all models disabled.

## Record ownership

Use the [local store](WORKSPACE.md) for offline-safe material and the [private service](SYNC.md) for approved shared projections. Keep restricted online-only results transient on the device. If a source prohibits indexing, broker a live read. Apply the same checks to derived links, snippets, counts, scores, query logs and embeddings. Raw private notes, transcripts, file paths, queries containing contact details and credentials stay outside shared processing by default.

Prefix keys and foreign keys by local project within its profile, or by organization and project on the server. Cross-project dependencies reference an explicitly released projection with a separately checked audience. No implicit access to the other project. All versions are immutable except lifecycle state, activity counters and timestamps. Store the schema version of every typed payload.

| Record and scoped key | Fields, indexes and rules |
| --- | --- |
| `knowledge_namespace` (one row per scope) | Created atomically with each project. Holds current projection generation and source invalidation counter. Never recreate a withdrawn project during extraction. |
| `observation(evidence_id)` | source_id, environment, resource_type, object_id, source_revision, source_time if known, first_seen, last_checked, permitted_value, value_digest, completeness, coverage, scope_ref, mapping_version, state. Unique on canonical source object, revision, coverage, projection scope and digest. Track transport provenance separately. |
| `observation_route(evidence_id,route_id)` | Scoped provenance for each admitted read. Record binding_id, binding_revision, capability_id, mapping_version, grant_id, grant_revision and checked_at on the device where permitted. Index by grant and binding for invalidation. Never upload device credentials or local grant records. A shared projection records its independently checked release and server authority. |
| `object_head(source_id,environment,resource_type,object_id,scope_ref)` | Active revision, head_generation and source order validator. Update on an authoritative newer reading. Opaque revisions cannot be ordered lexically. Use explicit predecessor or live reread. |
| `claim_revision(claim_id,version)` | Subject and field, typed value, supporting evidence IDs, extractor version, validity interval, confidence class, head_generation, state and created_at. Index subject, field and active state. Never collapse two services because values match. |
| `derivation(parent_type,parent_id,parent_version,child_type,child_id,child_version)` | Evidence, claim, artifact, skill and index dependencies. Require existing typed endpoints in the same scope. Index reverse direction. Reject cycles. |
| `fact_decision(decision_id)` | claim_id, version, basis_digest, expected_decision_revision, actor, decision, permitted note, policy_version, decided_at. Unique per claim version and prior decision revision. No execution authority. |
| `artifact(artifact_id,version)` | kind, owner, digest, permitted body reference, audience, applicable revisions, reviewer, approval expiry, state. Skills additionally record compatible capability versions, exceptions, evaluation and rollback version. |
| `extraction_job(job_id)` | source event, generation, extractor version, attempt, deadline and state. Unique source event and extractor version per generation. Index queued work by project and creation time. |
| `search_entry(index_generation,entry_id)` | kind, object ID and version, span, allowed scope, content digest, lexical fields and optional embedding reference. Unique object version and span per generation. |
| `feedback(case_id,subject_version,actor_id)` | Outcome, correction category, verification reference, evaluation purpose and time. Deduplicate repeated routes and repeated runs of one underlying case. Restrict readers to the original audience. |

## From an observation to a claim

1. The [connector](CONNECTORS.md) validates a completed result, resource identity, coverage and account. Compare `grantId, grantRevision, bindingId, bindingRevision, capabilityId, mappingVersion` and checkout identity at commit. Persist permitted observation, route, head transition, invalidation event and extraction job together. Equivalent MCP and direct reads can share one fact only when source, version, semantics, coverage, scope and digest agree. Preserve each route separately. An identical replay refreshes only the last checked time and route metadata. If a source supplies differing bytes for the same revision and projection, preserve the conflict and suppress the current answer until independently resolved.
2. Parse structured facts first. Jobs have a 10-second budget, two concurrent per device and at most two retries of idempotent local work. Pin the extractor, input set and head generation. Superseded jobs cannot publish. Live-only extraction runs in memory and dies with the grant or session. Unknown evidence remains unknown.
3. A claim ID identifies one scoped subject, field, applicability and source identity. The version digest covers schema, subject, typed value, sorted evidence IDs with their revisions, extractor, generation and constraints. Reverting a field from A to B to A requires a new version. Unlike the pending pilot's value-based key, approval never carries across a changed basis. A Git HEAD and a service contract both having a `revision` field cannot supersede each other.
4. `knowledge.decide` takes claimId, exact version, basisDigest, expectedRevision of the decision stream, approve or reject and an optional private note up to 200 characters. Under lock revalidate subject head, basis, permissions, policy and expected revision. Reject a stale decision with `STALE_EVIDENCE`. Append the decision and invalidate dependent projections in the same commit. Return the new decision revision and state. Keep the note local unless expressly released.
5. `artifact.preview` and `artifact.review` bind the exact artifact and dependency digest to its audience. Handover previews intersect sender, recipient and destination permissions. A preview with revoked access or changed inputs is stale. Nothing in this contract sends a message. A sanitized publication additionally requires release rights and independent review. Keep privileged provenance behind its own access check.

| State | Entry and permitted exit |
| --- | --- |
| provisional | Newly extracted claim or draft. Only an approved deterministic rule or authorized reviewer can verify it. No trusted default use. |
| verified | Current evidence supports the exact proposition. Recheck at use. A review does not make unsupported facts true. |
| conflicted, rejected or unbacked | Exclude from trusted results. Surface the reason only to authorized viewers. Correction requires a newly checked basis or review. |
| superseded or withdrawn | Historical access only where allowed. Withdrawn protected content is withheld. A later correction creates a new revision. |

## Query plan

Local `knowledge.search` takes question, taskId if applicable, optional asOf, kinds, limit and cursor. Resolve IDs and exact facts before optional search. For shared lookup pass only approved structured filters or query projections to `POST /v2/knowledge/search` with the current [version tuple](SYNC.md). Return scoped record IDs, revision, spans, verification, coverage, observedAt, asOf, conflicts, limitations, and nextCursor when applicable. Keep uncontrolled prose out of action parameters.

Use `knowledge.search` for a five-second bounded lookup. For multi-source work or extended inference use [investigation handles](CONNECTORS.md#budgets-and-delivery) from the outset. No model retry or lookup can reset the enclosing deadline. Fetch completed results with a fresh `investigation.get`. Recheck current source heads, each contributing grant and its binding before every delivery. Apply the [managed view contract](CLIENTS.md#live-views-and-privacy) to protected pages, counts and summaries. Never extend a display lifetime by paging an old response.

```json
{"version":2,"requestId":"45209302-a6bf-4f82-8cd9-53649f39f699","operation":"knowledge.search","projectId":"checkout","input":{"contextId":"ctx-demo","question":"Which checks are missing on PR-71?","asOf":"2026-12-01T10:00:00.000Z","limit":3}}
```

For the [work fixture](../examples/work-scenario.json), the permitted evidence set is PR-71, ci-snapshot and ci-1. The deterministic result is `missing_integration_on_rev-B`. If the list is incomplete, return `insufficient_evidence`. Do not use ci-2 from the older revision. An available authoritative answer survives an inference outage.

For a longer investigation into the same question, this fresh lookup retrieves progress or one bounded result page.

```json
{"version":2,"requestId":"e299d657-c6d1-4279-b07f-339f5778792d","operation":"investigation.get","projectId":"checkout","input":{"contextId":"ctx-demo","investigationId":"review-demo"}}
```

- Apply source authorization, destination, scope, effective time, compatible versions and active state to every branch **before** ranking or limiting. Use exact IDs and file-level lexical search, then passages grouped by function, contract section or decision. Preserve source offsets as half-open UTF-8 byte spans on the exact revision. An optional one-hop expansion requires approved links at both ends. Cap at 20 linked objects and show incomplete coverage.
- SQLite uses exact indexes and FTS5 maintained transactionally. PostgreSQL uses exact indexes, GIN and optional exact pgvector distances over eligible rows only. Pin the embedding model and dimension per generation. No approximate index in the proposed build. No global search followed by permission filtering. Keep corpus statistics scoped to equivalent visibility where they may reveal restricted material.
- For exploratory search take up to 50 eligible results per branch, deduplicate evidence before ranking and use a reciprocal rank sum with offset 60 and one-based ranks. Break ties by evidence ID. Evaluate optional reranking of ten candidates. Never displace a required authoritative fact. A shortlist without support yields abstention. The constants are experiment defaults.
- Keep generation manifests with model revision, instructions, tokenizer, chunker, dimensions, metric, scope and watermark. Build side by side. Replay changes and deletions, verify coverage and switch the active generation atomically. Never compare incompatible vectors. If a rebuild fails use current eligible lexical records. Rolling back an index cannot undo withdrawals or tombstones.

## Learning and inference boundary

Record the version chosen and whether a verified downstream outcome supported it. User feedback can propose a mapping or focused skill revision. Compare the candidate with plain search and the current version, including [the inherited read-only preference](../SKILLS.md) and an incompatible example. Require an owner-reviewed evidence set, independent task check and rollback reference before suggesting it. No automatic publication, prompt rewriting, policy changes, training or score-based grant expansion.

Use separate bounded interfaces for embed, rerank, extract and generate. Each accepts a purpose, model and artifact version, approved destination, current authorization stamp, evidence IDs and minimized inputs. The process has no tools, checkout, host credentials, persistent chat history, external fallback or payload logging. Use one explicit provider instance with SDK retries and hosted tool execution disabled. A proposed generation budget is one request per preparation, at most 4,096 input and 512 output tokens, 10 seconds, no more than two concurrent requests per deployment in the lab. Use an asynchronous handle for long work. Cancellation fences late output.

Validate vector length and finite values, scores against supplied IDs, extracted claims against exact spans, and proposed calls against reviewed capabilities. A schema match cannot establish truth. Suppress unsupported output. Return deterministic results on invalid output, timeout or unavailable service. Pin the evaluation, model, schema and prompt versions for [comparisons](../AI_RESEARCH.md#how-to-test-the-recommendation). Initial testing uses local scripted doubles only.

## Invalidation and purge

```mermaid
sequenceDiagram
  participant S as Source or policy
  participant B as Broker
  participant K as Store
  participant V as Active views
  S->>B: Correction, revocation or withdrawal
  B->>K: Fence old version and record invalidation
  K->>K: Commit invalid head and purge work
  K-->>V: Clear overlays and dependent answers
  B->>B: Reject late reads and model outputs
  K->>K: Traverse dependencies, purge and verify
```

Synchronous denial checks current grants and head versions even when background cleanup is incomplete. On personal revocation invalidate the affected reader's sessions and caches. On source withdrawal remove the dependency from every eligible projection, quarantine downstream artifacts and prohibit restoration until current withdrawal records have been applied. If traversal fails quarantine the affected namespace. Record purge status by opaque subject ID and generation. Keep historical data only where retention and current access permit.

On route revocation fence every in-flight result and derivative using it. A duplicate observation through another account cannot restore the old view. Require an independently authorized route and regenerate any eligible answer from that route under the current scope. Count the underlying observation once.
