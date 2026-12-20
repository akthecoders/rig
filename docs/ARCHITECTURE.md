# Rig architecture

**Accepted by the owner • 19 December 2026.** The [design review](DESIGN_REVIEW.md) and [end-to-end journeys](PLAN.md#architecture-review-checklist) form the baseline for [low-level design](LOW_LEVEL_DESIGN.md). The owner approved the [synthetic implementation](ROADMAP.md) on 20 December. See [tested coverage](ACCEPTANCE.md).

The [design index](DESIGN.md) separates today's implementation from this target. The product has two useful modes. A single engineer can work entirely locally. An organization can eventually add a private control plane, approved data sources and optional private inference. The same project and permission rules apply across every interface.

**LLD v1.2.** [Rig Assistant](lld/ASSISTANT.md) coordinates tasks within explicit project scopes. The [document contract](lld/DOCUMENTS.md) adds versioned content and comment threads to the local authority. A client renders validated blocks with bundled components. The [Relay proof](lld/RELAY.md) uses a local scripted suggestion and a single private user on two clients. Only a human editor can accept a suggestion. Remote web hosting and shared document sync require separate review.

## Adaptive Assistant architecture

**Installed adaptive path.** Input from a person or a local event enters the [goal runtime](../src/goals/index.ts). It selects eligible task evidence and [mapped project sources](../src/context/index.ts) for a bounded review. [Research](../src/research.ts) rechecks eligible projects each turn. [Skills](../src/skills/index.ts) describe private guidance and [delivery](../src/delivery/index.ts) records proposed changes. These clients use the [same versioned contracts](LOW_LEVEL_DESIGN.md#adaptive-assistant-contracts). Only explicit catalog contributions and controlled service events enter the shared paths. See the [remaining gaps](ADAPTIVE_EXECUTION.md#remaining-gaps).

**Private engineering paths.** [Scoped provider intake](../src/provider-intake.ts) projects reviewed fields before [transactional case matching](../src/incoming.ts). A case belongs to one local profile, device, principal, project generation, native provider, bridge instance, source and occurrence. Each new notification adds a separate receipt and immutable base. Generic envelopes cannot claim that provenance. The clients display receipt order separately from reported time.

[Draft requests](../src/voice-service.ts) pin the active route revision. A paired request shares the reviewed instruction and saved source across two independent roles, with cancellation on partial failure. The daemon [compares each edit](../src/source-files.ts) and checks exact draft and base revisions. [Static checks](../src/source-checks.ts) inform a private delivery review. [Three-way comparison](../src/source-merge.ts) yields a proposal with no write authority. [Worker and checkout decisions](ROADMAP.md#separate-decisions) remain separate.

**Adaptive agent design approved by the owner · 20 December 2026.** The [goal-driven coordinator](ADAPTIVE_AGENT.md#architecture) uses the same daemon, broker and storage boundary. [Source generations and the service graph](PROJECT_KNOWLEDGE.md) support multi-repository reasoning. The [framework review](AGENT_TECHNOLOGY.md) keeps a single authority for side effects. [Change the evidence](../Rig.html#architecture/adapt) in the offline diagram to see when a plan adds a read, answers early or stops with a gap.

**v1.3 local integration · 20 December 2026.** [Study 05](UI_DESIGN.md#assistant-study-05) is implemented alongside direct project work. The [execution board](EXECUTION.md) separates product verification from the offline prototype and [separate decisions](ROADMAP.md#separate-decisions).

The daemon resolves a task and session before authorizing [bounded reads](../src/engineering.ts). Explicit imports, reviewed folder snapshots and bound incoming records form the private evidence set. The lab can carry synthetic observations through MCP or direct adapters. External tool discovery supplies metadata only. An engineer inspects a proposal before creating an editable document. Saved findings depend on their original sources. The central service owns only explicitly shared records and serves board reads over a short-lived display channel. [Implementation details](LOW_LEVEL_DESIGN.md#installed-v13-contracts) identify the differences from the target architecture below.

```mermaid
flowchart LR
  UI[Browser, Mac or Studio] -->|Text or confirmed transcript| D[Local daemon]
  D -->|One authorized task| P[Plan and policy checks]
  P -.->|Permitted excerpts| M[Explicit model route]
  M -.->|Proposals| P
  P -->|User confirms reads| B[Capability broker]
  B --> S[Disposable repository and MCP or direct fixtures]
  S -->|Source records| B
  B -->|Typed evidence| D
  D <-->|Permitted local records| L[(SQLite)]
  D -->|Recheck scope and revisions| V[Current view]
  V -->|Briefing, progress, decisions and artifacts| UI
```

- **One place to resume.** Assistant, Inbox, Workspace and the compact companion share the same task and session identity. One decision can expand into its evidence, diagram or draft without losing the conversation. Changing layout never starts work, switches project or marks an item seen. The orb and task list reflect actual activity. Studio and reduced-motion views show the same status in text.
- **One plan per task.** The daemon maps an intent to required evidence, chooses among reviewed [MCP and direct routes](CAPABILITIES.md) and exposes missing coverage. An optional model can suggest steps and wording. Only the broker dispatches approved reads. A task node represents a bounded investigation or a draft, with no shell or write privileges.
- **One decision at a time.** An alert or scheduled reminder can put an item in the inbox while the current editor stays open. A decision card names its project, proposed change, supporting sources, gaps and exact effect of confirmation. A personal panel renders a saved selection of approved components. Neither a panel nor a model can grant access. Reusable preferences require explicit review and remain editable.

### Learning across teams

[One private daemon](ENGINEERING_LOOP.md#who-learns-what) can surface a suggestion from reviewed events across distinct tasks. A separately enrolled board receives fixed procedure IDs only after confirmation. It checks distinct eligible people, independent team approvals and the approved destination project. No server operation edits personal defaults.

```mermaid
flowchart LR
  E[Reviewed local work] --> C[Optional private counters]
  C --> H[Personal suggestion]
  U[Engineer chooses a procedure] -->|Explicit consent| V[Team contributions]
  V -->|Three distinct principals| R[Team review]
  R -->|Approved| T[Team recommendation]
  T -->|Two teams and six people| O[Wider review]
  O -->|Approved| G[Authorized project viewers]
  W[Withdrawal or membership loss] --> V
```

The intentional break between personal suggestions and shared contributions prevents unattended export. Contribution and approval proofs are distinct from personal history. Loss of the original quorum retracts a recommendation. There is no authority to use another project’s data or call a service based on a shared pattern.

### Personalization and workspace boundaries

| Proposed component | Responsibility | Boundary |
| --- | --- | --- |
| [Local preference resolver](ADAPTIVE_RESEARCH.md) | Explain a proposed view change from consented, scoped events. Apply confirmed choices consistently across clients. | Only the local daemon sees personal patterns. No individual activity stream, desktop observation, model training or permission changes. |
| Central team service | Check membership, ownership, source access and reviewed artifact revisions. Allow the same engineer to have different responsibilities on two teams. | Sharing creates a separate reviewed artifact. Reassess evidence for the recipient. On removal retain permitted team history while stopping protected reads and invalidating derived views. |
| [Workspace Files](FILE_WORKSPACE_RESEARCH.md) | Resolve opaque file handles, base digests, private draft revisions and comparisons in the daemon. Offer a shared text editor on Mac and web with range editing and diffs in Studio. | Start with a disposable manifest. The source view cannot run code. No live file authority follows from a project pin. |
| [Mac Guide and Act](APP_CONTROL_RESEARCH.md) | Use short-lived, visible control identifiers to point at or open approved views. Bind an optional future website adapter to a single foreground tab and origin. | No device-wide observation or input. Keep untrusted web content separate from both packaged editors. No assistant action can approve itself. |

Prefer a typed MCP or direct read for repeatable engineering evidence. Use the proposed browser only when visual context matters. Keep ordinary web and terminal capabilities available without any screen-control dependency. See the [proposed data contracts](LOW_LEVEL_DESIGN.md#optional-workspace-contracts).

## Local implementation

Studio and Mac use the private [v2 dispatcher](../src/rpc.ts). The [loopback browser client](../scripts/web.ts) exposes a subset of its operations. The daemon owns checked migrations, current access, task state, service reads, evidence and review decisions. Mac renders a local bundle in a restricted WebKit view. The terminal reads the same block summaries and commits through the same comparison and receipt code. The [local broker](../src/lab/broker.ts) talks only to disposable fixtures. The [model comparison](../src/model/index.ts) uses a loopback stub. No live process receives repository content.

The [team fixture](../server/teams.ts) stores scoped PostgreSQL aggregates, with separate local metadata and inert effect journals. The compatibility feed and team profiles are mutually exclusive. The [source map](HANDOFF.md#current-source-map) links each boundary. The architecture below also covers future services and clients.

## Components and trust boundaries

Solid lines show the intended request and evidence paths. The optional components remain proposals until their [acceptance checks](ACCEPTANCE.md) pass.

```mermaid
flowchart TB
  T[Terminal] --> D
  M[SwiftUI] --> D
  H[Approved coding client] --> R[Optional local read-only MCP bridge]
  R --> D
  subgraph Device[Engineer device]
    D[Daemon and project policy] --> W[Work items and checkpoints]
    W --> L[(SQLite)]
    D --> C[Scoped context and ranking]
    C --> L
    D --> B[Tool broker and permission checks]
    D --> A[Optional agent adapter]
    A --> B
    B --> X[Approved connectors]
    X --> E[Typed observations]
    E --> G{Permitted offline?}
    G -->|Yes| L
    G -->|Online only| O[Transient authorized view]
    O --> C
    B --> V[Isolated guest]
    V --> J[Artifact validation and review]
    J --> D
    L <--> Y[Authorized sync]
  end
  X --> F[MCP and direct services]
  B --> I[Optional approved inference]
  subgraph Private[Optional private service]
    S[Membership and sync] --> P[(Postgres)]
    Q[Scheduling and leases] --> P
    K[Scoped knowledge and reviews] --> P
    S --> Z[Shared action reservations]
    Z --> P
  end
  Y <--> S
  D <--> Q
  C <--> K
  B <--> Z
```

The broker mediates every tool, integration and model action. The context service uses authorized records, never an unrestricted dump of data. The guest has no direct path to external systems, private storage or credentials. Incoming data, including model-generated instructions, is untrusted.

## Where decisions live

| Authority | Owns | Boundary |
| --- | --- | --- |
| Engineer and organization | Project choice, sharing, allowed origins, processing locations, approvals | Approval applies only to its exact target and revision |
| Local daemon | Checkout mappings, UI read models, drafts, unsent events, credential references, supervision and local policy | The launch directory can suggest a project. Only a validated binding can authorize an action. |
| Git and upstream services | Source revisions, work requests, tests, rollout events, telemetry and their permissions | Each source can attest only to facts it observes |
| Private control plane | Accepted shared records, memberships, policy versions, review state and leased assignments | Cannot execute arbitrary commands on a device |
| Clients and agent adapters | Presentation, input, proposed plans and normalized output | Cannot redefine project scope or introduce an independent tool path |
| Derived systems | Summaries, search indexes, rankings, generated artifacts and proposed skills | Rebuildable or withdrawable. No authority to grant access or certify an outcome. |

## The unit of work

An organization can have multiple teams. [People and accounts](IDENTITY.md) are distinct from devices. Email and username help find a person. Verified account links and an organization-scoped principal preserve history. A project groups authorized service and repository identities. Each device can link approved local checkouts. Paths stay on that device.

A **work item** captures an objective, ticket references and acceptance criteria. It can have sessions for different people or tools. A **task** is a bounded unit of work under that objective. A **run attempt** captures one execution with pinned inputs and a lease. Each task belongs to one project and has an explicit target. For cross-project changes create separate authorized tasks and exchange reviewable artifacts. A single work item never grants blanket access.

Opening the same repository for a feature, incident and review must preserve three independent contexts. Tabs and a project-wide activity inbox select what to display. Neither owns a running task's state. The Mac app and terminal should offer the same project labels, resume facts, check status, review decisions, evidence and conflict outcomes. Closing a tab does not cancel a task.

## Data flow for an engineering question

1. Select a project and work item. Load the offline-safe portion of the checkpoint immediately. Overlay restricted content only during a currently authorized online view. Show last observation time, local edits and unresolved facts.
2. Determine the task type and what information is missing. Consult the [approved catalog](INTEGRATIONS.md). Filter inaccessible candidates, [rank eligible capabilities](CAPABILITIES.md) and explain the suggested reads. Load only relevant definitions.
3. Resolve each required capability through a reviewed mapping. The broker rechecks the binding and current authorization. Approved reads may yield evidence. A partial inventory cannot prove absence.
4. Combine evidence from [fictional services](FIXTURES.md) for the directory, tracker, Git, CI, monitoring and deployments. Follow explicit revision and time relationships. Preserve scope, source identity, conflicting revisions and uncertainty. Count the same event only once across MCP and direct routes.
5. Save a checkpoint and candidate [artifacts](KNOWLEDGE.md). An optional model can draft a summary. The observed facts remain independently available. Use outcomes to evaluate better [skills](SKILLS.md) and [ranking or extraction models](INTELLIGENCE.md).
6. If action is proposed, require a separate decision and follow the [run and approval contracts](LOW_LEVEL_DESIGN.md). No retrieval, prompt, review summary or prior success can authorize a write.

## Accepted design decisions

1. Keep work items, service knowledge and evidence independent of the coding tool. Use local-first operation with optional private sync. Treat every external account as a distinct permission boundary.
2. Design one integration contract and build against two independently exercised transports. Simulate work tracking, Git, monitoring, builds and deployments before requesting any company connection.
3. Filter by permission before ranking, handle missing evidence explicitly, and keep deterministic rules in control of execution. Require human review of shared procedures and exact changes.
4. Keep core workflows independent of a model. Use [scoped retrieval](RETRIEVAL.md) and optional specialist inference with no authority to act. Preserve a single durable workflow in Rig across SDK and model changes.

**Authority.** The [design review](DESIGN_REVIEW.md) defines shared administration, the offline boundary, approval consumption and recovery after a restore. [Detailed contracts](LOW_LEVEL_DESIGN.md) cover bindings, access checks, recovery procedures and operating assumptions.

## Implementation choices

[SDK assessment](SDK_REVIEW.md) proposes the official MCP TypeScript client and server for protocol support. This decision is independent of the model library. A contract lookup, visibility check or an upload size comparison should be testable with no inference.

Keep a modular daemon, one private control-plane service backed by PostgreSQL and separately isolated optional inference. Split deployments only for demonstrated isolation, availability or load requirements.

| Area | Current direction | When to reconsider |
| --- | --- | --- |
| Daemon, TUI, contracts, orchestration, integration SDK and private server | TypeScript on Node.js. Add strict static checks and runtime schemas. | Measure cold start, memory and responsiveness first. Move CPU-heavy indexing and extraction off the interactive path. |
| Mac client | SwiftUI for navigation, tabs, native file selection and review | Keep project rules in the daemon. A native virtualization helper is optional if an approved boundary needs one. |
| Local and shared stores | SQLite with FTS5 for offline-safe material. PostgreSQL with full-text indexes for shared records and pgvector for optional semantic retrieval. | Use the [retrieval tests](RETRIEVAL.md) to justify enabling vectors or adding a dedicated search service. |
| Model and run adapters | [AI SDK Core](SDK_REVIEW.md) for optional one-step generation. Rig owns the loop, authority and checkpoints. | Disable any provider that introduces unapproved network routes, tools, extensions, credential access or persistence. |
| Isolated worker | Existing Docker guest probe is a test harness. Evaluate a small Go executable against a Node worker when packaging a real guest. | Require compatibility and isolation evidence. Rust is a candidate for a measured parsing or indexing bottleneck. |
| Optional intelligence | Replaceable inference endpoint. Python is suitable for offline training and evaluation. | Keep the base install independent of models, Python and accelerators. A server with a GPU does not gain worker eligibility. |

A possible future layout groups entry points in `apps/`, shared contracts and domain modules in `packages/`, adapters in `integrations/`, guest programs in `workers/` and offline experiments in `intelligence/`. The [current source map](HANDOFF.md) remains authoritative for paths. Avoid a directory migration until a real module needs it.

See the [decision record](decisions/README.md) for alternatives and conditions for revisiting these choices.
