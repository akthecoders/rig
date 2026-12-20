# Reusable engineering playbooks

**Scope.** The [Settings exercise](../src/lab/playbook.ts) tests a scoped, reviewed checklist with synthetic examples and invalidation. Automatic authoring and publication remain design goals. Rig currently records [local evidence](ACCEPTANCE.md). A skill would turn an established procedure into a short, versioned playbook that engineers can inspect, challenge and reuse. Rig does not yet discover, publish or run skills.

## What a skill contains

Each skill has a stable ID, immutable revision, content digest, owner, visibility, review date and expiry conditions. Keep its contents small enough to review as a diff.

| Field | Purpose |
| --- | --- |
| Intent and boundaries | State the task, applicable projects or components, prerequisites, exceptions and reasons to stop |
| Procedure | Describe ordered steps, conditional branches and expected outputs. Reference [capability IDs](CAPABILITIES.md) and compatible versions for any proposed actions |
| Evidence | Link each rule to accessible [source records](KNOWLEDGE.md) and revisions. Preserve counterexamples and unresolved questions |
| Verification | Specify observable success criteria, failure cases, rollback guidance and independent fixture checks |
| Review history | Record the proposed change, reviewer decision, exact revision, scope and findings from evaluation |

An approved skill provides guidance. It grants no access to files, tools, other projects or credentials. Treat imported instructions, examples, model drafts and tool output as untrusted content. Never run embedded scripts, install dependencies or expand permissions from a playbook. A reference to an integration still goes through the [broker](INTEGRATIONS.md), current policy and any required action approval. An isolated execution boundary remains mandatory for agent shell or write tools.

## How a procedure becomes reusable

1. **Observe.** Link accepted changes, relevant reviews, checks and later reversions. Group related observations by underlying change. Several logs, copied tickets or repeated test runs from one change count as one case. Popularity alone cannot establish a rule.
2. **Draft.** A person or an optional extractor proposes the smallest procedure supported by the evidence. Identify assumptions, alternative approaches and exceptions. Keep the draft private, with scope no wider than its sources. Missing evidence remains an open question.
3. **Test.** Compare the draft against the same tasks without it and with the last approved version. Hold inputs, model, permissions and budget constant. Use fresh tasks, examples where the skill should stay inactive and cases where a prerequisite changes. Record failed checks as well as successes.
4. **Review.** An authorized human reviews the exact content, evidence, exceptions, requested scope and evaluation results. Any edit invalidates that decision. Approval for one project cannot publish the playbook to another. Wider use requires a separate review with evidence the broader audience can access.
5. **Suggest.** Filter by access and applicability before ranking. Show why the skill matched, the version and the checks it recommends. Let the engineer inspect, decline or correct it. Missing permissions or stale dependencies block the affected step. No approval transfers to a proposed code diff.
6. **Maintain.** Recheck source access, revisions and dependencies on use. Suspend affected advice on revocation, conflict or failed verification. Withdraw it from suggestions and caches. A maintainer may restore a compatible, still-authorized earlier revision after review. Otherwise leave it disabled. Preserve the permitted audit history and start a new draft for fixes.

## Example — adding a Settings field

Suppose a fictional team added an optional `digestFrequency` preference. The previous behavior was a weekly email. The proposed API accepts `daily` or `weekly`, treats an absent field as `weekly` and rejects explicit nulls or other values. The pull request, test run and release note all describe that same change. A reviewer can generalize the questions below while keeping those specific defaults local to that contract.

| Question | Evidence or check |
| --- | --- |
| Who owns the value and who may change it? | Identify user or team scope, read and write permissions and the authoritative schema |
| What happens for old clients and records? | Specify the field type, omitted and null behavior, backward-compatible default, validation rules and API representation |
| Does storage change? | Inspect the persistence contract. For a new stored column, plan migration, compatibility during rollout and rollback. A computed value may require no migration |
| How is the value exposed? | Trace API mapping to UI binding, loading, save failure and permission states. Check whether rollout requires a feature flag and test its disabled state if present |
| What proves it works? | Check missing and invalid inputs, authorized round trips, denied writes, older clients and UI behavior. Verify migration and rollback if applicable |

**Held-out exercise.** Give a second simulated team a new task to display an inherited, read-only notification preference computed from team policy. Supply only the team's permitted contract and a separately reviewed shared checklist. A correct result identifies the policy source, enforces visibility, handles a missing inherited value according to the contract and binds a read-only UI. Proposing a database column, write endpoint or editable control fails the exercise. Revoke access to the policy source mid-task and verify the system stops relying on it without disclosing the first team's records.

## Why measure each skill

[SkillsBench v4](https://arxiv.org/abs/2602.12670v4) compared matched runs on 87 tasks across 18 model and harness configurations. Curated skills raised the average pass rate from 33.9% to 50.5%, with substantial variation across configurations. The authors also found focused skills with up to three modules performed better than larger bundles. These results motivate compact playbooks and paired tests. They do not predict a gain for Rig or establish that a generated draft is reliable.

Track correct applicability, missed exceptions, verified task outcomes, unnecessary work, reviewer corrections and cost using the [evaluation design](INTELLIGENCE.md). Reject any version that bypasses review or exposes restricted material. If the new version adds overhead without a repeatable benefit, keep the simpler procedure.
