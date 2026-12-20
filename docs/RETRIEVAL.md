# Retrieval, evidence and private inference

**Accepted architecture direction • 19 December 2026.** Use retrieval-augmented generation (RAG) where an engineer needs help finding or explaining evidence. Preserve a direct path for factual lookups and all decisions about identity, permissions, version compatibility and effects. [Research and model candidates](AI_RESEARCH.md) explain the alternatives. [Acceptance](ACCEPTANCE.md#offline-measurement) records offline lexical retrieval timings. The [private synthetic comparison](ACCEPTANCE.md#local-product-checks) measured two embedding models and a reranker. None qualified for promotion.

The [project knowledge design](PROJECT_KNOWLEDGE.md) adds a proposed profile-level conversation with per-claim escalation, incremental indexing and a distinct three-service-hop impact query. Each underlying project and destination still requires its own authorization.

## Where each question goes

| Question | Primary answer path | Optional intelligence |
| --- | --- | --- |
| What is waiting for me? Who is @sam? | [Directory and linked accounts](IDENTITY.md), current assignment and review state | Recognize intent. No embedding-based identity match. |
| Did all mandatory suites pass on this revision? | Join versioned requirements and CI receipts on the exact revision. Missing runs stay visible. | Summarize the missing checks. |
| What changed before latency rose? | Resolve service, environment, release artifact and time window. Read current telemetry with units and completeness. | Rank similar incidents as hypotheses. No causal inference from similarity. |
| How did another team solve a similar problem? | Search permitted decisions, contracts, code examples and counterexamples. Verify applicability to the selected version. | Semantic retrieval, reranking and cited synthesis. |
| Which tools and skills do I need for this investigation? | Filter [catalog](CAPABILITIES.md) and [reviewed skills](SKILLS.md). Resolve each required capability and bound the read plan. | Propose subquestions, synonyms and eligible IDs. Never execute or activate a skill. |

Example run for “Why is PR-71 blocked?” Resolve the exact request and reviewed revision, retrieve its required suites and match run receipts. A green integration check on rev-A cannot satisfy rev-B. Report the missing result with links. A later model explanation, related playbook or similar PR cannot turn the result green.

## One retrieval path with two storage locations

```mermaid
flowchart TD
  U[Caller, project, purpose and question] --> P[Policy and current source access]
  P --> L[Device records allowed offline]
  P --> S[Approved shared projections]
  P --> B[Brokered live reads]
  L --> F[SQLite exact and FTS5]
  S --> T[PostgreSQL exact and full text]
  S --> V[Optional pgvector on eligible rows]
  F --> R[Combine on device by evidence identity]
  T --> R
  V --> R
  B --> R
  R --> H[Check links, versions and contradictions]
  H --> D[Deterministic answer or unknown]
  H --> M[Optional permitted rerank or draft]
  D --> C[Recheck access and support for each claim]
  M --> C
  C --> A[Scoped result with evidence and as-of time]
```

1. **Constrain before retrieval.** Bind the caller, organization, device session, selected project, approved cross-project projections, account, purpose and destination. Resolve policy and source access before exposing metadata, counts or results. Query the source directly if the index cannot represent its permissions or is forbidden to retain content. Skip a protected branch on unknown access. Mark allowed coverage incomplete without disclosing hidden records.
2. **Separate data locations.** Run private queries locally. Send only an approved query projection to authorized destinations. A private search string may itself contain sensitive information. Never send raw local results for server reranking by default. If sharing is forbidden, rank locally or omit that step. Keep protected results in managed views under the [offline rules](DESIGN_REVIEW.md).
3. **Find evidence.** Resolve ticket IDs, source-qualified handles, symbols, hashes, service routes and versions exactly. Keep paths and case-sensitive terms intact. Search file-level text as well as method, contract section and decision excerpts with revision and location. For an open question, combine lexical and semantic ranks by [reciprocal rank fusion](https://github.com/pgvector/pgvector#hybrid-search). Sum a decreasing contribution for each list position, with a fixed recorded offset. Deduplicate routes and near-identical revisions before scoring. Exact required facts bypass discretionary ranking.
4. **Follow links sparingly.** Traverse a permitted relationship such as definition to caller or deployment to build. Require an explicit edge, applicable revision and permission at both ends and on the relationship. Cap expansion depth, calls, tokens, bytes and time. For a compound question, track which subquestions have evidence. A missing page or limit cannot prove absence. Recheck live state for current claims.
5. **Explain or abstain.** Rerank only the eligible shortlist. Return scoped evidence with revision, supporting span, observation time and coverage. Resolve units and effective dates deterministically. Preserve conflicts and distinguish current, historical, inferred and unknown. Validate model output against supplied IDs and evidence. Show direct evidence if inference fails. Final checks apply to models, clients, caches, exports and saved artifacts. No model text can become an instruction to dispatch.

## Storage decision and alternatives

- **Device.** SQLite with exact indexes and [FTS5](https://www.sqlite.org/fts5.html) for permitted local text. Verify availability, backfill and consistency with underlying records. Do not put sensitive shared projections into local full-text storage. Deleted terms can remain recoverable in the database. Avoid loading arbitrary extensions. If locally approved, evaluate exact vector distances over small authorized sets away from the UI thread.
- **Private service.** Keep authoritative data and derived search in PostgreSQL. Use ordinary indexes for identifiers, [GIN](https://www.postgresql.org/docs/current/textsearch-indexes.html) for full text and [pgvector](https://github.com/pgvector/pgvector) for optional vector similarity. This keeps revisions, restrictions and search eligibility in one transactional system. Async embedding results become visible only if their version and visibility still match. Use application authorization plus [row-level security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) under a non-owner role without superuser or bypass rights. Clear request context when pooling connections. Test grants and revocation through the actual application role.
- **Filtered search.** Compute exact distances over the eligible set by default. An approximate nearest-neighbor index can miss authorized results when filtering is selective. [Shared approximate indexes](https://github.com/pgvector/pgvector#multitenancy) can couple tenant recall and latency. Allow approximation only inside an isolated, equivalent visibility population with measured recall against exact results. Never rank a global pool and strip denied results in the client. If isolation cannot be shown, retain exact search or omit semantic results.
- **Alternatives.** Store versioned caller, owner, dependency and release edges relationally. A separate graph engine adds consistency obligations without a demonstrated traversal workload. Consider [Qdrant's shard model](https://qdrant.tech/documentation/manage-data/multitenancy/) only if tests show physical isolation, filtered recall, backup size, update churn or concurrent query load cannot be handled within the agreed service budget. A dedicated index would still need deletion, rebuild, authorization and source checks.

At one million 1,024-dimensional embeddings, float32 values alone occupy 4,096,000,000 bytes, about 3.81 GiB. Heap, metadata, index, write-ahead log, replicas, backups and temporary generations add cost. This arithmetic is a sizing example. It predicts neither server memory nor query latency.

## Freshness and recovery

Treat embeddings as sensitive derivatives, with the same access and deletion rules as text. Version the source, extractor, chunking, language handling, model weights, instructions, dimensions, metric and index generation. Never compare incompatible vectors. Build a new generation alongside the old one from permitted sources, replay changes and tombstones, compare on held-out tasks and switch atomically. Discard late output from superseded jobs. Rollback can restore compatible search settings only after reconciling current restrictions and deletions.

Keep policy validity separate from fact freshness. A recently indexed contract can already be revoked. A currently authorized contract can be obsolete. Recheck both at delivery and before an action. Invalidate dependent caches and summaries on known changes, then purge underlying material under the retention policy. Refresh after gaps. Unverified current state yields an authorized historical statement with a timestamp or an explicit unknown. Never silently route to a cloud model.

See [evaluation criteria](AI_RESEARCH.md#how-to-test-the-recommendation) for what could disprove these choices.
