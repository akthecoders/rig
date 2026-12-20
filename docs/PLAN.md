# Engineering plan

**Current execution order.** Use the [approved completion plan](COMPLETION.md) and [dependency board](../Rig.html#completion) for the next implementation cycle. The plans below retain their original scope and evidence.

**20 December 2026 · Source preview and Git trial.** The [owner decision](../GOVERNANCE.md#current-review) covers a privacy-reviewed public snapshot and a separate operator-run Git exercise. [F29](ACCEPTANCE.md#f29) remains blocked. Require current branch tips independently of pull-request metadata before relying on a passing status.

**20 December 2026 · Synthetic build approved.** The [LLD v1.2](LOW_LEVEL_DESIGN.md), [verification plan](lld/VERIFICATION.md) and [delivery scope](ROADMAP.md) cover 31 work items. The [acceptance log](ACCEPTANCE.md) records what passed. The owner subsequently authorized [specific local product checks](ACCEPTANCE.md#local-product-checks) covering voice, installation, synthetic organizations, retrieval models and fixed guest calculations.

The [approved UI](UI_DESIGN.md) uses Assistant to coordinate work across permitted projects. Review the [HTML document proposal](DOCUMENT_REVIEW.md) for anchored discussions and draft suggestions inside Rig. The disconnected study uses original HTML, CSS and JavaScript with built-in browser features and fictional examples. Keep project and audience visible. A scripted suggestion cannot publish, notify anyone or execute work. No HTML document export.

**Build boundary.** Keep the [D01–D15 baseline](decisions/README.md) and [free open-source dependency policy](DEPENDENCIES.md). Model access is optional. Use scripted suggestions, locally hosted fictional services and an isolated inert ledger. Require no paid software subscription, comment platform or provider account. No production access, publishing or agent write tools.

## Adaptive Assistant delivery

**Integration status.** The owner authorized private and controlled implementation. The [delivery board](ADAPTIVE_EXECUTION.md#delivery-board) and [Waymark verification](ACCEPTANCE.md#waymark-verification) supersede the proposed schedule. Keep the existing 31-item denominator and [separate decisions](ROADMAP.md#separate-decisions).

The owner approved the [adaptive agent design](ADAPTIVE_AGENT.md) on 20 December 2026. The [parallel execution plan](ADAPTIVE_EXECUTION.md) assigns one lead and three rotating contributors to four core batches, three extensions covering connected services, isolated engineering and PR delivery, and one final candidate verification. Live access and execution retain separate decisions. Preserve the [installed follow-up](ENGINEERING_LOOP.md) and its evidence. Benchmark generalization on unseen problem families and [incremental map correctness](PROJECT_KNOWLEDGE.md#proof-before-adoption) independently of the fixed examples.

**v1.3 integration review · 20 December 2026.** See [current results](ACCEPTANCE.md#v13-integration-review). The owner approved [Study 05](UI_DESIGN.md#from-assistant-to-focused-work). The [execution plan](EXECUTION.md) sets the order, disjoint source assignments and demonstration required for each of five batches. The [architecture](ARCHITECTURE.md#adaptive-assistant-architecture) and [integration decisions](LOW_LEVEL_DESIGN.md#integration-decisions-for-v13) govern the implementation. The [v1.2 backlog](#correctness-and-safety-backlog) and existing verdicts remain separate.

**Critical path.** First unify exact task and draft recovery across Assistant, direct workspace, windows and clients. Next use the [5 MB request and 1 MiB contract](CAPABILITIES.md#selection-and-explanation) for development and verify new ticket variants independently. After the interruption and restart proof, extend team workflows, private personalization and bounded Mac assistance. Finish with one integrated release rehearsal.

**Ownership.** Only the [integration lead](EXECUTION.md#one-integration-owner) creates and runs tests, builds packages and updates documentation. Implementation agents return source changes and findings in chat. Batch verification exercises the actual changed entry points and all relevant failure paths. Keep the combined full suite for the release candidate. The [model guidance](MODEL_SELECTION.md) informs assignment of work.

## How we will work in Codex

Codex leads. OpenCode is an optional second review path when directly callable. Select models for quality and use independent evidence to resolve disagreements. See the [verified CLI inventory and comparison plan](MODEL_SELECTION.md) and [OpenAI's model guidance](https://developers.openai.com/api/docs/guides/model-selection). Recheck availability when reopening. Development access does not imply runtime entitlements or permission to share project data.

| Phase | Codex recommendation | Deliverable and decision |
| --- | --- | --- |
| **1. Architecture design — accepted** | GPT-6.3 Astra, high reasoning | The owner accepted the [component boundaries](ARCHITECTURE.md), [decisions](decisions/README.md) and [journeys](DESIGN_REVIEW.md) on 19 December 2026. |
| **2. LLD — authorized for the synthetic build** | GPT-6.3 Astra for contracts and failure paths. Use independent review for integration and risk. | Review [LLD v1.2](LOW_LEVEL_DESIGN.md), [the workflow proof](lld/RELAY.md) and [estimated scope](ROADMAP.md#current-review-scope). The decision is in [governance](../GOVERNANCE.md). |
| **3. Build and verify — v1.2** | GPT-6.2 Sol for bounded implementation and read-only review. The lead owns difficult integration, all testing and shared records. | Implement in dependency order. Exercise each user entry point and failure case in a disposable environment. Review diffs independently, correct defects and record actual results. |
| **Distribution and operation — separate decisions** | Codex prepares review evidence. The owner decides. | Check licensing, packaging, operations, privacy, revocation and recovery before any release. Publishing, company connections, training and enabling writes each need explicit scope. |

The development models above are comparison references. The study requires no coding client, model account or paid tool. Keep the base product model-free. Local inference is an opt-in extension. The baseline runs without a model.

## Architecture review checklist

Walk these journeys end to end against the [architecture diagram](ARCHITECTURE.md#components-and-trust-boundaries). For each, identify the responsible component, system of record, allowed data movement, failure state, user-visible recovery and evidence of success.

| Journey | Systems involved | Design must answer |
| --- | --- | --- |
| Find people and work | Directory, source accounts, reviewer inbox and project policy | Can a reader distinguish two people with the same name, find a person by email or handle and avoid inheriting someone else's access? |
| Leave and resume | Mac, terminal, daemon and SQLite | What remains available offline and how are concurrent tasks and revised requirements kept separate? |
| Discover and reuse | Approved registry, MCP, direct adapters, context and evidence | Can an engineer find the existing service, understand the limit and see what is missing without leaking another team's data? |
| Change and review | Git, CI, dependency map, review and isolated execution | What proves the exact change was reviewed, which callers are affected and what happens after a crash? |
| Diagnose and release | Ticket, build, deployment, metrics, flags and incident history | Can we distinguish a regression hypothesis, a confirmed cause and actual customer exposure? |
| Learn and revoke | Knowledge, skills, feedback, sync and optional inference | Which artifacts depend on a revoked fact, who can see them and how can a bad update be reversed? |
| Adopt and operate | Installation, private service, backups, extensions and distribution | Can the same contract work with dummy and future approved providers? Can operators restore data without restoring stale permissions? |

## LLD review checklist

- A traceability table from each approved journey to backlog IDs, modules, records, wire operations, negative cases and evidence.
- Versioned schemas and examples for SQLite and Postgres, migrations, local RPC, TS/Swift compatibility, events, capabilities, connector mappings, review manifests and error codes.
- Sequence diagrams and transition tables for selection, resume, discovery, review, dispatch, reconciliation, sync, deletion, revocation and recovery. Specify deadlines, budgets, cancellation, idempotency and concurrent behavior.
- A UI state map for terminal and Mac flows, accessibility, drafts, offline behavior, missing access and confirmation. Document which data may leave the device.
- A dummy-service contract suite and repeatable test plan including load, isolation, rollback, data lifecycle, migration, usability and failure injection. Size and order proposed changes against the actual tree. Record open choices before asking for build approval.

## Dependencies after explicit approval

Use the [roadmap](ROADMAP.md) for sequencing, ownership and estimates. The [verification matrix](lld/VERIFICATION.md) maps the journeys to backlog IDs, implementation boundaries and required failure tests. A browser simulation only demonstrates the specified interaction.

The backlog below expresses dependencies and proposed acceptance criteria. Consult [actual evidence](ACCEPTANCE.md) and the [handoff](HANDOFF.md) before treating an item as complete.

## Correctness and safety backlog

These are review findings and design requirements. They are not assertions that the tests below have already run.

| ID | Change and rationale | Evidence required to close |
| --- | --- | --- |
| SAFE-1 | Verify the host negative control in [isolation](../src/isolation.ts) and [tests](../test/worker-isolation.test.ts) is safe. In `76a7fa3` the [guest write survey](../fixtures/worker-probe.mjs) runs on the host with fixed paths, including system files. Prefer an owned private scratch directory with exclusive creation and safe cleanup. | Prove the host test cannot touch a pre-existing file or follow a link outside its owned directory. Keep equivalent negative controls in a disposable environment. Review remediation before rerunning host tests. |
| SAFE-2 | Independently review the current guest and container checks. At `76a7fa3` inspection is collected before start and evaluated afterward. Require pre-start rejection for real workers. Bind evidence to the active runtime, spec, evaluator and probe. | Reject missing or mismatched inspection before execution. Repeat checks on guest or spec changes, including credential and egress denial, resource limits, artifact validation and build compatibility. A passing probe never enables a worker by itself. |
| ID-1 | [Registry](../src/registry.ts) grants follow a path. Bind grants and evidence to checkout identity and generation. Reject blank or relative `HARNESS_HOME` values in [configuration](../src/config.ts). | Swap A for B at the same path before and during a read. No read under inherited grants or incorrect record. Relink and regrant explicitly. Starting from an unrelated folder creates no registry there. |
| DATA-1 | Add versioned SQLite/Postgres migrations, strict type checking and shared runtime contracts. Move Mac RPC data out of process arguments and preserve daemon errors and unsaved drafts. | Upgrade restored populated stores, reject incompatible versions and malformed events, round-trip TS/Swift fixtures, preserve pending work and surface a stale save with both editors open. |
| SYNC-1 | The original pilot staged every project on first opt-in. Require per-project sharing and a validated public label. Fix inconsistencies between [local staging](../src/registry.ts), [the server](../server/main.ts) and [batch handling](../src/sync.ts). | An unshared project stays private. An invalid or 121-character name cannot block incoming archives or unrelated events. Preserve rejected work. |
| SYNC-2 | Bind shared lifecycle to the control plane. Require project administration for shared archive and distinguish local unlink. | Exercise both devices and direct API calls. Revalidate visibility before outbox replay. Archives fence work without erasing permitted drafts or changing a checkout. |
| SYNC-3 | Separate endpoint, actor and device identity from token material. Add visibility-bound cursors, feed incarnation, consistent snapshots, recovery, tombstones and conflict handling before automatic sync. | Rotate credentials, revoke, restore older and divergent feeds, delay commits, expire cursors and replay old events. Never skip a visible event, lose a local draft or restore deleted history. |
| RUN-1 | [Expired jobs](../server/tasks.ts) block later claims with no resolution API and can fall outside the latest 100 results. Define durable expiry semantics, a discoverable queue and authorized reconciliation. | Reject a late finish, inspect the state without relying on a later sweep, add 101 newer jobs, locate and resolve the original with evidence. Reject stale or unauthorized resolutions. Allow one eligible fresh claim without replay. |
| RUN-2 | Reserve the exact shared approval and intent once on the control plane. Requires DATA-1, ID-1, RUN-1 and ACCESS-1. | Reject stale artifact, base, actor, policy and target. Test project aliases, delayed workers, response loss and backup restore. Require [reconciliation](DESIGN_REVIEW.md) before resuming an uncertain change. |
| ACCESS-1 | Model registered devices, organizations, teams, memberships, project/source grants, revocation and organization-scoped storage with fictional identities. | Test denied and revoked cases across discovery, search, counts, caches, derived artifacts, model input, reconnect and approved handover. Unknown access always denies. |
| WHO-1 | [Find people by name, email or username](IDENTITY.md) and resolve verified links. Depends on ACCESS-1 and LAB-1. | Test same names, reused addresses, historical attribution, account switching, bots and team changes with the [work dataset](examples/work-scenario.json). Matching an alias never expands rights. |

## Product backlog

| ID | Engineer outcome | Dependencies and demonstration |
| --- | --- | --- |
| LAB-1 | Test without employer systems | Implement the [dummy services](FIXTURES.md), local Git and controlled failures. Use the same adapter interface for MCP and direct requests. No implicit live route. |
| WORK-1 | Switch among multiple tasks in one repository | DATA-1 and ID-1. Keep independent objectives, branches, test evidence, failed approaches, blockers and pending decisions. Switch terminal and Mac tabs, interrupt and restart. Show what changed. |
| WORK-2 | Know what needs attention | WORK-1 and RUN-1. Build a project-labeled inbox for blocked work, pending review, conflicts, flaky checks and handovers. Show changes since review without retargeting work. Complete the GUI walkthrough. |
| FIND-1 | Discover existing solutions before starting | LAB-1. Inventory approved sources, normalize operations and surface matching owners, constraints, current examples, decisions and unanswered questions. Verify both MCP versions, direct adapters and deduplication. |
| FIND-2 | Use the same knowledge in other clients | FIND-1 and ACCESS-1. Provide an optional read-only Rig MCP bridge. Test account switches, hostile metadata, stale schemas, denied operations and revocation. |
| KNOW-1 | Preserve project knowledge automatically | DATA-1 and LAB-1. Use typed events and deterministic parsers first. Test idempotent extraction, provenance, source changes and rollback. Require ACCESS-1 before any sharing. |
| REVIEW-1 | Understand proposed changes and reduce review effort | WORK-1, FIND-1 and KNOW-1. Compare callers, checks on the exact revision, hidden dependencies and behavior changes. Distinguish missing tests and flaky history. Link to RUN-2 for actions. |
| OPS-1 | Trace a fix to customers and diagnose regressions | LAB-1 and KNOW-1. Preserve build, deployment, flag and exposure separately. Link telemetry, prior incidents, failed hypotheses and verified resolutions. Show uncertainty and rollback. |
| LEARN-1 | Reuse safe procedures across teams | KNOW-1 and ACCESS-1. Exercise the [Settings playbook](SKILLS.md) including independent cases, counterexamples and a held-out task. Compare ordinary search with reviewed guidance. |
| SEARCH-1 | Find applicable evidence using [scoped retrieval](RETRIEVAL.md) | KNOW-1, FIND-1, ACCESS-1 and WHO-1. Exercise identifier and full-text search, relationship traversal and CI coverage. Require authorized delivery after mid-query changes. |
| SDK-1 | Constrain optional model integration | LAB-1 and DATA-1. Run [scripted checks](SDK_REVIEW.md#decision-test-after-build-approval) through a Rig test double and AI SDK Core against a loopback stub. Reject stale suggestions, traffic outside the stub and tool dispatch. No paid account or live model. |
| MODEL-1 | Improve suggestions at known cost | SEARCH-1, SDK-1 and labeled cases. Run [model comparisons](AI_RESEARCH.md#how-to-test-the-recommendation) on at least 100 held-out synthetic requests. Compare exact, lexical, hybrid and reranked results. Require human review and rollback. Training is a separate decision. |
| AGENT-1 | Supervise independent, constrained work | SAFE-1, SAFE-2, RUN-2, ACCESS-1 and explicit worker approval. Compare adapter behavior with default tools and extensions disabled. Prove two isolated tasks, bounded handoffs, stale result rejection and crash recovery. |
| OPERATE-1 | Evaluate adoption | Measure [experience targets](VISION.md), verify packaging, recovery, retention, deletion, private service operation, integration revocation and licensing. Any public release or company pilot is a separate decision. |

Keep opportunities connected to these workflows. Onboarding and approved environment diagnostics belong with WORK-1. Track workarounds, debt and documentation drift with KNOW-1. Explore dependency upgrades, standards checks and architecture drift with REVIEW-1. Explicitly supplied meeting notes can suggest decisions for review. No ambient capture.

## Approved interface work in the build proposal

| ID | Engineer outcome | Dependencies and demonstration |
| --- | --- | --- |
| LAB-2 | Test a feature, design and page together | LAB-1, FIND-1 and KNOW-1. Use the [Relay fixtures](lld/RELAY.md) with a controlled clock. Reproduce retry outcomes and time-specific incident facts through four routes. |
| ASST-1 | Select and resume the right task through Assistant | WORK-1 and local access policy. Exercise [route, selection and preview](lld/ASSISTANT.md) with ambiguous requests, changed context and a restart. No implicit target or model requirement. |
| FLOW-1 | Develop a feature proposal and triage an interruption | LAB-2 and ASST-1. Simulate retries, show an inert alternative and recover an independent private unsent incident update on Mac and terminal. No code execution or dispatch. |
| DOC-1 | Save and recover a private design | DATA-1, WORK-1 and the ASST-1 storage migration. Verify immutable revision history, per-session drafts, conflict recovery, deletion and receipts under the [document contract](lld/DOCUMENTS.md). |
| DOC-2 | Explore an interactive design inside Rig | DOC-1 and FLOW-1. Check bundled editor and figure rendering on Mac, equivalent terminal controls, keyboard operation, no third-party service and no executable input. |
| DOC-3 | Discuss and safely revise a passage | DOC-1, DOC-2 and ASST-1. Map selections, recover detached threads, block stale suggestions and race two clients. Exactly one accepted edit and no implicit resolution or execution. |
| ASST-2 | Coordinate permitted reads and briefings | ASST-1, WORK-2, ACCESS-1, FIND-1 and OPS-1. Enforce one budget across parallel branches. Verify partial results, cancellation, access loss and unchanged active focus. |
| QA-1 | Verify the entire interruption and review workflow | Early proof after L and R, protected variants after D and E. Run the [workflow acceptance cases](lld/VERIFICATION.md#workflow-acceptance) on real clients against synthetic services. Preserve controller evidence and retest failures. |

## How to change this plan

Use stable IDs when describing a change. Link the interface or evidence affected, record dependencies and state what would falsify success. Keep [decisions](decisions/README.md) dated, including rejected options and conditions for revisiting them. Only move a claim into the acceptance log with actual evidence. A planned future connector, approval or guest never expands today's authorization.
