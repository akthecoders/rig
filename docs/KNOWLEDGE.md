# Engineering knowledge and artifacts

The current [registry](../src/registry.ts) stores local observations after two explicitly allowed reads. Repeating an identical read deduplicates it. The pilot stores a source, value, verification label and observation time. The build adds versioned claim decisions, checkout generations, fictional observations with grant-bound links and [scoped retrieval](../src/lab/knowledge.ts). It does not yet infer intent, track all dependencies, publish guidance or prove delivery. This document specifies the target.

## From a work event to a supported answer

1. **Capture narrowly.** Create a knowledge namespace with a new project. Record typed events from approved Rig activity and connectors at meaningful transitions. Avoid blanket desktop monitoring. Keep raw input, notes, prompts and tool output local by default.
2. **Extract asynchronously.** Queue work by project, source event range and extractor version. Use stable upstream IDs and revisions for deduplication across transports. Prefer a parser for structured evidence. An optional model may propose short claims and exact citations from permitted excerpts. Bound retries and mark incomplete work visibly.
3. **Verify the actual proposition.** Retain conflicts and failed attempts. Link evidence to a claim with its applicable repository, component, revision, environment, time and limitations. Missing proof leaves the claim unknown.
4. **Review sharing separately.** The owner may keep a verified fact private. Sharing requires permitted fields, an authorized audience and eligible supporting sources. Broader guidance requires human review. A separately approved sanitized artifact can support readers who may not see raw sources.
5. **Retrieve minimally.** Check current organization, project, team and source access before indexing for a reader, comparing, aggregating or ranking. Recheck selected results before display or model use. Return concise facts, citations, scope and freshness. Hidden names, counts, IDs and scores must stay hidden.
6. **Revalidate.** Invalidate dependent records, summaries, skill versions, cached answers and search entries on known changes. Discard late responses and withhold material when current authorization cannot be proven. A missing notification is no proof of freshness. Follow the [access and offline rules](DESIGN_REVIEW.md).

Use explicit versioned relations between records and the [retrieval design](RETRIEVAL.md). Keep indexes rebuildable. Enable semantic retrieval only after a held-out comparison with identical access controls.

## Evidence is specific

| Evidence | Supported statement | Still unresolved |
| --- | --- | --- |
| Work item or request | A requirement was recorded at a particular revision | Feasibility or implementation |
| Contract read | A specific version declares constraints | Every deployment serves this version |
| Local Git HEAD | The selected checkout pointed to a commit at observation time | Merge, test results or rollout |
| Approved PR or decision record | A reviewer accepted an explicit rationale, subject to its stated scope | Unrecorded intent or universal applicability |
| CI run | Specified tests ran against a named revision and environment with a recorded result | Missing suites, other revisions and customer behavior |
| Verified merge event | A revision reached a particular ref | Build and deployment |
| Build, deployment and flag events | A linked artifact reached an environment with the indicated exposure policy | Actual customer use without separate evidence |
| Metric change near a release | A time correlation was observed | Root cause |
| Job marked complete | The scheduler accepted an outcome report | Any underlying effect without a receipt |

**Example.** A staging rollback withdraws the claim that a given artifact is running in staging. Retain the original merge and successful build in history. A later production question requires its own evidence. See [fixture expectations](FIXTURES.md).

## Separate evidence state from audience

- **Provisional → verified → superseded or withdrawn.** Record uncertainty, unresolved conflicts, stale checks and each review decision. Preserve prior versions where retention allows. Support corrections and challenges.
- **Personal → team → explicitly approved wider audience.** Treat audience changes as separate decisions. Limited collaboration on labeled proposals is possible. Exclude drafts from trusted default retrieval.
- **Team facts** require compatible scopes, current source access and independent support or a reviewed deterministic rule. Count one underlying PR once across webhook deliveries, issue summaries and repeated CI attempts.
- **Playbooks** require recurring independent cases, documented exceptions, validation and review by the accountable service owner or designated cross-team steward. The procedure grants no execution rights. See [skills](SKILLS.md).

## Artifact library

Artifacts have a stable ID and immutable version, purpose, owner, audience, applicable versions, evidence links, generation method, review status, update triggers and expiry. Show an exact revision diff before accepting an update. Preserve provenance across an export or handover.

| Engineer need | Candidate artifacts | Trigger for a fresh look |
| --- | --- | --- |
| Join a team | Project overview, onboarding guide, owner map, architecture diagram | Ownership, interface or service graph changes |
| Start work | Requirements brief, API catalog, compatible example, knowledge gaps | Ticket, contract or dependency revision |
| Explain a decision | Alternatives, confirmed rationale, exception, technical debt and removal condition | Superseding decision or expired workaround |
| Change a service | Impact report, affected consumer list, upgrade and rollback notes, test strategy | Base, dependency, validation or environment changes |
| Review or hand over | Exact change manifest, verification summary, blockers and pending decisions | Diff, permissions or checks change |
| Operate a service | Release record, incident timeline, verified resolution and failed approaches | New evidence, flag change, correction or rollback |
| Repeat work | Suggested checklist, team playbook, skill proposal | New counterexample or changed prerequisite |

Use [provenance concepts](https://www.w3.org/TR/prov-overview/) to distinguish sources, transformations and reviewers. Only permitted projections travel to a private server. Restricted shared knowledge has no persistent offline copy by default. Keep feedback on artifacts separate from [model training and policy changes](INTELLIGENCE.md).
