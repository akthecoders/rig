# Rig v1.3 execution plan

**20 December 2026 · Owner approved all five local and synthetic batches. The integrated candidate is in review.** The design combines [Study 05](UI_DESIGN.md#assistant-study-05) with direct project work, focused task windows and in-work documents. The following five batches group the product work into complete, demonstrable workflows. Only the integration lead runs checks and updates shared records.

**Definition of done.** An engineer must be able to complete the workflow through an installed client on a clean profile with their own explicitly entered inputs. Exercise the real persistence, permissions and recovery paths. Use synthetic data and controlled services in verification. Run the core path with the lab disabled. Report optional AI, voice, central service and source integrations separately. Hard-coded task IDs, prerecorded reports and offline study controls cannot satisfy a product requirement.

**Subsequent design approved · 20 December 2026.** The [adaptive agent execution plan](ADAPTIVE_EXECUTION.md) is a separate build proposal. The offline studies contribute no product verdict.

## Delivery board

| Batch | Demonstration required before acceptance | Status |
| --- | --- | --- |
| [1 · Daily workspace](#batch-1) | Open a project directly or through Assistant, work by voice or text, review a document and recover the exact draft. | In review |
| [2 · Engineering work](#batch-2) | Take an unfamiliar ticket through evidence, file edits, design, test plan and review. Interrupt it with an incident, then resume. | In review |
| [3 · Personal and team use](#batch-3) | Work across teams on the central service, learn a private preference, promote reviewed knowledge, transfer ownership and revoke a device. | In review |
| [4 · Mac assistance](#batch-4) | Use voice to locate and navigate Rig controls and a single attached fixture tab. Prove that Stop, context changes and denied targets end control. | In review |
| [5 · Integrated release candidate](#batch-5) | Install, upgrade, recover and replay the complete journey against one recorded build, then report remaining human and external dependencies. | In review |

The [architecture](ARCHITECTURE.md#adaptive-assistant-architecture) and [low-level decisions](LOW_LEVEL_DESIGN.md#integration-decisions-for-v13) precede batch 1. The [roadmap](ROADMAP.md#build-order-and-proof) groups capabilities by subject. This board determines execution order. Batch 2 needs batch 1's session and draft contracts. Batches 3 and 4 can develop independently once their shared contracts are stable. Integrate and verify them separately. Batch 5 evaluates the combined candidate. No v1.3 row receives credit from a prototype, a matching fixture string or the [27 of 31 historical results](ACCEPTANCE.md#synthetic-build--20-december-2026).

## Follow-up integration

The lead integrated [settings, engineering reviews, fixture teaching and private learning](ENGINEERING_LOOP.md) after the initial five batches. The [follow-up checks](ACCEPTANCE.md#engineering-work-and-private-learning) cover the revised clients, model routing, intake and the synthetic team service. Follow the consent rules for every new source. A shared recommendation never modifies an individual’s settings. The original delivery statuses and attended observations remain open.

## Candidate review

[Results and measurements](ACCEPTANCE.md#v13-integration-review) cover automated work on all five batches. Review remains open where a complete demonstration requires a person or a broader environment.

| Batch | Verified in the candidate | Remaining evidence or limit |
| --- | --- | --- |
| 1 | Dark Assistant, dedicated work, interrupted drafts, local voice pipeline, revisioned discussion and stale refusal | Physical voice exchange and accessibility observations |
| 2 | Unfamiliar ticket, three clients on one private file draft, interruption, exact diff, revised document and a local model spot check on a second ticket | Explicit snapshots and controlled transports only. No live checkout apply, autonomous generated tests or comparison of arbitrary engineering plans across models |
| 3 | Personal choice thresholds and deletion, browser board preview and confirmation, on-call transfer, promotion, correction and revocation | The follow-up added native controls and a Studio browser link. Physical sleep and reconnect evidence remains open |
| 4 | Foreground Documents navigation, two test windows, Stop, replaced targets and an offline WebKit attachment extended to three fixture pages | No live dictated navigation observation. General sites and external apps stay disabled |
| 5 | Installation, central TLS, offline packages, service load, migration and recovery, single integrated regression with targeted corrections | One initial load failure remains unexplained. Six attended observations and the broader platform matrix are outstanding |

## One integration owner

**The Codex lead is the sole owner of tests and documentation.** The lead owns test design and code, test data and expected results, builds, test execution, shared files, package changes, migrations, generated resources, evidence, README, design records, handoff and tracker. Use up to three additional Codex agents for independent product modules. Prefer GPT-6.2 Sol for implementation and a smaller model for bounded read-only review. Keep architecture, authority, integration and acceptance with the lead. Model availability can change.

1. Before dispatch, record the actual working tree, including untracked inputs, and preserve concurrent changes. The lead defines the operation names, types, failure behavior and file assignments. Shared integration files include `src/operations.ts`, `src/rpc.ts`, `src/workspace.ts`, `scripts/web.ts`, server schema, dependencies and lockfiles. The lead wires new modules into them.
2. Each assignment names one owner and a disjoint set of source files. If a shared edit is needed, send it to the lead in a message. Stop on an unexpected overlapping change. Never reset, discard, stash or overwrite another writer's work. A worktree alone cannot isolate a worker.
3. Implementation agents deliver source changes and a short chat handoff covering changed paths, interfaces, failure risks and suggested checks. They do not write or run tests, edit docs or fixtures, install dependencies, build bundles, start services, launch apps or touch the tracker. An independent reviewer may inspect a diff read-only. No concurrent writer joins a file until its owner has handed it back.
4. After the batch is integrated, the lead records one candidate revision or content manifest, runs the actual changed entry points and one combined set of relevant checks, and captures results together. A broken check gets a focused repair and a rerun of affected cases. Broaden the rerun only if the failure crosses a boundary or invalidates previous results. No repeated full suite per edit or per agent.
5. The lead makes one documentation update per substantial batch with status, evidence, scope, remaining gaps and next action. Update user-facing instructions only for changed behavior. Sync and verify the tracker once. Small fixes stay in the working notes until this update. Do not turn a skipped, blocked or unavailable check into a pass.

## Parallel assignments

| Batch | Lead integration work | Agent A | Agent B | Agent C |
| --- | --- | --- | --- | --- |
| 1 | Session snapshots, local persistence, scoped RPC, voice lifecycle and shared document bridge | Browser Assistant and workspace | SwiftUI workspace, windows and Companion | Studio navigation and text review |
| 2 | Source grants, read budgets, file authority, RPC, draft storage and review receipts | Planner, catalog and mappings | Evidence, caller analysis and generated proposals | Source editor and diff presentation |
| 3 | Organization boundaries, service schema, authorization, retention and reconnect | Team workflows in server modules | Local preferences and reminders | Team and preference views |
| 4 | Native entitlement rules, typed control registry and policy | Native Guide and navigation | Isolated WebKit adapter | Voice routing and Stop UI |
| 5 | Release assembly, all verification and the evidence report | Installer and recovery fixes | Packaging and portability fixes | Read-only review of candidate changes |

These are assignments by responsibility. For work spanning clients, hand the completed producer back to the lead and reassign the available slots to web, Mac and Studio consumers. The browser owner alone touches `ui/workspace/`, the Mac owner alone touches each assigned Swift file, and the Studio owner alone touches assigned terminal files. Separate native modules in batch 4 have named, disjoint files. The lead owns common editor resources and integration points throughout. A batch stays open until the client paths work. A backend-only handoff is insufficient.

## Batch 1

**Daily workspace, Assistant, voice and documents.** Start with a new local profile. Port the approved Adaptive default, Ambient and Command layouts into the installed graphical clients. Bind the orb, inbox, panels, briefings, task list and compact Companion to actual daemon state. Include a clear empty state, muted and reduced-motion alternatives, optional preferred project at launch and direct project navigation. Keep the fictional lab opt-in.

- Preserve the full incident chart, range, signals, investigation, update, checkpoint, documents, activity and source views. Keep Focus and side-by-side Ask Rig. Add independent Mac task windows and scoped browser workspaces. Studio provides the same task decisions and plain-text paths. A card opens the chosen existing task and session.
- Use the same intent path for text and reviewed local speech. Keep mic and playback visible and interruptible, with explicit hands-free opt-in on Mac and web. Studio must remain fully operable by text. Demonstrate a spoken request and audible reply on supported hardware, interruption, transcript correction and the voice-off path. No voice confirmation of consequential work.
- Inside a task, create an interactive design, save a revision, comment on selected text, reply, resolve, reopen and inspect a proposed change. Support manual drafting and an explicitly requested local AI draft. Preserve prior wording and human acceptance or rejection.

**Lead check.** Create two tasks with matching names in different projects and two sessions with different notes. Open by direct route, search, card and Companion. Keep a second Mac window on an incident. Move through Focus, a discussion and back without losing edits. Change the discussion from Studio and reject a stale suggestion on Mac. Restart and recover the chosen draft in the browser. Compare the installed views with [Study 05 and retained workflows](UI_DESIGN.md#from-assistant-to-focused-work). A recorded input or muted playback proves only that path.

## Batch 2

**Ticket to reviewed change, including a real interruption.** Replace the two fixed Relay routes with planning over approved synthetic MCP and direct services. Discover configured tools, resources, templates, prompts and skills. Explain source choice, availability, ranking and corrections. Handle schema changes, duplicate transports, dependency failures, late responses and cancellation. Keep optional inference local and manual planning usable. Distinguish read-only task delegation from executing generated code.

- Use a fresh, disposable repository and independent fictional tracker, Git, CI, directory, pager, release, metrics and log services. Resolve owners by username or email. Connect requirements, affected callers, tests, earlier decisions and failed attempts to exact source revisions. Separate merge, build, deployment, flag and customer exposure.
- Deliver [Files](FILE_WORKSPACE_RESEARCH.md) with a tree, searchable names, tabs, range selection, private multi-file edits, comparisons, conflicts and draft recovery. Offer structured edits and unified diffs in Studio. Keep file edits inert. Use a bundled, license-reviewed editor or the native text baseline. Accept explicitly supplied source snapshots independently of the lab. Require root containment and a separate scoped read grant before reading a live folder. No arbitrary repository scripts or plugins.
- Produce an editable RFC with alternatives and citations, an exact proposed diff, focused test plan, PR description and review summary. Explain missing evidence. In an incident, compare signals, identify the on-call engineer, separate hypotheses from verified facts and draft an unsent update. Reuse the reviewed finding on a second task. Invalidate it on source change.

**Lead check.** Withhold task IDs, file paths, service names, limits and expected answers from the planner until input. Vary the [contract mismatch example](CAPABILITIES.md#selection-and-explanation). Inspect a changed test file on all clients. Interrupt during the edit with an unrelated page, withhold logs, then restart. Verify independent drafts, exact bytes and an unchanged checkout. Move the base, withdraw a source and lose one save reply. Require explicit conflict handling, no stale approval and one committed save at most. Check manually and with a supported local model. Only a separately approved worker can execute generated tests or apply a change.

## Batch 3

**Personal continuity and a multi-team private service.** Use a disposable central server with test TLS, real requests and multiple authenticated synthetic devices. Start with the [Harbor organization](FEATURE_STATUS.md#what-the-rehearsals-establish) of four teams and twelve fictional engineers. Add a separate organization with colliding identifiers. Surface actual authorized tasks and ownership through installed clients. A label list or a replayed report cannot establish collaboration.

- Onboard an engineer, create a small project, assign team and individual work, rotate on-call duties and hand work to another team. Extract proposed knowledge with provenance. Have a reviewer promote a runbook and reusable procedure, correct a fact and revoke a source. Retain authorized history, ownership and audit evidence after offboarding.
- Implement [opt-in adaptation](ADAPTIVE_RESEARCH.md#learning-loop), personal panels, quiet periods, on-call priority and scheduled briefings from permitted local records. Distinguish a one-time choice from an approved project preference. Show the reason, scope, expiry, undo and deletion. No background provider requests or employee activity feed.
- Resolve shared permissions before discovery, ranking, summaries, counts, model input and delivery. Recheck after reconnect, role change and restoration. Keep independent private drafts local. A managed result is visible only on a client with a verified clearing and expiry path.

**Lead check.** One engineer prefers expanded evidence and another prefers compact views. Share an approved finding, never their preferences. Remove the first engineer mid-investigation with two devices, take one offline, then reconnect and rejoin under reduced grants. Verify no stale visibility or recovered permissions. Keep the unaffected colleague's work accessible. Show that closing a schedule stops reminders, deleting a preference removes its derivatives, and a restored backup cannot revive withdrawn material.

## Batch 4

**Mac-only guidance and controlled navigation.** Deliver [Guide and Act](APP_CONTROL_RESEARCH.md) as distinct modes. Guide explains or highlights a visible control. Act may invoke a registered navigation handler in the selected Rig window and verify the result. Voice uses the same permissions. Provide a persistent Stop button. No screen-wide capture, global input or assistant access to approval controls.

**Lead check.** First prove native navigation with two windows. Then exercise a separate ephemeral WebKit view against a controlled local site. Attach one tab, navigate to a known view and verify the intended selection. Replace a target, switch tabs, lose focus, revoke a grant and interrupt speech. Check a hostile page, redirects, subresources, popups and proxy failure against independent network observations. Require zero out-of-scope actions. If containment fails, leave that adapter disabled and report this batch incomplete. General websites and other apps remain outside the grant.

## Batch 5

**One integrated release rehearsal.** The lead freezes one candidate, records its inputs and supported platforms and runs the combined regression against disposable data. Review the [host safety warning](SECURITY.md#host-probe-warning) before any full suite or isolation command. Keep guest trials off. Use the [repository commands](../CONTRIBUTING.md) for type checking, Node, the Swift and WebKit bundle, browser, Studio, isolated Docker services, package and dependency verification. Include changed entry points and the complete journey once. Reuse applicable batch evidence and identify anything invalidated by later edits.

- Start with the one-command installer in local mode without a server, then connect to a test server in a separate profile. Cover invalid credentials, offline fallback, upgrade from a populated store, interrupted migration, restart, backup, independent whole-profile recovery and rollback. Verify retention, purge and stale restores. Report actual operating systems, architectures and download paths separately. No staged run counts as a fresh install.
- Exercise the [measurement targets](lld/VERIFICATION.md#measurement-and-exit) on the candidate. Aim for p95 under 50 ms for typing and 150 ms for cached switching, useful top-three results on at least 90% of answerable held-out cases and zero acknowledged local loss after restart. Record incorrect answers on unanswerable cases separately. Report actual recovery time, failed requests, skipped load and any proxy for screen rendering. Check free dependency terms, notices and platform exceptions before any distribution decision.
- Reconcile the [four open items](HANDOFF.md#start-here). DOC-2 covers interactive editing, ACCESS-1 covers managed data and revocation, OPERATE-1 covers adoption and recovery, and QA-1 covers the full journey. Preserve V05 and V10 as partial until their missing observations are recorded. Keep the earlier keyboard result. The six outstanding observations are uncoached timing with errors, VoiceOver, Reduce Motion, system composition, reopening the composed draft and OS restoration. Confirm sleep and accessibility conditions. Collect these together on a suitable build, separately from automated practice.

**Completion rule.** Record candidate identity, supported configuration, expected and actual results, observed artifact or log, responsible owner, failures and next action. Use Planned, In progress, In review, Blocked or Verified for each row. No unapproved effect, disclosure, stale acceptance, lost acknowledged draft or unsupported success can pass. A missing client, inaccessible hardware or unavailable observation stays visible. Report verified product workflows, synthetic integrations, human observations and separately gated work independently.

## Approval boundary

The owner authorized the five local and synthetic batches, including fixture-only Mac control, an in-app file draft editor and test-central collaboration. Approval permits moving between these batches without another routine sign-off. Stop an affected path on an authority conflict and continue independent work. Preserve all earlier work and leave the existing practice launcher untouched.

[Separate decisions](ROADMAP.md#separate-decisions) remain explicit. AGENT-1 covers worker execution, running generated code and applying checkout changes. MODEL-1 covers production inference, default embeddings and training. Employer systems, real accounts, external speech, general website control, shared document hosting, actual posting, deployment, signing for distribution and publication need their own scope. Keep those requirements visible as unverified until authorized and demonstrated. No test or prototype grants permission.

| Later decision | What it would take to finish |
| --- | --- |
| AGENT-1 | Establish independent containment and a human-approved immutable task. Run one bounded change and its checks in a disposable copy, inspect the exact diff, recover after interruption and verify rollback. Reconcile uncertain effects before doing anything else. |
| MODEL-1 | Compare an approved small model and any retrieval changes against the same unseen cases. Measure correct abstention, disclosure, latency, resource use and task success. Require a rollback path and separate consent for training. |
| Live integrations and shared content | Name each source, environment, audience and allowed operations. Start read-only with the same adapter contracts and independent source comparisons. Prove revocation, retention, deletion and safe handover before extending access. |
| External actions and distribution | Establish exact human approval, receipt lookup and recovery per destination. Resolve company-use terms, platform signing and release authority. Verify the intended installation package independently before publishing. |
