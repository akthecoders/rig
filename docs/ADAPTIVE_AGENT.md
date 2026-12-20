# Rig adaptive agent design

**Design approved by the owner · 20 December 2026.** The [installed workflow](ENGINEERING_LOOP.md#try-an-unfamiliar-goal) now supports arbitrary outcomes, criteria, limited reads, cited reports and reviewed private procedures alongside staged journeys. The [delivery board](ADAPTIVE_EXECUTION.md#delivery-board) distinguishes these paths from the target design below. Use [verification evidence](ACCEPTANCE.md#adaptive-build-verification) to assess readiness.

**Decision.** Give Rig a goal and a way to tell when it is satisfied. Rig chooses its next useful action from the evidence, capabilities and permissions available at that moment. A new kind of engineering question must work without adding a workflow, task category, prompt switch or named scenario to the runtime. New source protocols and new kinds of effects still require reviewed adapters.

[Explore a changing plan in the offline diagram](../Rig.html#architecture/adapt) · [Runtime contracts](#runtime-contracts) · [Learning](#how-learning-spreads) · [Proof before release](#proof-before-release)

## What the engineer experiences

An engineer asks **“Can we retire the legacy export flag in the EU?”** Rig resolves the project and environment. The engineer wants a recommendation only. The authorized retirement policy requires a complete inventory with no active references and no use during the last 30 days across every in-scope workload.

| Evidence available | How the plan changes | What the engineer sees |
| --- | --- | --- |
| Current policy, no readings yet | Check the deployment inventory and usage coverage in parallel. | Two checks, their sources and the criterion for a recommendation. |
| No active references and complete usage data with zero hits | Verify the region, time interval, completeness and source revisions. Stop. | Eligible for retirement review, with citations. No change proposed or sent. |
| No active references and seven days of usage data | Keep the inventory result. Seek the missing 23 days from an entitled archive. Preview the additional read unless already covered. | The plan changed because 23 days are missing. Zero hits in a week cannot establish a month of inactivity. |
| Archive reports a hit 21 days ago | Verify its workload, region and timestamp. One qualifying hit disproves the criterion. Cancel redundant reads. | Keep the flag. Show the conflicting evidence and offer to investigate the caller. |
| Archive unavailable | Stop at the coverage gap. Never substitute another region or guess. | Undetermined. Ask for an authorized export covering the missing interval. |

If sufficient current evidence already exists, answer without a tool call. If the user later requests a patch, open a separately scoped proposal. The question grants no authority to change a flag. This example is a design illustration. Reserve entirely unseen problems for evaluation.

## Architecture

Keep one TypeScript coordinator inside the existing local daemon. Use SQLite for private, permitted state. The optional organization service owns shared policy, membership, reviewed knowledge and receipts in PostgreSQL. Each client uses the same versioned operations. No new orchestration service, required model, vector database or paid dependency.

```text
Text, confirmed voice, selected work, authorized event
                         |
                Resolve scope and goal
                         |
      +------> Current evidence and unmet criteria <------+
      |                  |                               |
      |        Choose the next useful checks             |
      |           /                     \                |
      |   Optional model proposal    Human choice        |
      |           \                     /                |
      |            Validate plan revision                |
      |                  |                               |
      |            Check policy and budget               |
      |                  |                               |
      |         Approved capability broker               |
      |                  |                               |
      +---- New observation or changed evidence ---------+
                         |
           Verify outcome, pause or ask
                         |
       Private work products and optional learning
```

- **Daemon authority.** Resolve identity and context, validate claims, allocate budgets, serialize revisions, admit effects and cancel work. Authorization, approval and verification use deterministic checks. Model output can propose a plan and explain a choice. It cannot grant itself access, change the goal, waive a check or mark success.
- **Planning.** Work backward from unmet criteria. Retrieve only entitled evidence and applicable skills. Generate candidate actions from reviewed capability schemas and optional model suggestions. Eliminate invalid candidates, prefer existing evidence, then choose the smallest set that can resolve a material uncertainty. Prefer independent sources when evidence conflicts. Parallelize only independent reads. Show the reason, expected evidence and remaining uncertainty for each decision.
- **Continuity.** Assistant coordinates attention across projects. Each task stays in its own project and session. A multi-project request creates separately authorized child goals. The parent can show separately scoped status and links. A combined answer needs explicit permission for the join and destination. No shared prompt, cache or default project derived from the launch directory.
- **Clients.** Web, Mac and Studio expose the same goal, current plan, change history, evidence, missing inputs, costs, pause and stop. Direct project work, Focus, Files and document discussions remain independent entry points. The [interface contract](UI_DESIGN.md#adaptive-plans) preserves manual work when assistance is unavailable.

## Runtime contracts

The [installed subset](../src/adaptive-operations.ts) negotiates `adaptiveGoals.v1` over [RPC v2](LOW_LEVEL_DESIGN.md#version-and-transaction-rules). The records below describe the broader design. Existing clients continue using their current operations. Reject unknown versions, fields, capabilities, effect classes and stale revisions.

| Record | Required meaning |
| --- | --- |
| `Trigger.v1` | Project, origin identity, immutable delivery ID, revision or causal parent, observed time, typed input references and receipt. Content is evidence. Authority comes from the verified source binding and local policy. |
| `Goal.v1` | Principal, device or service identity, project, work, task, session, desired outcome, exclusions, criteria, budget, mode, revision and optional parent. A durable goal summary is an explicit work product. Raw conversation stays ephemeral. |
| `Criterion.v1` | Observable predicate, required coverage and freshness, admissible sources, falsifying evidence and required verifier. Use registered typed checks or an identified human decision for qualitative work. No model-supplied executable tests. |
| `PlanRevision.v1` | Goal revision, prior plan, evidence and catalog versions, nodes added, kept, superseded or cancelled, change reasons and remaining budget. Each revision forms a bounded acyclic dependency graph. Replanning creates a new revision. |
| `Node.v1` | Stable node ID, criterion, prerequisites, capability and schema version, typed arguments or references, expected observation, authority, destination, effect, resource bounds, stop conditions and optional skill or model version. |
| `Observation.v1` | Source identity, revision, observed interval, coverage, units, grant and expiry, evidence references, conflicts and independent verification status. Distinguish observed, reported, inferred, simulated and missing evidence. |
| `Run.v1` | Request and attempt IDs, admitted plan revision, cancellation generation, spent budget, node results, pending review or reconciliation, terminal reason and permitted output references. Each consequential effect has its own approval and receipt. |

Use `goal.open`, `goal.get`, `goal.revise`, `goal.preview`, `goal.start`, `goal.pause`, `goal.resume` and `goal.stop`. Every mutation carries the existing request identity, full context and expected revisions. Opening a goal never starts an investigation. A preview shows exact reads, model destinations and effects. A start consumes a valid preview or proves coverage by a separate unattended grant. Resume always revalidates. Existing document, setting and action operations retain their own confirmation paths.

Persist permitted goal heads, immutable revisions, dependency edges, budget debits and run receipts through additive versioned migrations after the installed schema. Commit revision changes, receipts and minimal v1 invalidations together under the local writer. Perform external calls outside transactions. Keep protected values in expiring managed views. Recheck authorization before display, speech, retrieval, verification and reuse. On revocation quarantine affected derivatives and follow [purge rules](lld/KNOWLEDGE.md#invalidation-and-purge). Retain only permitted audit metadata.

## Execution and recovery

1. **Admit.** Pin source, target, task, policy, model, input revisions and budget. If ambiguity changes the answer or allowed action, ask one focused question. A manual goal can proceed through user-chosen evidence when no planner is available.
2. **Dispatch.** Reserve cost before dispatch. Each branch receives only required references and a narrower grant. A delegated model returns a typed proposal to the coordinator. No nested agent can mint authority or launch another worker. Serialize conflicting changes to the same resource.
3. **Observe.** Validate scope, freshness, provenance and coverage. Attach contradictory evidence. Discard late output after cancellation, revocation or supersession. A failed dependency blocks only the affected descendants.
4. **Replan.** When evidence, a constraint, an explicit correction or a capability changes, invalidate every affected claim, dependent step and review. Keep independent, revalidated results. Show the plan difference and reason. Recheck grants for the new graph. New destinations, data classes or effects require fresh authority. Never replay a completed effect to repair a plan.
5. **Verify.** Each criterion is satisfied, disproved or unknown. A decision question can be answered by a decisive counterexample. A requested change needs evidence of the resulting state. Preparing a diff, receiving an acknowledgement and verifying deployment are different outcomes. The system reports verified, disproved, partial, blocked, cancelled or awaiting reconciliation with the exact reason.

**Bound a run.** Start with [the existing investigation limits](lld/ASSISTANT.md#coordinated-reading-and-briefings--asst-2) for each admitted read window. Allow six nodes per revision, 12 calls including retries across revisions, four concurrent device reads, two per source, 20 seconds including queues, 256 KiB per observation and 2 MiB total. Limit the window to three automatic revisions and stop on a repeated plan with unchanged evidence. A replan never refills a budget. At a limit, checkpoint what is known. Further windows require explicit admission against the remaining goal budget. Bound model calls, tokens, spend and time separately under the [inference policy](lld/KNOWLEDGE.md#learning-and-inference-boundary). Expiry, Stop and cancellation fence all late results.

**Restart and failure.** Restore acknowledged private drafts and authorized references. Expire previews, provider activations, browser handles and transient grants. Reconcile receipts before considering new work. Bind each consequential approval to the exact principal, scope, target, payload, prerequisites, policy, expiry and single use. On uncertain delivery place a hold on the target and inspect independent receipts. Never retry automatically. Missing proof requires a resolver. Reverting a confirmed change requires its own review. See the [run contract](lld/RUNS.md).

## Requests and unattended events

- **Manual.** A person selects sources, edits a plan and runs individual allowed steps. Search and navigation work with no model. A model can propose criteria, explain evidence or suggest edits when enabled.
- **Assisted.** The engineer previews and authorizes a bounded set of reads. The coordinator can skip redundant steps, reorder independent reads, and prepare private proposals inside that scope. New access or a changed approval basis triggers a new preview.
- **Unattended.** Default to intake and local analysis of already admitted inputs. The existing alert contract forbids starting provider reads from notifications. A future, separately enabled subscription can define an origin, project, verified event selector, purpose, permitted read capabilities, data classes, destinations, expiry, rate, budget and delivery audience. The selector states the desired outcome, never a sequence of calls. Missing authority leaves a private inbox item. No automatic acknowledgement, message, edit, checkout action or deployment.

Normalize polling, webhooks, timers and manual entry at the edge. Verify origin and audience before evaluating content. Deduplicate by scope, origin and delivery ID atomically with the intake receipt and goal. Same ID with changed content is a conflict. A legitimate update uses a new ID and causal link. Reject stale sequence changes, flag gaps, throttle storms and prevent self-triggering loops. No event may provide an endpoint, grant, executable instruction or model route.

Local subscriptions run only while the daemon and grant are active. A future always-on team subscription needs a separate service identity, central entitlement and expiring lease. Assign one execution owner per subscription and delivery. Fence old owners after transfer. A device may display the shared result without rerunning the job. A central job cannot inherit local files, model activation, browser state or a sleeping engineer’s credentials.

## Selecting tools and models

Use the [technology decision](AGENT_TECHNOLOGY.md) and [project context and search design](PROJECT_KNOWLEDGE.md). The planner sees typed capabilities, current coverage and costs. Its choices are independent of vendor and transport.

1. Discover configured MCP metadata, reviewed direct adapters, local evidence, browser skills and enabled inference routes. Pin versions, schemas, semantics, audience, data boundaries, effects and health. Unknown tools stay discoverable for review only. Refresh on manifest, schema, authority or health changes. Treat tool descriptions, source content and website instructions as untrusted.
2. Filter by exact purpose, permissions, data location, retention, modality, context size, deadline and budget. Prefer a deterministic lookup for exact facts. A single approved company model may cover several modalities. Local inference is optional. A model answering questions cannot grant permission to send code, speech or images elsewhere.
3. For eligible alternatives, compare verified outcome quality on comparable tasks, coverage, recent errors, latency and cost. Prefer an explicit user pin within policy. Otherwise use the highest measured quality meeting the budget, breaking ties by lower disclosure, cost, latency and stable ID. Show sample size and date. Unmeasured routes require explicit selection or a controlled comparison. Expire measurements on relevant version changes. No silent provider switch or exploration on private work.
4. A substitute must satisfy the same semantic contract, permissions, approval and coverage. A deployment record cannot be replaced by a merge timestamp. An expired provider yields deterministic results or a request for a different approved route. Model suggestions use the same Settings preview and validation as a manual edit.

## Browser demonstrations

The [Mac-only teaching surface](APP_CONTROL_RESEARCH.md) is an optional adapter. The engineer explicitly attaches an allowed foreground tab, starts teaching and sees the current target and Stop. Ask what should vary, which result proves success and when to stop. Record selected semantic operations, typed parameter constraints, checkpoints and expected outcomes. Keep authentication entirely in the browser. Exclude cookies, tokens, login fields, screen recordings, raw DOM, arbitrary scripts and selectors from learning.

Distill a private [skill](SKILLS.md) with an immutable version, applicability, prerequisites, parameter schema, effect limits, capability needs, expected results, counterexamples, provenance and expiry. Compare a fresh case, an incompatible case and the previous version. Require owner review for reuse outside the original session. Rebind every invocation to the target task and fresh controls. Prefer an approved API when it provides equivalent evidence. Web and Studio may show instructions or invoke an authorized equivalent, with no desktop control.

An unexpected result, changed action, navigation, login, backgrounded tab or ambiguous target pauses playback. Revoke obsolete handles. After the engineer explains a useful difference, propose a private revision with an old/new comparison and verification cases. Keep the last valid version pinned. Suspend incompatible versions. No live site or operating-system control is enabled by this design.

## How learning spreads

**Personal data stays local.** Keep evidence, task history, drafts, learned preferences, demonstrations and model feedback separate. Personalization is optional and reversible. The user can inspect, dismiss, forget or explicitly adopt a suggestion. One person’s observations never change another person’s experience or any shared default.

| Level | How Rig finds a pattern | What can change |
| --- | --- | --- |
| Person | On device, group repeated successful outcomes by goal, capability relationships, constraints and exceptions. Deduplicate tasks and related changes. Treat corrections and reversions as counterexamples. | Suggest a private skill after repeated independent support. An explicit demonstration can start a draft immediately. A person chooses whether to use it. |
| Team | Compare private candidates locally with versioned, generalized procedures derived independently from approved shared schemas, playbooks and synthetic examples. Check semantic matches with typed constraints and negative cases. An engineer may explicitly endorse an exact catalog version. | Multiple eligible supporters make a proposal reviewable. A reviewer checks independent evidence and held-out cases. Publish only the reviewed guidance to the entitled team. |
| Organization | Match approved team procedures by common intent, preconditions and verified effects. Preserve incompatible team variants. Require independent support for the same generalized version and a separate wider review. | Recommend to the explicitly authorized audience within the organization. Wider applicability never grants broader source access. |

The [controlled catalog](../server/pattern-catalog.ts) preserves four existing identifiers and adds versioned sequences of two to four neutral steps. A shared curator can compose new candidates from approved shared material. If no safe common representation exists, leave the novel personal pattern local. Neither private traces nor their digests, vectors, literals, names, usage counts or transcripts enter shared discovery. Transmit only the reviewed catalog ID and revision, scope, consent decision and necessary authorization and receipt metadata. Matching endorsements establish support. Verifying frequency or success needs independent evidence. This approach deliberately misses some private innovations. Detecting entirely novel common behavior from private traces would require a separate privacy design.

Retain the [current defaults](ENGINEERING_LOOP.md#who-learns-what) as the starting policy. Three distinct tasks in 30 days can prompt a local suggestion. Three distinct eligible people can trigger team review. Two approved teams with disjoint sets of three supporters can trigger wider review. These are fixed thresholds today. Version any future policy changes. The current wider audience is one shared project. A true organization-wide catalog needs separately released cross-project knowledge and explicit audience authorization.

Bind each review to content, policy, supporting consent versions, reviewer authority and audience. Recheck at publication, retrieval and use. Withdrawal, membership change, stale issuer versions or reviewer loss invalidate unsupported approvals, queued steps and cached recommendations. Rejoining never revives old consent. Preserve separately authorized team work through offboarding. Local deletion and withdrawal are distinct controls. No promotion changes personal settings, provider ranking, access, execution or model weights. No training is required.

## Implementation sequence

The owner approved this design and sequence. The [execution board](ADAPTIVE_EXECUTION.md#delivery-board) records implementation and verification. The exit evidence below describes the full target. The agent chooses its steps independently at runtime. One integration lead owns shared contracts, tests, documentation and evidence at substantial batch boundaries.

| Order | Change | Exit evidence |
| --- | --- | --- |
| 1 · Goal runtime | Add versioned goals, typed evidence checks, planner proposals, budget ledger and recovery. Adapt [the read scheduler](../src/investigations.ts) and [work preparation](../src/engineering.ts). | An unfamiliar request can finish immediately, ask a clarifying question or change its plan after a new fact. A legacy journey still opens unchanged. |
| 2 · Context and knowledge | Add [source bindings, incremental maps, conversational search and graph access](PROJECT_KNOWLEDGE.md), with typed tool and model selection. | Reuse unchanged maps, update affected dependencies, explain three-hop paths and answer outside a project without leaking scope. |
| 3 · Intake and clients | Introduce normalized triggers alongside [the existing adapter](../src/incident-feed.ts). Replace kind dispatch in [intake](../src/incoming.ts), [read purposes](../src/read-ranking.ts) and [inbox hints](../src/rpc.ts) for new goals. | An unfamiliar event and a manual request can produce equivalent evidence under the same permissions. Duplicate deliveries do no work. An interruption leaves the original draft untouched. |
| 4 · Learning and review | Generalize [private templates](../src/guide-templates.ts) and [shared patterns](../server/team-patterns.ts) behind separate contracts. Integrate corrections, replay checks and revocation. | Demonstrations transfer to a new synthetic task. A changed UI stops playback. Shared guidance survives only while its independent approvals are valid. |

Keep [journey v1](../src/journey.ts) readable and resumable under its original rules. A person can branch a new goal from authorized evidence explicitly. Never reinterpret old approvals, merge drafts or silently migrate a staged run into active automation. Rollback disables new admissions, preserves records and reconciliation holds and keeps legacy readers usable.

## Proof before release

Freeze tools, budgets, allowed effects and independent outcome checks before testing. Keep PRD delivery, page triage and log search as benchmark inputs. Include a direct answer, unfamiliar task families, a multi-repository change, a new event source and cases where the correct result is to stop. Withhold some tasks, names and combinations until after the runtime is frozen.

- Remove all scenario examples, change work labels, rename providers and withhold a learned skill. The same evidence must still support the correct answer. A task with no matching procedure must be plannable. Inspect runtime prompts and dispatch for hidden scenario switches.
- Vary a single fact. Demand a relevant plan change, preservation of independent evidence, refusal of unsupported conclusions and early stopping when decisive evidence is already present.
- Interleave two clients, revoke a grant mid-read, interrupt a write after dispatch, restart, redeliver and attempt stale confirmation. Require zero unauthorized disclosures, duplicate effects, bypassed reviews or invented passes in the validation set.
- Compare manual, current staged and adaptive paths on equivalent inputs. Record independently verified outcomes, repeated-run consistency, supported claims, correct abstentions, needless calls, interventions, latency and cost. Require all mandatory deterministic cases to pass. Promote optional ranking or skill changes only with improved held-out outcomes and no loss on safety or required abstentions.

**Research basis.** [ReAct](https://arxiv.org/abs/2210.03629) motivates adapting to observations. [LLMCompiler](https://arxiv.org/abs/2312.04511) informs parallel scheduling. [Agent Workflow Memory](https://arxiv.org/abs/2409.07429) motivates selective reuse. [RouteLLM](https://arxiv.org/abs/2406.18665) motivates measuring routing tradeoffs. [InjecAgent](https://arxiv.org/abs/2403.02691) motivates hostile-content tests. [τ-bench](https://arxiv.org/abs/2406.12045) informs independent state checks across repeated runs. These are design inputs. Rig still needs its own measurements.

The [separate decisions](ROADMAP.md#separate-decisions) remain closed. This specification enables no production integration, agent execution, checkout writes, live browser automation, training, external publication or deployment.
