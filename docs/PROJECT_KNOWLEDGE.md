# Project context, impact and conversational search

**Design approved by the owner · 20 December 2026.** The [installed project map](ENGINEERING_LOOP.md#map-project-sources-and-search) adds independent source bindings to the [project registry](../src/registry.ts). Explicit refresh captures selected files, reuses static facts and rebuilds the bounded graph. The daemon can search eligible private projects and fetch details on demand. [Verification](ACCEPTANCE.md#adaptive-build-verification) covers local HEAD and controlled sources. Remote tracking, trusted live deployment observations and automatic cross-audience search remain design goals. [Try the offline study](previews/knowledge-map.html) to explore that broader behavior.

In the study, open **Project context → Advance checkout branch**. A single source map changes. Two downstream assessments need rechecking. The older EU deployment still blocks rollout. This illustrates why a branch check and a deployment check have different lifetimes.

## A project can have many sources

**Project → Context → Add source** accepts a repository, folder, approved link or connected service. Let an engineer begin with an empty project, choose several sources at setup or add them later. For each source show identity, branch or version, services, allowed use, indexing mode, last successful check, last change, gaps and remove or refresh controls. A task can narrow the eligible set. Expanding it requires the same review as adding a source.

| Source | Bind and inspect | Freshness signal |
| --- | --- | --- |
| Git repository | Verified provider and repository ID, selected remote branch, tag or pinned commit, optional subpath, checkout identity and private overlay choice. A monorepo may contain several services. | Authoritative ref to immutable commit and tree. Keep local HEAD and remote ref distinct. Never assume `master`, `main` or the current directory. |
| Folder | Identity-pinned authorized root, permitted file types, explicit exclusions, sensitivity and byte limits. | File manifest and content digests. Watcher events are hints. Rescan after missed events or uncertain identity. |
| Link or document | Approved origin, account, canonical resource ID, allowed projection, version, audience and retention. Accept a reference-only bookmark when reading is unavailable. | Native revision or validated response and freshness policy. Check redirects independently. No automatic crawling, hidden authentication or arbitrary fetching. |
| Service or connector | Verified service ID, environment, contracts, deployments, accessible catalog and evidence bindings. | Version, source watermark, observation window and coverage. A deployment may change while Git stays still. |

Attach to the project for ongoing context or a single task for temporary use. An approved model may prepare a source-selection preview from configured IDs. Only a person can grant access. Discover related repositories, schemas or owners through authorized catalogs, manifests and permitted references. Show candidates separately. Discovery never clones, opens, indexes or adds a source automatically.

**One work item, several targets.** Follow the [workspace contract](lld/WORKSPACE.md#storage-contract). Context is readable evidence. A task still has one immutable checkout or service target. A multi-repository change creates linked child tasks under the same work item, each with its own base, diff, checks, approval and receipt. Track rollout order, backward compatibility, rollback and partial completion across tasks. Revalidate every base before dispatch. No cross-repository atomicity assumption. Preserve the original binding and project IDs when migrating the single-root registry. Existing grants do not widen.

## Map once and refresh selectively

Treat every derived object as a versioned result with dependencies. The freshness rule also covers retained decisions, documents, incident analyses, service maps, search snippets and answer summaries. Never infer current access from a cache hit.

```text
Scoped source + immutable content + extraction recipe
              ↓
     File facts and source spans
              ↓
  Resolved symbols, contracts, packages
              ↓
      Service edges and evidence
              ↓
    Impact results and supported claims
```

1. **Pin a snapshot.** Resolve the requested source under the active grant. Record repository identity, ref, commit, tree, selected roots, inclusion rules, permission generation and checked time. For a remote branch consult its approved [ref service](https://git-scm.com/docs/git-ls-remote). A local checkout alone provides local evidence. An offline answer names its last verified revision and time.
2. **Reuse in layers.** Scope cache keys by tenant, project, authorized source projection and retention policy. Cache syntax by content ID, language, parser and grammar version. Cache semantic resolution by paths, package graph, dependency locks, build configuration, compiler or index version and referenced interfaces. Cache service edges by both endpoint identities, environment, contracts and supporting observations. Keep an immutable generation manifest for each consistent set. Team reuse requires independently authorized shared inputs.
3. **Unchanged branch.** With the same tree and analysis inputs, refresh the checked time. Parse zero files and make zero mapping model calls. A new commit with the same tree can reuse structural facts while recording new provenance. Refresh changed external dependencies, policy and live data independently. Coalesce concurrent builds of the same eligible snapshot.
4. **Moved branch.** Compare complete [Git trees](https://git-scm.com/docs/git-diff-tree) at pinned revisions. Reuse unchanged blobs. Apply additions, removals, moves and mode changes. Treat uncertain renames as delete plus add. Re-resolve path-dependent imports even for identical bytes. Walk reverse references until affected interfaces and resolutions stabilize. Changes to build flags, generated schemas, dependency locks, submodule pins, compilers or extraction rules can invalidate entire packages. Represent inaccessible submodules and missing generated code as gaps.
5. **Rewritten or uncertain history.** Check [ancestry](https://git-scm.com/docs/git-merge-base). After a force push or rebase, compare complete old and new manifests if available. Drop orphaned facts from current results. If an old tree is unavailable, history is shallow, the source moved during indexing or an incremental dependency cannot be proved, rebuild the uncertain portion from an authorized snapshot. Preserve the previous generation as historical while permitted. Never mark a failed refresh current.
6. **Publish atomically.** Build off the active generation. Compare source heads, grants, inputs and expected generation at commit. Advance the visible generation and invalidate derived claims together. A newer ref queues a subsequent refresh. Never mix half-built generations. Deletion and permission loss fence access immediately, including prior snippets and cached results. Purge dependent material under [the knowledge rules](lld/KNOWLEDGE.md#invalidation-and-purge).
7. **Keep edits separate.** Represent uncommitted changes and proposed patches as a private overlay on a named base. Recompute affected facts for a before/after comparison. Never promote a dirty tree to shared evidence or overwrite a draft on refresh. If the base moves, preserve the draft, show divergence and require explicit rebasing or revalidation.

A source can be reference-only, snapshot-only, maintained locally, maintained by an authorized shared indexer, or live-read only. Refresh on explicit request, approved event or expiry under an active policy. Capability changes invalidate old mappings. Never run repository scripts, generated code, project plugins, hooks, dependency installers or arbitrary Git commands during discovery. Use bounded data readers and prebuilt, verified indexes. A separate execution decision is required for any build-dependent analysis.

## What the graph knows

Keep three relationships distinct. The **service and knowledge graph** may have cycles. The **evidence derivation graph** explains how each statement was supported and must remain acyclic. The **current plan** orders independent actions. Displaying a dependency never creates a step or grants access.

| Proposed scoped record | Required fields and behavior |
| --- | --- |
| `context_source.v1` | Stable source ID, type, owner, selected scope, binding version, projected audience, retention mode, freshness policy, current generation. Root paths and credential handles stay private. |
| `map_generation.v1` | Source head, recipe and configuration versions, dependency manifest, covered and skipped ranges, status, build and validation times. Immutable after publication. |
| `entity.v1` | Stable identity and revision for a service, package, symbol, schema, endpoint, topic, deployment, repository, decision, incident or test. Keep aliases separate. Resolve ambiguous names explicitly. |
| `relation.v1` | Typed directed edge, endpoints, environment, applicable version range, evidence IDs and spans, effective interval, certainty and coverage. Index both directions. Scope access to the edge and both endpoints. |
| `basis.v1` | Reverse dependencies from a fact to its supporting artifacts, release policy, routes and revisions. Changes invalidate downstream claims and pending approvals. |

Use [SCIP and syntax adapters](AGENT_TECHNOLOGY.md#code-and-graph-technologies) for code, then reconcile imports, package versions, API definitions and callers, event producers and consumers, service configuration, deployment manifests, ownership and traces. A service may span repositories. A repository may span services. Candidate entity matches need stable identity, compatible versions, environment and evidence on both sides. A common filename or similar symbol cannot establish identity.

Label an edge **declared**, **observed**, **inferred** or **conflicting**. Show the cited source, interval, known gaps and verification state. [OpenTelemetry service graphs](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/connector/servicegraphconnector/README.md) rely on correlating spans. Sampled or incomplete traces cannot disprove a dependency. A trace proves a particular interaction occurred, without proving every deployment or future caller is affected.

## Impact within three service hops

Start with a proposed change, selected symbol, contract, schema or diff. Compare base and candidate interfaces. Trace changed inputs, outputs, exceptions and compatibility requirements through permitted references. An inferred relationship can prompt investigation. Only verified evidence supports an asserted dependency. Distinguish **confirmed incompatibility**, **potential impact**, **compatible under checked conditions** and **unknown**.

- **Direction.** Store a synchronous edge as caller → provider. Traverse incoming edges for callers and outgoing edges for dependencies. Store an event edge as producer → consumer. Explain data flow explicitly. For a changed event payload, follow consumers. Offer both directions with meaningful labels, avoiding ambiguous “upstream” alone.
- **Distance.** The changed service is hop zero. One transition between services costs one hop. Symbols, files, schemas, brokers and topics explain that transition without multiplying it. Traverse each direction separately using bounded breadth-first search. Prevent cycles by service identity, version, environment and direction. Preserve alternate evidence paths and shorter distances. Cap internal traversals too.
- **Relevance.** Show evidence for every transition. Continue a change claim through the next service only if known field use, forwarding, dependency version or observed behavior supports propagation. Stop at a proven compatibility boundary. Keep unsupported reachability as a possible path. A connected node alone is insufficient proof of impact.
- **Bounds.** Default to one hop on screen. Allow explicit expansion through three service hops. Keep [ordinary search](lld/KNOWLEDGE.md#query-plan) at one hop and 20 linked objects. For impact, initially cap a traversal at 100 services, 400 relationships and three hops, with 20 results per page and an overall read budget. Report truncation, stale input and coverage gaps. Never imply that all consumers are safe from an incomplete traversal.

**Example.** An API changes a money field from integer cents to decimal text. A checkout service expects an integer. Its gateway forwards the value to a storefront. The checkout incompatibility is verified if the active typed reader rejects strings. The gateway and storefront remain potential impacts until their contracts and conversions are checked. A separate reporting path that normalizes both representations can stop propagation. Present the paths, sources, affected repositories, tests to run, suggested rollout order and unanswered questions in an editable design draft.

## Ask without choosing a project

Offer **Search all permitted knowledge** from Assistant, the command palette and Studio. Use a local profile conversation outside any project. Allow a user to narrow to an organization, team, project, repository, service, version or time range, choose **Private only**, or select **Search wider**. Never silently create work, select the launch folder or reuse a project’s permissions. Creating a task from a result requires an explicit project and an eligible evidence selection.

| Search step | When to use it | When to continue |
| --- | --- | --- |
| Private | Search eligible personal notes, prior decisions, saved evidence and authorized local maps. Resolve exact IDs, symbols and aliases before ranking prose. | A claim is missing, stale, disputed, ambiguous or requires a more authoritative source. |
| Team | Query authorized, reviewed team projections for relevant missing facts. | Team evidence lacks coverage or a wider policy or dependency applies. |
| Organization | Query released organization-wide records, approved catalog entries and permitted project projections. | A current external fact, source revision or live observation is required. |
| Connected sources | Use scoped MCP, Git or direct reads for unresolved facts, with explicit destination controls. | Request clarification, a missing grant or additional budget, or return a qualified partial answer. |

These tiers are a cost and disclosure preference. Decide separately for each claim. A direct request for current deployment status should go straight to an authorized live source unless a valid authoritative snapshot already satisfies the freshness policy. A personal question with a sufficient local answer makes zero external calls. A question about organization policy needs the authoritative revision, even if the local note sounds certain. A user can request wider independent verification within their grants.

**Stopping rule.** Stop when every required claim satisfies identity, authority, relevance, time, version, allowed coverage and contradiction checks. A counterexample can resolve a yes/no question early. A negative universal claim needs complete coverage of the declared scope. Rank candidates with exact IDs and lexical search, then optional evaluated reranking. Model confidence and a high similarity score cannot waive evidence checks. Show **supported**, **partial**, **conflicting** or **unknown**, with citations, as-of time, permitted scopes checked, omissions and why Rig stopped. Never report a guessed probability.

**Follow-ups.** “Who else uses it?” reuses the selected entity, scope and as-of time. “What about production now?” invalidates the environment and time assumptions. Reauthorize each turn. Keep turn references and filters local, expiring with context, timeout, access loss or restart. Save only an explicitly requested, permitted artifact. Never transmit a private question verbatim, its embeddings or retrieved notes to a wider tier by default. Show the allowed structured projection and destination before escalation outside policy.

No-project search is a coordinator over independently authorized queries. Use explicit organization selection when identities overlap. No cross-employer joins. Separate results by provenance and require released projections and a permitted destination for cross-project synthesis. Apply access checks before ranking, counting or showing suggestions. Do not expose a hidden service through gaps in numbering, withheld node labels, degrees or autocomplete.

## Interactive map and API

The same graph can open from a search result, a design citation, Files or a change review. Show a compact neighborhood, directed edges and a parallel keyboard-accessible list. Keep the selected node stable while loading. Choosing a node fetches its details, current evidence and actions. Expanding loads just the next authorized page. Allow filtering by edge type, direction, freshness and environment. Provide back, collapse, center, zoom, reduced motion and a textual path for each conclusion. Pin the generation during exploration. Offer a visible refresh when it changes.

| Proposed RPC v2 extension | Contract |
| --- | --- |
| `context.list / preview / apply / refresh / remove` | Explicit project and version, scope preview and confirmed binding changes. Refresh returns a cancellable job. Removal immediately fences dependent results. |
| `research.open / ask / widen / stop` | Profile context with optional scope, question, allowed tiers and budget. Return per-claim coverage, citations and an opaque turn handle. Fan out to project-bound operations after authorization. |
| `graph.neighbors / graph.detail` | Opaque node ID, authorized scope, direction, filters, generation and cursor. Neighbors return minimal labels and edges only. Details require a separate current grant. No full graph in the client. |
| `impact.preview / start / get / cancel` | Project, target, baseline, proposed change, directions, depth, evidence budget and revision. Return grouped paths, consequences, tests, citations and coverage. Extra source reads pass through the same broker. |

Bind opaque cursors and responses to principal, audience, query, authorization generation, graph generation and expiry. Reject stale cursors and late pages. Revoke on account, policy or membership change. Purge protected views on lease expiry, missed invalidation, sleep or disconnect. Return managed links on terminals that cannot display protected content. Respect [client and transport limits](lld/CLIENTS.md). The [offline study](previews/knowledge-map.html) simulates progressive disclosure from bundled fictional fixtures. Only the product can prove lazy network loading and authorization.

## Proof before adoption

- Compare a cold rebuild with incremental results for additions, deletion, renames, identical trees, changing compiler options, a shared schema change, stale locks, force push and concurrent refresh. Require equivalent visible facts and zero reparses for fully unchanged inputs. Measure cache reuse, invalidation size and refresh latency.
- Trace both directions in a fictional multi-team system containing a cycle, a fourth hop, a facade, a shared library, asynchronous consumers, a version boundary and an inaccessible service. Verify exact paths, plausible impacts, confirmed breaks and explicit uncertainty. No fourth-hop details or hidden node metadata.
- Exercise a complete private answer offline, conflicting team guidance, an organization rule, a live-only answer, withheld scope, a follow-up after revocation, duplicate MCP and direct facts and no model. Check destinations, authority, early stopping and unsupported claims.
- Inspect actual page requests. Verify no detail payload before selection, bounded expansion, cancellation, out-of-order replies, generation changes, revocation and accessible keyboard navigation. Compare cold and warm p95 latency, bytes and peak memory at realistic fanout. Run once per integrated batch.

**Research context.** [RepoCoder](https://arxiv.org/abs/2303.12570) studies iterative repository retrieval for completion. [Adaptive-RAG](https://arxiv.org/abs/2403.14403) studies choosing retrieval effort by query complexity. [GraphRAG](https://arxiv.org/abs/2404.16130) addresses broad questions over text collections. Use these to motivate experiments. None validates a live service dependency, a permission check or a general confidence threshold. The default design uses source-backed edges and the [existing retrieval policy](RETRIEVAL.md).
