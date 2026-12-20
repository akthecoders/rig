# Rig build scope · LLD v1.2

**20 December 2026 · Synthetic build approved.** The owner approved the architecture, [UI study 04](UI_DESIGN.md) and the [LLD v1.2](LOW_LEVEL_DESIGN.md) build. All 31 items are in scope. The [tracker](../Rig.html) and [acceptance evidence](ACCEPTANCE.md) record progress, partial coverage and two deferred decisions.

The [v1.3 execution plan](EXECUTION.md) groups the [next nine areas](#build-order-and-proof) into five integrated batches and separately gated work. Estimates and work item counts below apply to v1.2 only.

## Current review scope

**Build scope.** The approved groups share one end-to-end proof, with the local Relay workflow as its first end-to-end acceptance check. Keep the TypeScript daemon authoritative, SwiftUI and terminal as two clients and the web prototype disconnected. Work can proceed without an inference account. Use a local scripted suggestion for acceptance and expose manual review with inference disabled. Every estimate includes review. No user data, team documents or effectful agent tasks are needed.

**What the engineer should be able to do.** Ask Assistant for DEV-284, inspect fictional evidence, test retry assumptions and create RFC-12. Add a comment and request a suggestion. Interrupt the work to triage INC-42 and draft an unsent update. Restart Rig, recover both tasks, change the discussion from the terminal, and prove the old edit is blocked on the Mac. Accept an updated suggestion once. Both clients must see document revision 2 and an open discussion. [Step through the review](../Rig.html#architecture/relay) in the offline tracker. The [Relay contract](lld/RELAY.md) and [checks](lld/VERIFICATION.md#workflow-acceptance) define what counts as success.

**Approval boundary.** [Governance](../GOVERNANCE.md) records the decision. All eight groups use fictional systems. Reviewers cannot resolve an uncertain action without a separate resolution grant. Unknown authority blocks it. The [separate decisions](#separate-decisions) stay outside this scope.

## Delivery order and ownership

Groups describe dependencies and accountable responsibilities. They need no additional milestone ceremony. The original A–F IDs are preserved for existing tracker entries. Run local acceptance before integrating the wider set of team features.

| Group and effort | Owner and dependencies | Work included | Exit evidence and fallback |
| --- | --- | --- | --- |
| A · 4–8 days | Platform, independent safety reviewer. Start here. | SAFE-1, SAFE-2 and the initial DATA-1 checks. Reconcile pending source edits, parse and type-check the baseline, separate host controls from guest probes and enforce pre-start inspection. | Preserve pre-existing edits. Record safe host controls and rejection before launch. Quarantine affected tests if uncertain. All agents remain disabled. |
| B · 9–16 days | Daemon and client maintainers after A. | DATA-1, ID-1, WORK-1. Migrate the actual stores. Bind checkouts, implement v2 RPC, versioned work drafts, selection, recovery and both clients. | Restore a populated copy. Interrupt three tasks, retain both sides of a conflict, reject a swapped root. Use [migration recovery](lld/WORKSPACE.md) on failure. |
| C · 9–16 days | Integration owner after A and shared contracts in B. | LAB-1, FIND-1, KNOW-1. Implement the North and Media service fixtures, both MCP versions, direct API, grants, catalog, evidence and invalidation. | Compare equivalent observations, incompatible mappings and partial results. Disable a failing route without falling back to a live source. Protected team assertions wait for D. |
| L · 11–20 days | Client and integration owners after B and C. | LAB-2, ASST-1, FLOW-1. Add [Relay](lld/RELAY.md), local [Assistant](lld/ASSISTANT.md), retry simulation, a proposed change as text and page triage. | Prove explicit selection, a failing retry budget and recovery of an unsent update. Leave manual work selection usable when suggestions fail. |
| R · 16–28 days | Client and storage owners. Editor design can overlap L. Require L’s migration 004 before 005 and FLOW-1 before integrating figures. | DOC-1, DOC-2, DOC-3. Implement [private documents](lld/DOCUMENTS.md), bundled interactive blocks, terminal alternatives, anchored comments and atomic decisions. | Prove the first Relay workflow with the early portion of QA-1. Stop on a lost draft, stale acceptance or unsafe renderer. Retain records in a compatible store. |
| D · 11–20 days | Private service maintainer after B and C. | ACCESS-1, WHO-1, SYNC-1, SYNC-2, SYNC-3, RUN-1. Fictional identity, scoped sharing, snapshots, archive, lease expiry and reconciliation. | Reconnect two devices and verify authority and recovery. Fence uncertain writers, retain local private work and exclude document content from sync. |
| E · 16–29 days | Workflow and client owners after C, D and L. | WORK-2, SEARCH-1, REVIEW-1, OPS-1, RUN-2, LEARN-1, FIND-2, ASST-2. Scoped search, inbox, bounded parallel read plans, briefings, exact reviews against an inert ledger, playbooks and a limited read-only bridge. | Trace a rollout, suppress revoked data and reconcile ambiguous effects. Disable affected routes and proposals without replaying work. |
| F · 10–20 days | Verification and platform owners throughout, final review after all other groups. | SDK-1, OPERATE-1 and QA-1. Scripted SDK comparison on loopback, full route matrix, protected workflow tests, recovery, resource checks, packaging inventory and accessibility. | Attach [verification evidence](lld/VERIFICATION.md) for each supported configuration. Unverified configurations remain disabled. No public release. |

## Effort and assumptions

One engineer-day means one person's focused development, review and test effort. Ranges are engineering judgments for an experienced engineer familiar with this repository, with independent review time included. They are neither measured throughput nor a calendar commitment. The low end assumes reusable adapters and a compatible Mac rendering surface. The high end allows for migration, source mapping, editor integration and recovery rework. A platform incompatibility or a change to the approved boundaries calls for a new estimate.

| Additional work over v1.1 | Included effort | Avoided overlap |
| --- | --- | --- |
| LAB-2 | 2–4 days | Relay seed, route translations and source assertions reuse LAB-1's controller. |
| ASST-1 | 4–7 days | Local resolution, preview, task binding and restoration reuse WORK-1 and existing RPC. |
| FLOW-1 | 5–9 days | Feature and incident interaction, persistence and client-level tests reuse the evidence readers. |
| DOC-1 | 4–7 days | Schema, migration, revisions, drafts and receipt recovery reuse DATA-1. |
| DOC-2 | 7–12 days | Editor adapter, bounded local renderer, terminal parity, accessibility and hostile input tests. |
| DOC-3 | 5–9 days | Anchors, discussions, scripted proposals and conditional acceptance. No live inference. |
| ASST-2 | 4–7 days | Planning and briefings over the existing inbox, incident and scoped read mechanisms. |
| QA-1 | 4–8 days | 2–4 for the integrated local proof, 2–4 for protected variants and final cross-client regressions. Unit and component tests stay in the owning items. |

**Total proposed effort is 86–157 engineer-days.** The v1.1 estimate was 51–94 for groups A through F. The eight additions contribute 35–63. The delivery table already includes those additions. DATA-1 spans A and B with one tracker entry under B. QA-1 appears once under F. The first local proof uses A, B, C, L, R and early QA-1 for **51–92 engineer-days**. The remainder is **35–65 engineer-days**. The two ranges sum to the full proposal.

Reforecast after reconciling the actual schema and probe, after testing the first independent MCP and direct mapping, and after validating the editor on the target Mac. Compare estimates to recorded effort and remaining work. Keep unmet safety, cost and access requirements visible.

## First work after authorization

1. Capture the working diff and identify the owner of the pending claim and isolation edits. Establish an agreed baseline without deleting or resetting those changes. Reproduce the [two parse failures](LOW_LEVEL_DESIGN.md#implementation-constraints-found-during-review) statically. Review the corrected daemon switch and isolation control declarations independently.
2. Review the complete probe call graph before invoking the full test suite. Replace fixed-path host controls with owned scratch-only assertions. Verify pre-existing sentinel files and link targets are unaffected, cleanup is bounded and mismatched inspection stops before start. Keep guest-specific writes confined to disposable fixtures. Follow [test safety](SECURITY.md#host-probe-warning).
3. Record the source revision, platform, static checks, reviewed test boundaries and outstanding failures in [acceptance](ACCEPTANCE.md). Exercise the real CLI and Mac entry points against private fixtures. Never substitute an old gate record or a browser simulation for current evidence.

## Wider end-to-end proof

1. Enable one fictional team project. Find the same review by email, username and verified account. Distinguish a namesake and a new owner of a reused address. Check PR-71 against the exact CI snapshot.
2. Compare a change with the current service contract, identify a previously compatible caller and inspect relevant checks. Change the base while reviewing and reject the old approval.
3. Trace the staging incident without asserting cause. Revoke access during handover, disconnect and confirm restricted content disappears. Reverse a fictional deployment and retain permitted history.
4. Drop a simulated receipt, archive the project, recover the service and reconcile against the independent fixture ledger. Demonstrate one inert effect across competing devices and project aliases. Reopen with inference disabled and verify deterministic results.

## Proposed next build for everyday engineering

**v1.3 integration review · 20 December 2026.** The owner approved [Adaptive](previews/assistant-study.html#adaptive) for Assistant with [dedicated project and task views](UI_DESIGN.md#from-assistant-to-focused-work) preserved. Compare [Ambient](previews/assistant-study.html#ambient) and [Command](previews/assistant-study.html#command) using fictional data. The [five batches](EXECUTION.md) are approved. See [feature status](FEATURE_STATUS.md) for delivered behavior.

**First demonstration.** An engineer brings a new ticket to a project with no Relay data and asks “What has to change, and how would we test it?” Rig should show the relevant requirements, existing behavior, affected files, previous decisions and missing evidence. It should produce an editable design, a proposed change and a test plan. Interrupt the engineer with a page, restart Rig, then resume the feature with the right draft and a summary of what changed. Use a disposable local repository and independent test sources. Change the ticket ID, service, paths and limits between runs.

**Research priorities.** Include [private file drafts](FILE_WORKSPACE_RESEARCH.md) in the stage 5 proposal. Validate [consented personalization](ADAPTIVE_RESEARCH.md) in stages 7–8 after proving reliable work recovery. Pilot [Mac Guide and Act](APP_CONTROL_RESEARCH.md) on Rig-owned controls before considering a separately isolated browser tab. The browser is optional and does not block the core workflow. No desktop control is proposed for Studio or the web client.

### Build order and proof

| Stage | What the engineer gets | Proof to collect |
| --- | --- | --- |
| 1 · Adaptive Assistant | A dark home with one text or voice input, an orb showing activity, a decision inbox, optional panels and a compact companion. | Switch between a decision and a draft without losing focus or context. Muted audio and reduced motion preserve the same controls. |
| 2 · AI orchestration | Replace the [two fixed task routes](../src/investigations.ts) with a reviewable plan for the selected task. Route optional drafting to a local model. Run confirmed reads in parallel within one budget. | A new ticket works with manual planning when inference is off. Cancellation drops late results. A failed dependency blocks only affected steps. |
| 3 · MCP and direct sources | Discover approved tools, resources, prompts, templates and skills. Rank [verified capabilities](CAPABILITIES.md) and explain each choice. | Two routes to one revision produce one finding. A schema change suspends the mapping. Revocation hides dependent results. |
| 4 · Engineering intelligence | Trace callers and dependencies at the selected revision. Retrieve decisions, failed attempts and test outcomes with sources. Allow correction, expiry and deletion. | A second task reuses a verified decision after restart. New evidence invalidates old advice. An unrelated project cannot retrieve it. |
| 5 · Engineering workflows | Generate an editable RFC, proposed diff, focused test plan and PR description. Investigate an interrupting page and draft an unsent update. | A moved base invalidates review. Earlier CI results cannot prove a later change. Contradictory telemetry remains visible as uncertainty. Resume the exact feature draft. |
| 6 · Isolated execution | **Separate AGENT-1 decision.** After isolation proof and authorization, evaluate a bounded worker on a disposable copy with independent review. | Reject stale approvals, prove containment, recover after a crash and demonstrate rollback. Until then, show proposals only. |
| 7 · Personalization and automation | Let engineers pin panels, scope preferences, reuse reviewed procedures and schedule briefings from permitted local records. | A one-time correction stays temporary. A disabled schedule stops reminders. No reminder triggers a provider call. |
| 8 · Team readiness | Exercise onboarding, ownership transfer, knowledge promotion and offboarding in a fictional organization. | A removed user loses access immediately. Authorized teammates retain approved history. Private drafts stay local. |
| 9 · Validation and release review | Prepare the local installer, recovery instructions, performance evidence and a report of remaining limits. | Rehearse clean install, upgrade, interrupted work and recovery. Record security, accessibility and dependency checks for each supported configuration. Publication stays separate. |

### Delivery and decision boundaries

- **Delivery order.** Follow the [five batches and assignments](EXECUTION.md#parallel-assignments). Batch 1 covers the Assistant and core task experience. Batch 2 covers areas 2–5, and batch 3 covers areas 7–8. Batch 4 adds the separately bounded Mac experience. Batch 5 covers area 9. Area 6 retains the independent AGENT-1 decision.
- **Keep one implementation of behavior.** Extend the TypeScript daemon, versioned RPC and SQLite store. Web, SwiftUI and Studio render the same plans, sources, citations, drafts and approval states. Text and voice use the same controls. Store explicit work products and permitted references instead of raw conversations. Revalidate access on retrieval and before display. On restart restore drafts and recheck unfinished reads. Never replay an uncertain action.
- **Measure improvements.** Track complete citations, correct abstentions, stale results, wrong-project disclosures, accepted corrections and time to a useful draft. Require zero unauthorized disclosures and zero unapproved writes in the test set. Compare ranking against exact IDs and keyword search on unseen cases. The [private trial](ACCEPTANCE.md#local-product-checks) improved some matches and worsened abstention. Keep embeddings, a vector service and training out of the default build.
- **Keep later permissions independent.** Use a disposable repository and fictional GUS, Git, CI, PagerDuty, Argus and Falcon equivalents. A live connector needs its own approved source and scope. Executing an agent, running generated tests or applying changes needs the [worker decision](#separate-decisions) and isolation proof. Publishing a PR, sending an update and deploying each require separate explicit authority.

## Private engineering follow-up

The [follow-up integration](ENGINEERING_LOOP.md) adds configurable providers, private event intake, a staged PRD and incident review, supervised offline demonstrations and explicit promotion of fixed patterns. See [what passed](ACCEPTANCE.md#engineering-work-and-private-learning). Keep the original 31-item baseline separate. Thresholds and human reviews control shared visibility. Production connections, training, cross-project exports and autonomous effects remain outside this rehearsal.

The owner approved the [general planner](ADAPTIVE_AGENT.md) and [multi-source projects and search](PROJECT_KNOWLEDGE.md) on 20 December 2026. The owner then authorized private implementation and controlled rehearsals. The [delivery board](ADAPTIVE_EXECUTION.md#delivery-board) records what ran, with a separate [gap list](ADAPTIVE_EXECUTION.md#remaining-gaps) for broader capabilities.

## Separate decisions

**Subsequent scope on 20 December 2026.** The owner approved a bounded local comparison, optional local voice in browser and Mac clients, the installer and two isolated fixture calculations. See [what ran](FEATURE_STATUS.md). These experiments are tracked outside the 31-item denominator. No model was promoted into default retrieval. No agent with tools was executed. The remaining decisions below still apply.

| Scope outside this proposal | What would need separate review |
| --- | --- |
| MODEL-1 · Production inference, default embeddings, pgvector or tuning | Approved hardware, data, weights, licenses, measured benefit and rollback. Training requires distinct consent. |
| AGENT-1 · Executing a worker or applying real changes | Independent isolation proof, immutable review, explicit worker authority and rehearsed reconciliation. A fixture pass cannot enable this. |
| Remotely hosted web, external speech and collaborative documents | Browser authentication and transport, speech privacy or an authorized shared-content service with retention and deletion rules. The local launcher uses loopback and opt-in on-device voice. The offline tracker retains scripted samples. |
| Employer sources, production services and distribution | Provider-specific authority, operations, commercial terms and publication permission. See [commercial plan](../COMMERCIAL.md). No credentials, remote publication or deployments. |

Require the [no-fee dependency path](DEPENDENCIES.md) before adopting each component. Paid extensions, model accounts, hosted services and commercial container or signing subscriptions cannot be prerequisites. Record actual transitive terms and tested platform combinations during an authorized build. The planning review does not certify an unbuilt package.
