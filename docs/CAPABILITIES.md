# Choosing capabilities for a task

This design proposes how Rig can answer “What can help with this task, and why?” after [approved discovery](INTEGRATIONS.md). The [current pilot](ACCEPTANCE.md) uses fixed adapters. None of the operations or results in the investigation below are live.

## A capability and its providers

A capability describes a user goal, such as finding the release deployed to a service. A provider mapping identifies one way to meet that goal, such as a particular MCP tool or direct API operation. A [skill](SKILLS.md) can describe a procedure using several capabilities. The daemon decides which mappings are available at each step.

Keep a versioned mapping with enough information to explain and reproduce a choice.

| Field | Purpose |
| --- | --- |
| Stable capability ID and contract version | Define required inputs, outputs, units, side effects and explicit limits independently of the provider. |
| Source identity and provenance | Record the source registry or approved configuration, verified service identity, tenant, environment, adapter version, native operation ID and schema digest. Keep local paths private. |
| Translation | Map canonical arguments to native parameters and native results to typed evidence. Preserve original identifiers and source links. Declare unsupported fields and lossy conversions. |
| Scope and policy | Bind the mapping to permitted projects, services, accounts, data classes, required grants and approval rules. Keep secrets outside the catalog. |
| Review and freshness | Record who or what proposed the mapping, review status, last validation, expiry, superseding version and last known health. |

Match descriptions and schemas to propose a mapping for review. Require checked semantics before use. For example, a deployment timestamp, merge timestamp and issue closure timestamp describe different events. A tool called `get_release` might retrieve release notes without telling us what is running. [MCP tool annotations](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) are untrusted by default. A read-only hint alone cannot establish safety.

For the [Settings and Media fixtures](FIXTURES.md), work item `ENG-1428` requests a 5 MB upload. The [existing contract](../fixtures/mcp.ts) accepts PNG and JPEG up to 1 MiB at `POST /media/uploads`. Show the requirement and verified limit separately. Flag the mismatch before recommending reuse. Reading this contract needs no permission to upload a file.

## Selection and explanation

1. **Filter first.** Resolve the selected project, caller, target service, environment and intent. Remove inaccessible or unverified options before ranking or model input. Deny unknown access and exclude writes from a read-only request. Ask for a missing target when different answers are plausible.
2. **Group equivalent routes.** If MCP and a direct API address the same upstream operation with equivalent semantics, show one capability with distinct routes. Keep different tenants, permissions and data boundaries separate. Deduplicate evidence by upstream identity, object ID and revision. Two routes to one source count as one observation.
3. **Rank eligible options.** Prefer exact scope and contract fit, authoritative evidence, current validation and minimal data exposure. Use reliability, latency, cost and explicit user preferences to break ties. Preserve a stable order for equal candidates. If no route qualifies, identify the missing evidence without revealing restricted resources.
4. **Explain the choice.** Show the goal, chosen source, target, time window, fields requested, expected side effects and reasons for preferring it over visible alternatives. Keep the evidence links available for inspection. Selecting a route never executes it.
5. **Recheck at use.** Validate the current mapping version, project binding and permissions. A failed read can use an equivalent authorized route only within the original scope and request budget. Stop on access denial. Never switch providers to repeat an ambiguous write.

## Finding a review by email or handle

In the [work scenario](examples/work-scenario.json), “Which reviews are waiting on @sam?” needs directory resolution, a verified account link and the review list. Resolve the directory handle within North, match the confirmed forge account `g-7` and look up reviews requested from that account. Keep the caller's grants throughout. A different user with the same display name authored PR-71. If the directory cannot disambiguate, stop before issuing an account-specific request.

For “Is PR-71 ready?” skip directory search. Look up required checks and CI coverage for rev-B. The complete snapshot at 10:00 UTC lists only the passing unit run. The integration pass was on rev-A. Report a missing integration result for rev-B. If the snapshot is partial, say the result could not be verified. Tool ranking must prefer the source that can establish the needed fact.

## Example investigation

An engineer asks, “Why did uploads get slower after the release?” In the [synthetic scenario](examples/media-scenario.json), `a-owner` selects Media and staging. Rig proposes the following reads for the upload endpoint.

| Question | Proposed capability and route | Why this route |
| --- | --- | --- |
| What was reported? | `work.search` through the work tracker’s MCP server | Check for a visible Media incident. The scenario provides no matching report. |
| What was deployed? | `deployments.list` through a direct release API | Verify the artifact, environment and timestamp in `deploy-1`. |
| How did latency change? | `metrics.compare` through monitoring MCP | Compare `upload.p95` for the same service and environment over the two 15-minute windows in `metric-1`. |
| Can we identify a code change? | `source.compare` through a direct source control API | The build links `image-B` to `media-B`. A prior deployed revision and a diff are missing, so leave the comparison open. |

Normalize service aliases using reviewed bindings. Preserve the original metric name, percentile, unit and query window. Convert timestamps to UTC and seconds to milliseconds. Never substitute a mean for a percentile or a production metric for a missing staging metric.

An illustrative answer could read “Staging received `image-B` at 09:30 UTC on 1 December 2026 (`deploy-1`). Upload p95 rose from 110 ms in the preceding 15 minutes to 390 ms in the following 15 minutes (`metric-1`). The cause is unknown.” Link both records beside their claims. The [knowledge policy](KNOWLEDGE.md) governs whether observations can become reusable guidance.

## Changes and feedback

Refresh on catalog changes, expiry and reconnect. A changed schema, destination, scope or side effect suspends the affected mapping and invalidates dependent plans and approvals until reviewed. Preserve authorized historical evidence with its original version. If access is revoked, remove restricted content and derived search entries. Incomplete refreshes cannot establish that an operation was deleted.

Let engineers mark a recommendation useful, outdated or wrong for this project. Store the reason with the mapping version and project locally by default. A correction can trigger review. Success counts can inform reliability. Neither can expand permissions, turn a hypothesis into a fact or silently promote a personal preference to team policy. See [intelligence and retrieval](INTELLIGENCE.md).

## Failure checks for disposable fixtures

- Offer two similarly named services in different environments. With no environment selected, request clarification. Hidden candidates must leave no traces in suggestions or counts.
- Return the same deployment through two routes and two different revisions through one route. Count the first once and preserve the second pair. Flag contradictory timestamps.
- Supply a stale schema, a misleading read-only hint and an incompatible metric unit. Exclude each unsafe mapping and explain the missing evidence.
- Remove a grant after ranking, change a schema during review and simulate a timeout after dispatch. Verify fresh authorization, stale-plan rejection and no automatic retry of uncertain writes.
- Give an obsolete source high feedback scores. Verify that an authorized, current source still wins and that the explanation identifies why.
