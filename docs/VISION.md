# What Rig is for

**Goal** — An engineer should be able to start, interrupt, resume, review and follow a change through rollout without reconstructing its history from scattered systems. Every consequential answer should be traceable to evidence the engineer may see.

Rig is intended to be a local-first, self-hostable engineering workspace. It connects tools, preserves decisions and makes project knowledge available to people and their chosen coding assistants. An individual should get value from a local registry and notes with no model, network or server. A team can eventually run a private service for shared records, coordination and optional inference.

This is the product direction agreed on 19 December 2026. See the [acceptance log](ACCEPTANCE.md) for verified behavior and the [plan](PLAN.md) for open work.

## Rig Assistant

Start with the engineer’s goal. Give Rig room to change the plan as facts change. Engineers can [search across permitted knowledge](PROJECT_KNOWLEDGE.md#ask-without-choosing-a-project) without opening a project, then attach relevant evidence to a selected task. Within a project, map repositories, folders and services to show how a proposed change could affect callers and dependencies. [The adaptive agent design](ADAPTIVE_AGENT.md) makes examples evaluation cases and keeps human control over consequences.

**Proposed extension.** Make Rig personal by remembering the engineer's place, explaining changes and learning [reviewable preferences](ADAPTIVE_RESEARCH.md) with permission. Keep the engineer's own patterns private. Give teams shared access to approved engineering knowledge through the central service. A colleague can inherit a decision and its evidence without inheriting the author's private working history.

Give engineers one place to coordinate work across permitted projects. They can talk naturally or use optional voice input, receive timely incident and engineering briefings, and ask Rig to divide a goal into tasks. Each proposed delegation must show its project, allowed actions, constraints and stop conditions. Parallel tasks keep separate evidence, drafts and progress. A new page must never change the target of an existing edit. Consequential actions require human approval for the exact proposed effect.

Keep persistent project memory in reviewed decisions, evidence and [interactive documents](DOCUMENT_REVIEW.md). Engineers should be able to explore a design, discuss a selected passage, ask for a proposed revision and verify what changed before accepting it. A comment is a discussion. It gives no authority to run a command, change code or send an update.

## A day with Rig

**Start with a goal.** Describe a change, request an incident briefing or ask to resume work. The [assistant home](UI_DESIGN.md#assistant-home) should show the relevant project, evidence and next step. Name collisions need an explicit choice. Engineers can always go directly to a work item. Optional speech would offer an editable input method under the same permissions as typing.

**Build a feature.** Start with a goal and acceptance criteria. Explore the proposed behavior, inspect the affected code, test failure cases and record what remains unverified. Make a design document from the change, preserve alternatives and revisit the decision as the proposal changes. The [interface study](UI_DESIGN.md) illustrates this with webhook retries.

**Triage a page.** Bring together service ownership, release timing, metrics and sampled logs in one investigation. Keep impact, hypotheses and confirmed facts distinct. Draft an update without accidentally acknowledging a page or sending a message. Return to the original edit when the interruption ends.

**Pick up interrupted work.** Open a feature, a production investigation and a review in the same repository. Each has its own objective, checkpoint, failed approaches and next action. After a meeting, open the feature. See the last verified result and what changed since then, including a revised requirement or a test that now refers to an older commit. A missing checkout still allows history review.

**Find a person or a responsibility.** Ask “What needs my review?”, find a colleague by [email or username](IDENTITY.md), or look up the team that owns checkout and the person currently on call. Two engineers can share a name and a bot can create a build. Show the source of each relationship. Preserve attribution across renames and restrict every answer to the caller's access.

**Decide before coding.** An engineer wants to change a shared API. Find existing callers, tests, owner, applicable contract and previous rationale. In one [example](examples/media-scenario.json), Settings requests a 5 MB photo while Media accepts 1 MiB. Surface the conflict before someone codes against an outdated example.

**Understand a proposed change.** Show affected callers and owners, including behavioral differences such as a changed limit with the same JSON shape. Label incomplete coverage. Prepare a review brief covering intent, the exact diff, changes since the last review, test attempts for this revision, remaining risks and the human decision needed.

**Know what shipped.** Distinguish a merge, a built artifact, a successful deployment, a feature flag and exposure to customers. If latency rises, align authorized telemetry with releases, dependencies, known incidents and hypotheses already ruled out. Record a correlation separately from a confirmed cause. A rollback changes the answer about rollout, while the original merge remains historical fact.

**Leave something useful.** An engineer can hand over a reviewed summary, an unresolved question or a debugging guide. Repeated successful Settings changes may justify a reusable checklist with exceptions. A service owner reviews the proposed guidance before anyone else relies on it.

The [fictional organization](FIXTURES.md) makes these experiences testable without company access.

## Product commitments

- Keep the engineer in control. A directory suggests a project. Only an explicit project and authorized checkout can target work. A view switch never redirects a running job.
- Support existing tools. Ingest approved MCP servers, direct APIs and local adapters. Expose the same permitted context through the terminal, native Mac app and eventually a read-only Rig MCP interface.
- Keep project state portable across models and sessions. A provider conversation is optional. A task, decision, artifact or checkpoint has an identity of its own.
- Show why an answer is useful, where it came from, when it was verified and what could invalidate it. State uncertainty and contradictions.
- Learn from verified outcomes, corrections and counterexamples. Make suggestions inspectable, reversible and independent of execution authority.
- Preserve each organization's control over its data. Default to local storage, explicit sharing and no cross-organization training. Avoid employee monitoring and individual productivity scoring.
- Prefer a small number of useful actions. The cross-project inbox should surface blockers, reviews, stale decisions and failures that require attention. Let engineers control interruptions.

## How to judge usefulness

These are proposed evaluation criteria. No performance or productivity result is implied. Use matched fictional tasks, counterbalance order and report correctness alongside timing, hardware, dataset size and model version.

| Question | Measure and proposed target |
| --- | --- |
| Can an engineer resume correctly? | Compare notes alone with checkpoints plus changes. Aim for the first correct next action within 30 seconds. Count stale assumptions and lost drafts. |
| Does discovery avoid rework? | Compare ordinary repository and PR search with Rig. Aim for an applicable implementation in the first three results on at least 90% of answerable cases. Score no-match cases separately. |
| Does review improve? | Compare time to identify missing tests, impacted callers and the actual decision. Count missed risks and false reassurance. |
| Is it responsive? | Measure cached switch p95 below 150 ms and key-to-paint p95 below 50 ms with two streams on a fixed machine. Report model and connector latency separately. |
| Can it be trusted? | Any unauthorized disclosure, stale approval accepted, automatically repeated ambiguous write or unsupported rollout claim fails its controlled case. |

Measure value with [research-informed comparisons](RESEARCH.md). Time spent understanding a system can be productive. Optimizing for fewer seconds, more AI calls or more generated code alone would reward the wrong behavior.
