# Architecture review before a roadmap

**19 December 2026 • Architecture accepted by the owner.** This review records the baseline for the [LLD](LOW_LEVEL_DESIGN.md). The [delivery roadmap](ROADMAP.md) is a proposal for review. No implementation, dates or release were authorized.

## Recommendation

Use a local TypeScript daemon for project state, source access and approvals, with a terminal and a thin SwiftUI client. Provide one optional private service for team coordination, protected records and search. Keep models isolated from execution. Enable a complete path with synthetic services and no model subscription. See [component boundaries](ARCHITECTURE.md), [SDKs](SDK_REVIEW.md), [storage](RETRIEVAL.md) and [license exposure](DEPENDENCIES.md).

## Questions an engineer must be able to answer

| Journey | Authoritative evidence | What failure should look like | Proposed proof |
| --- | --- | --- | --- |
| Resume the correct task after an interruption | Device-owned checkpoint, checkout identity, accepted revision | Old evidence is historical. Preserve permitted drafts and require explicit relinking if the checkout changed. | Switch three tasks in one checkout, replace it, disconnect and reconnect. Record the first correct action and any lost draft. |
| Find a reviewer by name, handle, email or “me” | Current scoped directory, verified account links, review membership | Disambiguate only among visible people. A reused email transfers no assignments. | [Work cases](examples/work-scenario.json) through terminal, Mac and permitted API views. Change account mid-query. |
| Diagnose a blocked PR or hand it over | Reviewed base, mandatory suites, CI attempts, recipient grants | A green result on another revision leaves a gap. Remove restricted incident details from the preview. | Both CI revisions, two readers and a loss of access between preview and handover. |
| Discover an API and assess callers | Versioned contract and linked caller evidence | Ask for a decision on the size mismatch. Missing coverage leaves unknown callers. | [Media cases](examples/media-scenario.json) with an unrelated service, conflicting versions and duplicate routes. |
| Trace a release or find the responder | Exact artifact, target environment, deployment history, rotation and measured interval | Show staging correlation only. Production exposure and root cause remain unknown. | Query before and after rollback and when rotations overlap. |
| Improve future work without losing control | Versioned claims, corrections, access and independent outcomes | Withhold withdrawn facts and dependent skills, reject instructions embedded in data. | Revoke while a model is running. Roll back an index and restore a backup. Check hidden data and approvals again. |

## Accepted design resolutions

These supersede conflicting assumptions in the earlier v0.2 draft. They specify required behavior. The [acceptance log](ACCEPTANCE.md) records the implemented subset.

### Who controls a project?

A local project has a single device authority. Sharing creates an explicit binding to a server project. Once shared, the control plane owns accepted lifecycle, membership, archive, assignment, cancellation and action reservations. Require a project administrator for shared archive. Removing a local binding never archives the shared project. A reconnected client refreshes visibility, archive and policy state **before** submitting outbox entries. Preserve permitted private drafts for explicit resolution. Never recreate an archived project from an old device.

Use a [scoped identity](IDENTITY.md) for people, tools and bots. A source can authorize a projection across teams, such as a contract read, without conferring repository access. Each composite answer requires every applicable grant. Releasing a sanitized guide to a wider audience requires separate source permission, version, reviewer, redacted provenance, audience and withdrawal rules. A newly revoked reader loses access to affected views. A globally withdrawn input invalidates dependent publications pending review.

### What survives a disconnect?

Keep only user-owned drafts, local evidence and explicitly offline-safe projections in durable device storage. A resume view combines these with a transient online-only overlay. Restricted fields, links, summaries and vectors must stay out of SQLite, local search, outboxes, notifications, crash reports and backups. Never persist the combined view as a checkpoint. A user saving an excerpt, exporting to a client or sending a model request requires destination-specific permission. Rig cannot remove previously disclosed copies from someone else's system.

Before each protected use and final delivery, validate current access separately from source freshness. A missing answer to either check blocks a current assertion. When a source cannot validate new reads, omit protected material. A permitted historical value can retain its time label. Invalidate live views on known revocation, connection loss or expiry, and discard responses started under an old visibility revision. No claim of instantaneous detection across an unreachable source. The LLD must define a maximum display lifetime and how each connector detects missed changes. A connector unable to honor the required revocation window cannot supply that class of data.

### Who can spend an approval?

Keep preparation, review and dispatch separate. Release execution resources while a person reviews an immutable proposal. At dispatch reacquire exclusive authority for the canonical target across all project aliases. Recheck base, policy, identity, scope, artifact and lease. A shared change requires a live control-plane reservation that consumes the one-use approval and durably records the exact intent in one transaction. Local-only mode can prepare proposals. No disconnected shared mutation.

Only the broker can dispatch a reserved operation. Require target-enforced concurrency protection where freshness matters, such as a conditional update with [HTTP If-Match](https://www.rfc-editor.org/rfc/rfc9110.html#name-if-match). A local lock cannot prevent an external change. An unavailable precondition, unprovable target identity or missing isolation keeps that action disabled. Upstream effects can outlive a lost lease. There is no general atomic transaction between Rig and an external system.

If the receipt is lost, surface reconciliation in the inbox and block conflicting dispatch. After a restore, isolate old writers and establish a fresh server incarnation independent of restored rows. Invalidate old approvals, cursors and leases, including apparently unspent approvals. Reconcile the uncertainty window against independent durable evidence or upstream state before reopening affected targets. When that window cannot be bounded, keep all affected write paths closed. No automatic retry of a possibly applied change.

## Failure walkthrough for reviewers

1. A reviewer approves an artifact. A second project references the same repository. Its change lands before dispatch. The first review becomes stale. The first user sees a changed base without learning anything about the second project.
2. The next approved change reaches the provider, its receipt is lost and an older server snapshot is restored. A resumed worker cannot complete the old lease or reuse the approval. An operator must establish what actually happened and record the resolution.
3. Separately, a reader starts an incident handover and loses access while the model is drafting it. The late output is discarded. Reopening offline shows only permitted local information. Switching clients and requesting a cached citation yields no restricted data.

## Decisions by phase

| When | Decision | Proposed position and consequence |
| --- | --- | --- |
| Architecture | Primary audience and boundaries | Support solo local work and a separately enabled private team service. No corporate credentials, external sending or live connectors for development. |
| Architecture | Authority and offline access | Adopt the above conservative rules. A team wanting offline restricted content would require a separate threat model and an explicit revocation trade-off. |
| Architecture | Runtime and license intent | Confirm the [decision record](decisions/README.md), optional private inference and [source-available company-use policy](../COMMERCIAL.md). Keep release rights unresolved until legal review. |
| During LLD, before committing a roadmap | Scale and reliability | Agree on expected corpus, active users, hardware, latency, maximum authorization staleness, recovery time and tolerable data loss. Use the [stress matrix](AI_RESEARCH.md#how-to-test-the-recommendation) to frame tests. No capacity claims yet. |
| During LLD, before committing a roadmap | Operational proof | Specify identity linking and correction, checkout binding, conditional writes, receipt recovery, restore isolation, retention, client states and unsupported connectors. Attach reproducible acceptance cases and estimates. |
| Before release or live use | External rights and assurance | Confirm distribution terms, connector rights, training scope, independently reviewed isolation and disaster recovery. These require evidence from an authorized build. |

**Review outcome.** The architecture rows were accepted as design direction. [Verification](lld/VERIFICATION.md) maps critical journeys to failure cases. Confirm the remaining operational assumptions and the [scoped proposal](ROADMAP.md) before building.
