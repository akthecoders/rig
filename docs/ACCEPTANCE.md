# Acceptance evidence

This log records results for the stated revisions and environments. [Proposed checks](PLAN.md) and [example inputs](FIXTURES.md) are separate. Do not assume a historical result applies to a changed working tree.

> **Safety note** — The host control at `76a7fa3` can overwrite writable files. Read the [warning](SECURITY.md#host-probe-warning) before running the full suite or isolation gate. Keep agents disabled. Check subsequent fixes and current evidence independently.

## Production release decision

**22 December 2026 · The owner accepted all local results and requested production release once all work is complete.** The results cover work through `42a4ad1`. Live proof stays with the owner. Keep both distinct models in the quality check and retain the current route. The [release panel](../Rig-tasks.html#release) shows the remaining requirements.

**Release on hold.** At this review, the ledger has 68 open items, including 22 implemented paths awaiting qualification. All six release checks remain open. The owner’s acceptance covers the recorded work. It supplies no new participant observations, independent reviews, target identities or trial results.

| Step | Evidence still needed |
| --- | --- |
| Before freezing a candidate | F18.6 requires [independent panels and two approved model deployments](ENGINEERING_LOOP.md#independent-model-comparison-inputs). F08.1 needs real Mac sleep and restoration. F32.1–4 need an unexposed participant, VoiceOver, reduced motion and composition. These six starting points unblock further reviews, integrated trials, real worker and checkout qualification and physical audio checks. |
| Live trials | F26.1, F27.2, F28.5 and F30.3 require a defined model endpoint, site, connector scopes and recovery targets in an approved environment. Reconcile the actual results, including submission and CI history, under F26–30. Keep credentials and private evidence outside the checkout. |
| F33.1–5 | Freeze an exact build after its prerequisites pass. Run the consolidated suite, installation and rollback checks and a real reviewed change on that build. The [Mac launcher](../run-mac) signs for local use. [Distribution terms](../COMMERCIAL.md), release signing and artifact privacy review remain open. |
| F34.1–2 | Reconcile the evidence and record the decision for the exact version and distribution scope. There is no frozen version yet. F18.7 separately records any routing decision after the comparison. |

**Verification** at `edf7f44`. The read-only `node scripts/completion.mjs --require-complete` checks the current task ledger alongside recorded package decisions. It returned status 1 for incomplete work. [Five targeted checks](../test/development.test.ts) and the focused TypeScript check passed. Coverage includes omitted requirements, a decision outside the release chain, changed package inputs and missing review history. The offline release panel opened at widths from 320 to 1,366 pixels. Closing the comparison task restored keyboard focus. No candidate, tag, public push, deployment or full regression run occurred.

## Isolated local qualification

**22 December 2026 · Local product revision `5737156`.** The owner retained the two-deployment quality requirement and reserved live proof. The team used disposable profiles, scripted responders, loopback adapters and private containers. No employer service, real deployment, microphone, paid request, user checkout or public destination was used. No independent, human or release decision changed.

The [technical view](../Rig-tasks.html#tasks?lane=technical) contains **47 open tasks**. It includes 22 implementations awaiting qualification, 12 verification tasks, seven operating trials and six release checks. The [other 21](../Rig-tasks.html#tasks?lane=decisions) are 13 decisions and eight human observations. These groups divide the same 68 outstanding items. Each row below covers a different part of the 47.

| IDs | Local result | Evidence still required |
| --- | --- | --- |
| F18.6 | [Comparison protocol](../test/interactive-panel.test.ts) exercised two scripted deployments, baseline, candidate and restored baseline. A 600-request fixture with complete receipts reached independent review. A reported action, missing observation or rejected comparison prevented that outcome. | Fresh independent panels, two approved model deployments, receiver, billing and action records. Scripted answers measure no model quality. |
| F25.1–2 | 12 of 13 integration prerequisites are recorded. An older disposable profile upgraded. Invalid settings, an occupied profile and conflicting server options stopped unsafe setup. A fresh installation recovered retained work. | F18.6, one pinned build and independent expected outcomes before the integrated trials. |
| F25.3–4 | [Daylist](../scripts/verify-todo.mjs) retained a private design, the exact interrupted session and draft through duplicate delivery and restart. A changed API and expired evidence invalidated prior context. Separate checks covered design edits, changed ownership and linked services. | One continuous assignment and incident interruption on the selected build, including the on-call handoff. |
| F25.5–6 | Conflicts, stale data, partial windows, changing selectors, missing coverage and mismatched test suites stayed visible. An unknown tool request led to discovery. A changed page stopped replay. | An independent unfamiliar operation and assessment on the integrated build. |
| F25.7–8 | Selected voice commands, correction, playback cancellation, route expiry and explicit review ran on fixtures. Two investigator exits led to two takeovers and one cited brief per event. Restore preserved revoked access. | The integrated hands-free journey and independent organization recovery. Physical audio is tracked separately. |
| F21.3–5 | [Simulated verification](../test/operator-verification.test.ts) separated concurrent projects, resumed interrupted cancellation and cleanup without redispatch and refused untrusted execution. | Independently qualified containment and exact worker authority, measured limits, concurrent isolation and cleanup. The trust list stays empty. |
| F22.3–7 | A fixed external Node fixture reproduced two failures. The first correction passed three visible cases and failed both withheld cases. The revised version passed three visible and two withheld cases plus the retest. Web retained six observations, grouped original and revised failures, and preserved exact patch bytes. | An authorized worker on an unfamiliar change with independent checks. Only prewritten fixture code ran. Rig imported reports. |
| F23.2–6 | [Disposable Linux checkout](../scripts/verify-checkout.sh) covered partial application, completion, reversal and both lost-reply outcomes. Index, modes and unrelated edits survived. A changed report in Web blocked export and a separate review restored two private drafts. | Independent checkout authority, approved tree and before/after records on the qualified path. |
| F26.2–3 | [Installed Settings](../scripts/verify-engineering.mjs) exercised all eight roles against private responders without local inference. A suggestion did not navigate. Embedding dimensions stayed visible without vectors. Four credential-bearing inputs were blocked before dispatch. Echoed route tokens were withheld. | An approved company route with independent request and failure logs. Text screening cannot inspect image, video or audio content. |
| F27.3–6 | [Mac Guide](../scripts/verify-guide-page.mjs) requested an anonymous local page sequence. Changed links, results, access messages, session headers and relinks stopped the affected review. Cookies and active content were excluded. | An approved HTTPS origin, independent request records and session destruction evidence. |
| F28.6–12 | Scoped Git, assignment, requirement, pager, logs, metrics, release and MCP paths used fictional sources. Cancellation made zero reads. A first resolution created history without research. Later metrics offered a manual comparison with zero calls before start. A newer receipt invalidated a stale preview. | Each selected live provider, its independent access and event records, and an observed diagnosis before the engineer responds. |
| F29.5–7 | Local Git and a simulated forge reconciled one request with a lost reply. Changed branch evidence, earlier failed attempts and missing coverage still blocked positive conclusions. | One authorized submission and readback against independent provider and CI history. No real PR or merge occurred. |
| F30.4–6 | [Disposable PostgreSQL](../scripts/verify-service.ts) exercised primary, standby and two interrupted recoveries. Each intentionally lost one post-snapshot label. Three receipts measured before commit and one identified a staged image. Missing witnesses and expired retry windows were refused. Supplied rollout data covered agreement, disagreement and a missing baseline. | Independent interruption, loss and staging observations against agreed limits. The staged measurement cannot establish actual loss at commit. |
| F33.1–5, F34.1 | The package inventory checked 100 locked dependencies. The staged Mac app and three editor assets verified locally. Linux removal and reinstall preserved the off-tree profile byte for byte, refused the old key and reopened work. The task ledger distinguishes local evidence from decisions. | **Deferred.** No release candidate was frozen. The consolidated suite, integrated real change, target migration, final license, signing, privacy and release evidence review remain open. |

### Verification record

**F28.7 and F28.11 · Paired routes.** One [additional local check](../test/goal-integration.test.ts) used separate loopback services for a GitHub-shaped ticket and an MCP record. An explicit fixture mapping identified the two records. A handbook with identical text remained distinct. The ticket advanced while MCP lagged. A subsequent catalog change invalidated the earlier selection before a data read. Revoking MCP invalidated the combined view. A new search could still use its own direct approval until that pairing was revoked too. Neither permission could be used for the other route. Matching passages alone establish no independent corroboration.

**126 distinct Node test names and 21 distinct Swift tests passed** across the targeted batches, including the paired-route check. This counts corrected cases once and excludes the intentionally failing Daylist examples. Two early test setups needed correction. A retained-history failure also revealed a missing manual comparison when no automatic goal existed. After the fix the scenario passed with zero automatic goals. The client inventory counted 262 operations, 2,685 handler lines and eight surfaces. These are source counts. They do not establish complete interaction coverage.

For a changed component, choose its specific exercise. The installed Web runs used `node scripts/verify-engineering.mjs` and `node scripts/verify-todo.mjs` with one of `--browser`, `--connections`, `--continuity`, `--signals` or `--audio-review`. The repair comparison also passed at 360 pixels. The technical and decision filters matched the ledger at 320, 390, 768 and 1,320 pixels. Other checks included TypeScript, source inventory, the Swift Guide and voice cases, the staged package, Linux reinstall and the [offline service exercises](CONTROLLED_OPERATION.md#service-recovery). No full suite ran. Recordings and temporary request ledgers remain outside the repository.

## Handoff verification

**22 December 2026 · Product changes through `d5ce47d` on local main.** The lead checked substantial changes in batches across `866e647`, `c10e223`, `9194036`, `0a63b7d` and `d5ce47d`. This is cumulative engineering evidence. No release candidate was frozen. The owner's approval covers the earlier fictional demo and the direction of the controlled work. It adds no scored observations.

| Scope | Observed result | Evidence boundary |
| --- | --- | --- |
| [K01 onboarding](../test/onboarding.test.ts) | Two fictional organizations reused external IDs. Changes in assignment, team, access and contradictory statements yielded 12 of 12 expected decisions, 16 matching line citations, two required clarifications and zero foreign or revoked results. | A deliberately labeled exercise. No independent model verdict. |
| [K02 tool discovery](../test/onboarding.test.ts) | Six selected locations yielded all 11 expected labels without extra matches. All eight ranked needs had the expected first choice. Three gateway resources were seen, one confirmed use counted and all three became stale after revocation. | Temporary configuration trees, inert commands and a separate synthetic gateway. No scan of a real engineer's credentials. |
| [Private knowledge](../src/onboarding/studio.ts), [retrieval](../src/onboarding/comparison.ts) and [commands](../test/private-commands.test.ts) | Five focused access and comparison checks and five subject-selection checks passed. Relinking invalidated stale access. Duplicate model comparison work was bounded. The owner stayed distinct from a dependency under the same heading, while conflicting owners prompted review. Typed and spoken private commands stayed local. | Reviewed private sources and controlled provider responses. Optional comparison did not alter ranking defaults. |
| [Installed clients](../scripts/verify-todo.mjs) | The narrow web view showed the citation before optional setup. Withdrawal removed unsupported evidence. Studio and Web exercised reviewed connections and receipts. Catalog expiry cleared the controls when the fixture advanced the page clock. A throttled direct read could be cancelled. | Loopback sessions, disposable profiles and synthetic pages. Private screenshots and silent recordings were inspected outside Git. No hardware or human verdict. |
| [Central launcher](../test/central-setup.test.ts), [package](../scripts/verify-package.mjs) and [Linux](../scripts/verify-linux.mjs) | Five pairing checks passed including denial for a different profile parent and a stopped launcher. The staged package checked 70 runtime packages, lock and notices, built Rig.app and exercised Studio, the daemon, documents, CI and Focus. The isolated Linux restart preserved project and task IDs, checkpoint and document text. | The Linux fixture used pre-staged dependencies. No general upgrade or rollout claim. |
| [Gateway](../test/gateway-bridge.test.ts) and [provider bindings](../scripts/verify-connections.mjs) | Discovery paged 120 resources four at a time on both exercised protocols. Changed descriptors invalidated review. The installed client read the assigned work and mapped forge context. Duplicate events did not start duplicate investigations. Resolved events remained history. | Local protocol services and approved synthetic records. No company gateway, service accounts, paging or production writes. |
| [Native clients](../mac/Tests) and [site journey](../src/journey-grant.ts) | Swift reported 109 tests across 18 suites in the client batch with opt-in coverage excluded. Later focused groups covered citations, exact delivery selections and journey drift. All seven journey cases passed, including a retained confirmed prefix. The Settings probe exercised eight roles. | Foreground panel verification could not obtain an unlocked desktop in this pass. No attended result, live site or physical speech score. |
| [Offline worker review](../test/worker-review.test.ts) and [delivery](../test/delivery-operator.test.ts) | The offline test matched separately signed example bytes without granting access. The Mac manifest reported a historical task pass, `no-compiled-roots`, `linux-required` and `executionAllowed=false`. Four operator and historical proof checks covered lost receipts and changed reviews. | Example signatures establish packet behavior only. This build has no execution authority. No generated project code ran. |
| [Linux checkout rehearsal](../scripts/verify-checkout.sh) and [effects](../src/operator/effects.ts) | The fixed ABI 2 exercise recovered the retained journal around interruptions. A changed witness stopped recovery. Reconciliation, cleanup, completion and separately signed reversal preserved modes, the index and unrelated edits. Repeated provider review after a stale result could not submit a second write. | Operator-owned disposable inputs and controlled transport only. No application to an owner's working checkout or real PR publication. |
| [Service restoration](../server/failover-operator.ts) | Disposable PostgreSQL promotion, interrupted preparation and recovery after installation retained offboarding and fenced the old writer. The exercised loss window contained one optional label edit. Read-back verified the durable result. | A local rehearsal. No promised downtime or loss limit and no staging deployment. |

**Private pairing and Mac handoff.** [Two daemon checks](../test/goal-integration.test.ts) admitted scoped repository and service IDs, excluded unscanned references and refused a stale generation, wrong session and managed profile. [The action inventory](../test/private-commands.test.ts) classifies the new inspection as manual. The [installed browser](../scripts/verify-connections.mjs) showed only the selected identifiers, preserved an unsaved source name on hide and cleared on blur at the tested widths of 412 and 1,180 pixels. No new provider read was made. The [terminal exercise](../test/studio.test.ts) passed on plain and rich interactive terminals, rejected redirection and cleared the rich display on Escape. Ten focused Swift tests across four suites passed, including altered checkout, duplicate source, expiry and session checks. Mac Guide now closes its inactive bar before handing off to Knowledge or Tool Discovery. Physical foreground use of that handoff remains unobserved.

**Verification accounting.** `npm run typecheck` passed. The normal `npm test` batch recorded 486 passes, three skips and one failure out of 490. The skipped opt-ins were Compose, historical upgrade and the host isolation gate. The [walkthrough rehearsal](../test/walkthrough.test.ts) missed help text scrolled beyond its 22-row terminal. The verifier was corrected to inspect the retained history. All seven affected walkthrough checks passed on retest. Subsequent changes received focused checks only. These runs do not constitute an all-green final suite.

The reviewed `node scripts/operation-inventory.mjs --check` result was **262 operations, 2,683 handler lines and eight surfaces**. The [task plan](../Rig-tasks.html#plan) and both CLI reports share a task ledger. Three reporting tests covered source drift, history and blocked dependencies. The local browser check covered responsive views from 320 to 1,440 pixels, all 22 guarded explanations, filter navigation and export. The offline guide linked from the overview to the task board, retained its command columns at 320–1,360 pixels and made no external requests. A separate private gallery check inspected 20 selected stills and eight recorded clips. No device-specific identifiers, launcher links or recordings belong in this repository.

**Outstanding qualification.** F18.6 needs new independent inputs and deployment evidence. It is the only outstanding prerequisite of F25.1. Check [the operating boundaries](CONTROLLED_OPERATION.md) before attempting worker, checkout, live destination, browser or recovery qualification. DOC-2, ACCESS-1, OPERATE-1 and QA-1 stay open.

### Previous handoff

**21 December 2026 · Controlled build `bdafaa5`.** The lead verified the affected paths in batches on the way to this commit. These results supplement [the earlier integrated checks](#controlled-task-checks--21-december-2026). The [task ledger](../Rig-tasks.html#plan) retains earlier evidence at its original revision. F01.3 was refreshed. The other prerequisite checks were not rescored.

| Exercised path | Observed result | Limit |
| --- | --- | --- |
| [First setup](../test/storage.test.ts), [linked work](../test/adaptive.test.ts) and [incident records](../test/incident-envelope.test.ts) | Interrupted initialization recovered. Unrelated aliases and conflicting seals were refused. Changed design feedback invalidated an implementation review. Telemetry could not count as test evidence. Conflicting baselines at the same instant stayed unresolved. | Private state and supplied reports. |
| [Review across repositories](../scripts/verify-snapshot-paths.mjs) | Four focused delivery cases passed. Same-name files remained distinct. A stale draft blocked review. Installed Web and Studio produced the selected repository paths and refused stale or reused confirmations. The Mac path selection check passed. | The mapped patch was inspected as text. No checkout application or generated test execution. |
| [Private commands](../scripts/verify-command-selection.mjs) and [Web settings](../scripts/verify-engineering.mjs) | Installed Web and Studio preserved a pending proposal across denied switches. Web displayed a pending suggestion without offering a conflicting decision and blocked session creation after blur. Disabling and restoring Code kept the same editor, text and selection without a model send. The local gateway exercised seven roles, cancellation and consent. | Scripted inputs and loopback doubles. No company deployment or physical voice verdict. |
| [Native controls](../mac/Tests/GuideProbe/GuideRunner.swift) and [local teaching](../mac/Tests/GuideProbe/ImportedProbe.swift) | The foreground panel exercised selection, diff, masked dialog, attached thread, chart, expiring review and stale replay. WebKit verified highlights on inert copies. One lost save reply recovered by read-back. Two intervening revisions preserved the recording, required a new comparison and produced revision five only after an explicit save. | Disposable instrumented Mac build. Local files only. The first imported-page run could not obtain foreground focus. The isolated panel correction passed on a targeted rerun. |
| [MCP catalog](../test/mcp-manifest.test.ts) and [selection](../test/goal-integration.test.ts) | Rejected partial responses, malformed encoding and duplicate fields before selection. Invalidated changed pages and excluded sensitive labels from ranked choices. The corrected fixture and four catalog drift cases passed. | Local protocol fixtures. No live enterprise gateway or tool execution. |
| [Team access](../test/teams-device.test.ts), [publication](../test/team-work.test.ts) and [recovery](../test/team-recovery.test.ts) | The team batch passed 30 checks. Changed membership without an issuer counter change withheld cached labels. Stale publication or withdrawal denied the old review. Four recovery checks passed. [Disposable Compose](../test/docker-sync.test.ts) admitted active devices and rejected disabled, expired and inactive-only accounts while keeping the service ready. | Controlled identities and stores. No staging failover, live enrollment or observed OS sleep. |
| [Model trials](../test/interactive-panel.test.ts) and [routes](../test/model-routes.test.ts) | Sixteen checks passed. Changed input stopped a one-use trial. Reconciliation checked the supplied action ledger separately from request, backend and cost records. Mixed action channels were refused. | Synthetic responses. No independent panel, deployment qualification or route change. |

`npm run typecheck` passed. The lead reviewed changed client sources, added the new bindings and reconciled `node scripts/operation-inventory.mjs --check` at **238 operations, 2,363 handler lines and seven surfaces**. This inventory records source coverage. It cannot prove every interaction.

For a changed path, the installed checks are `node scripts/verify-todo.mjs --paths`, `node scripts/verify-todo.mjs --commands` and `node scripts/verify-engineering.mjs` with the existing Playwright setup. On an active Mac desktop use `node scripts/verify-guide.mjs --active-screen` or `--imported` for the affected panel. `--snapshots` builds both together. The first Web exercise assumed the old journey entry point. The corrected exercise followed the incoming goal into the work plan and passed. The active-screen and imported-page paths passed individually. No combined full-suite verdict was taken.

**Open evidence.** Twelve of thirteen F25.1 prerequisites have recorded passes. F18.6 still requires an independent fresh comparison. No human observation, live pilot, access grant, production deployment or release was completed by this work. See [the handoff](HANDOFF.md#how-to-resume) for the dependency order.

## Controlled task checks · 21 December 2026

The integration lead reviewed local main `336ac34` and `bc4d9f5`. The following [task checks](../Rig-tasks.html#plan) used disposable profiles, local service doubles and fixed examples. These results apply to the tested paths only. The lead ran targeted checks in batches and `npm run typecheck`. No full-suite run was required.

| Check | What the exercise established |
| --- | --- |
| F01.3 | Reviewed the 45 changed client files against the previous inventory, including dynamic navigation, scoped actions and review bindings. `node scripts/operation-inventory.mjs --check` matched 238 operations across seven surfaces. |
| F09.6 | [Playbook cases](../test/voice-work.test.ts) exercised independent tasks in different orders, a skipped step, reopening and a stopped run after template deletion. [Goal cases](../test/goal-integration.test.ts) reopened changed evidence after a restart. Unrelated steps remained intact. |
| F12.4 | [Catalog cases](../test/mcp-manifest.test.ts) challenged pagination, duplicates, limits and cursors. Contradictory records stayed hidden across aliases until a newer matching revision arrived. Chrome and Studio read a selected issue and document from the controlled relay. Cancellation and rate limits produced no extra send. |
| F13.6 | `verify-browser.mjs --screens` compared the selected chart with the rendered page at two widths. Revocation removed the chart. [Mac checks](../scripts/verify-guide.mjs) with `--panel-layout` and `--active-screen` exercised the edited text, diff, masked dialog, pending wording, attached thread and chart. Resize, focus and selection changes removed stale references. |
| F14.6 | Private command and voice tests covered expiry, interrupted consent, stop, switched work and lost focus. Chrome and Studio retired choices after intervening navigation and refused old confirmations. Simulated audio and a visible Mac window establish no microphone, speaker or participant verdict. |
| F15.6 | Swift `ImportedRecoveryTests`, `verify-guide-page.mjs` and browser guidance cases covered changed, repeated, ambiguous and missing controls, cancellation, stale outcomes and two targets mapping to one control. The page was local. |
| F19.5 | [Receipt cases](../test/goal-integration.test.ts) preserved legacy evidence and rejected missing cleanup, conflicting observations, reused runtime IDs and superseded repair evidence after restart. Chrome and Studio reconciled the same supplied records, including supplemental and disputed results. Swift `PrivateWorkflowTests` exercised the corresponding parser and guidance. No receipt started a worker. |
| F24.4 | Supplied rollout comparisons covered healthy, degraded, conflicting, insufficient, stale and mismatched reports. A conflicting ledger could not establish a rollout. |
| F28.4, F28.14 | Paired client checks covered bound incident updates, a changed service, legacy response shape, exact decimal readings, gaps, boundary samples, an empty interval and confirmed zero log events. Incomplete evidence withheld direction. |
| F29.3 | A controlled relay changed branch policy and base revision. Nested branches, ambiguous restrictions, incorrect counts, stale approvals and replay were checked. No remote change was submitted. |
| F30.7 | Controlled connection checks covered successful reopens, skew, interruption, denial, identity and envelope mismatches. Chrome hid delayed results after timeout or loss of focus. The Mac display state rejected expired or dismissed reports. These are client observations only. |

The [installed client exercise](../scripts/verify-todo.mjs) used separate runs for `--records`, `--commands`, `--audio-review`, `--guidance`, `--handoff`, `--signals`, `--observations`, `--recovery` and `--review`. Fixed fixture files supplied check results. No generated code ran. A fictional connected drafting session exposed a lost follow-up subject, an ambiguous rewrite and a review that exceeded the combined size limit. Replaying the private example through a deterministic provider preserved the full proposed change across save and reopen. Code remained a private draft. Reviews interrupted after a confirmed save retained its identifier without retrying.

F18.6 stays open. Historical comparison validation, import checks and synthetic reconciliation cannot establish a new model score. One independent comparison remains among the thirteen prerequisites of F25.1. The 19/34 package decisions, human observations, worker permissions, checkout authority, pilots and release decisions are unchanged.

## Review and recovery · 21 December 2026

Local main after `0c08109`. These targeted checks used private test profiles and fictional inputs. Earlier checks in the batch covered their respective changes. The integration lead ran the builds, selected tests, packaging and tracker checks.

- **Private requests and providers.** [Connected context](../test/connected-context.test.ts) refused changed references and discussion text across a stalled primary. The installed [reviewed-input exercise](../scripts/verify-reviewed-inputs.mjs) observed six selected sends through Chrome and Studio. A different session could not reuse a review. No private review IDs reached the receiver. [Route tests](../test/model-routes.test.ts) checked returned identity, refusals, cancellation, validated timing and eligibility of alternatives. The narrow Settings exercise preserved primary and alternate assignments through a temporary provider ID collision. The [panel test](../test/interactive-panel.test.ts) used a fabricated ledger to check reconstruction and tamper rejection. It measured no actual model.
- **Intake and learning.** [Adaptive journeys](../test/adaptive.test.ts) and [incident history](../test/incident-envelope.test.ts) exercised unread work at checkpoint zero, duplicate and late observations, original session recovery, permission-sensitive hints, invalidation after a sibling change, and coordinated private drafts. A normalized failed check contradicted a claimed pass. A single passing candidate was insufficient until its full comparison was reviewed and resubmitted. Withdrawal of a different required result made testing stale. Free-form evidence remained visibly manual.
- **Sources and impact.** [Integration cases](../test/goal-integration.test.ts) exercised a 41-resource catalog, an on-device query for an omitted item, normalized collisions, changes to tracked material, different environments across three hops and grounded claims about quantities and time. The installed sources and research exercises used loopback sources. Swift value tests covered changed imported outline steps. No live browser origin or company account was involved.
- **Interruption.** [Web voice review](../scripts/verify-voice-review.mjs) checked Settings, narrow review, cancellation, a complete 1,300+ character reply and a rejected stale route without microphone access. [Native bridge](../scripts/verify-guide.mjs) with `--delivery-bridge` sent synthetic PCM and question text to a disposable primary. Cancellation disconnected both before fallback. The bridge also exercised a selected design passage, a proposal, a TS2322 repair and a separate private save. Selected [Swift cases](../mac/Tests/HarnessMacTests/NativeVoiceTests.swift) checked speech boundaries, strict provider identities, cancellation and replay. [Command tests](../test/voice-work.test.ts) exercised 23 projects, 22 assignments, stale selection, voice proposal handoff data and cancellation. These results do not count toward hardware, visual, accessibility or participant acceptance.
- **Delivery and recovery.** Contradictory terminal observations and different receipts for a failed and passing check in the same attempt blocked review. Historical, changed and future-dated private draft reversal records were distinguished. [Daylist in Chrome](../scripts/verify-todo.mjs) with `--browser` used the fixed fixture runner. The initial candidate passed three visible checks and failed two withheld checks. The corrected fixture passed all three visible, both withheld and both repeated checks. A withdrawn report blocked patch export while an explicitly reviewed reversal restored two private drafts and retained a receipt. No arbitrary worker or checkout application ran.
- **Installation.** The [offline staged package](../scripts/verify-package.mjs) checked 70 runtime packages and notices, built the ad hoc Mac app, tested the producer command from an unrelated directory, rejected incomplete evidence, checked monitoring conversion and exercised local installation, daemon and Studio. Targeted schema backup and migration interruption checks passed. TypeScript and 18 private-command and operation cases passed. [Inventory](evidence/operation-inventory.json) covers 211 operations on seven surfaces.

The [completion board](COMPLETION.md) remains at 19 of 34. F18 needs independently reviewed fresh cases with authorized deployments, billing and action observations. F25 needs an eligible candidate. No production trial, release suite or human observation was performed.

## Product follow-through · 21 December 2026

Local main after `c06c781`. The integration lead ran focused checks on disposable projects and loopback fixtures.

- [Connected context](../test/connected-context.test.ts) ran the daemon without local inference. Saving a new checkpoint during a stalled primary request prevented the backup send. A fresh question reached the configured backup. Draft data stayed out. One reviewed line of a 7,000-character Python file reached Code. The daemon preserved the other duplicate line and refused a changed approval, repeat send and out-of-range save.
- [Goals and delivery](../test/goal-integration.test.ts), [incident intake](../test/incident-envelope.test.ts), [private commands](../test/voice-work.test.ts), [supplied reports](../test/delivery-reports.test.ts), [connector discovery](../test/mcp-manifest.test.ts), [adaptive work](../test/adaptive.test.ts) and [team investigations](../test/team-work.test.ts) covered selected transitions. They included missing evidence, late observations, revoked or changed access, stale design origins, stopped revision watches, owner and unit mismatches, JavaScript parsing, TypeScript comparisons, changed test cases, preserved file edits and contradictory readings. Corrected test expectations and timing issues were rechecked separately. Counts from overlapping runs are not additive.
- The audio-only case in [connected voice](../test/voice-connected.test.ts) exercised local commands and separate Chat and Code permissions. The installed runtime was present. The fixture sent text and used a simulated provider. No microphone or listening verdict follows.
- The installer exercise `node scripts/verify-todo.mjs --sources` covered keyboard dismissal, original assignment session selection, MCP read, keep and forget, scoped and account searches, revision watch start and stop, and editing one of two identical lines with CRLF intact. Studio opened the reviewed selection. `--browser` retained all six observations after refresh and opened the matching two-file patch. The default exercise compared an independently computed version 2 check digest. Fixed Node fixtures ran outside Rig. The wrong implementation passed three visible cases and failed both withheld cases. Its correction passed the visible cases, the withheld cases and the two repeated checks.
- TypeScript checking, a Mac build and four targeted Swift value checks passed. The checks covered source selection, goal revisions, and the exact resource and revision previews. The [operation inventory](evidence/operation-inventory.json) inspected 210 operations on seven surfaces. This is a source census. Human navigation, hardware, live service access, worker authority, actual checkout changes and release remain open.

## Independent engineering · 21 December 2026

Local main `3dca1ed` and `17a7db1` cover [the independent work queue](INDEPENDENT_ENGINEERING.md). All commands below used disposable data. Existing acceptance decisions and the F18 failure stand.

- The initial targeted Node run covered 84 checks across `goal-integration`, `incident-envelope`, `voice-connected` and `voice-work`. Type checking caught a shadowed fixture variable in the delayed Code request. Both simulated voice modes passed again after correction. Focused additions and reruns covered Studio's Go report path, private command discovery, independent subscriptions, a changed report, replacement of a file with identical bytes and actor and project separation. The final type check passed. Counts from overlapping runs are not additive.
- [Daylist](../scripts/verify-todo.mjs) ran with its default mode, `--browser`, `--research` and `--links`. The first proposed change passed 3/3 visible tests and failed 2/2 independent tests. A missing retest blocked review. The corrected fixture passed 3/3 visible, 2/2 independent and 2/2 repeat tests. A separate process executed fixed fixture files. The daemon rejected mismatched supplied digests and read back a six-observation review. Chrome exposed missing runtime details after resume and an accidental checkpoint entry in the check picker. Both were corrected. Chrome then reopened a saved checkpoint without offering a duplicate save. Chrome and Studio exported matching full and partial patches. Git checked forward and reverse partial patches without applying them.
- The [incident exercise](../test/incident-envelope.test.ts) tested duplicate reports, overlapping measurements, a restart with two of three admissions left, an altered retry schedule and a rate limit longer than the monitoring window. [Repository tracking](../test/goal-integration.test.ts) recovered identical bytes under a fresh citation after withdrawal. The old citation stayed invalid.
- The Mac app built. `swift test --package-path mac --filter ImportedRecoveryTests` passed two checks for replacement ambiguity and invalid highlights after reload. The operation inventory covered **203 operations across seven surfaces**. These results establish no physical voice, foreground Mac, live service, managed access, execution or release verdict.

## Reviewed delivery and model receipts · 21 December 2026

**Private changes · `225e317`.** [Draft tests](../test/goal-integration.test.ts) exercised restart, conflicting tickets, stale requirements, explicit link refresh without text changes, discard and two linked designs with different access outcomes. Revocation hid the whole bundle even when an earlier design was already stale. The [Go receipt exercise](../test/delivery-reports.test.ts) compared manual and model repair digests, exercised Studio confirmation, rejected replay and verified the separate save.

**Clients.** The [Todo runner](../scripts/verify-todo.mjs) used a disposable daemon and loopback doubles. Studio sent one reviewed request after cancellation and route-change checks. The fixed candidate passed 3/3 visible checks and failed 2/2 withheld checks. The reviewed fixture repair passed 3/3 visible, 2/2 withheld and 2/2 retest checks. With `--types`, Chrome and Studio found TS2322 and rechecked a proposed correction. Only Chrome saved a draft. A current request reached one configured fallback. A disconnected client cancelled the primary. Changing a selected discussion during another primary request prevented fallback. Reusing spent requests failed.

**Mac.** [The delivery bridge](../scripts/verify-guide.mjs) with `--delivery-bridge` selected saved text and a discussion, obtained a proposal and TS2322 correction, rejected repeat sends and saved once. Synthetic Chat and Code offers expired on route change. Approval failed without foreground access. With `--delivery-panel`, macOS did not activate the scratch window, so the picker and consent control interactions remain unobserved. That mode presents document buttons inline and uses synthetic voice offers. It cannot establish system menu, microphone or physical voice behavior.

**Model comparison · `8bc0c4e`.** [The panel exercise](../test/interactive-panel.test.ts) reconciled 600 loopback observations against synthetic backend and billing rows, including a deliberately rejected comparison with 199/200 matching rollback outputs. The 1,800 microdollars were fixture values. Mismatched report, prompt, reply, revision and cost records, duplicate IDs and missing completion evidence failed. A failed run stayed consumed. [Provider checks](../test/model-routes.test.ts) rejected ambiguous availability replies and refusals. No independent price, deployment, quality or false-action evidence was obtained. F18 stays failed and F25 remains in progress.

The TypeScript check, Swift build, targeted Node checks and operation inventory passed. The inventory records 201 operations across seven surfaces. No general worker ran, no real checkout was changed by Rig and no attended verdict changed.

## Design context and connected Code · 21 December 2026

**Design context · `0dc36fc`.** In [Inventory](../scripts/verify-todo.mjs) with `--types`, Studio and Chrome selected a saved paragraph and one discussion. Both observed TS2322 in a dependent file and reviewed a correction through a loopback provider. The outgoing requests contained the selected material and omitted the sibling file, second passage, unrelated thread, title and local IDs. Cancellation made no request. Chrome alone saved a draft. [Daemon checks](../test/goal-integration.test.ts) covered task separation, restart, stale replies, predecessor withdrawal, refused export, link refresh, discard and pre-edit evidence. The targeted batch also exercised schema interruption and recovery, Studio startup and private drafts. The Mac picker compiled. Its interactive controls still need direct observation.

**Work by voice · `019a3f0`.** [Daemon trials](../test/voice-connected.test.ts) used a disposable profile, synthetic text turns, local audio routes and a loopback gateway in both full and audio-only configurations. The ledger showed no Code request from Chat consent alone, one attempt without a fallback, identical inputs on explicit failover and no fallback after an intervening file edit. A two-file proposal produced TS2322. Rig checked a separately approved repair and saved only after another challenge. A single-file proposal was discarded, six selections were previewed and seven refused. [Voice regressions](../test/voice-work.test.ts) included expiry, cancellation and stale approvals. The Mac build and four [consent tests](../mac/Tests/HarnessMacTests/NativeVoiceTests.swift) passed. TypeScript checking and the client inventory passed with 199 operations across seven surfaces.

These checks used fictional data. No live model quality, microphone behavior, attended acceptance, worker containment or checkout changes were verified. F18 and F25 remain open.

## Reviewed patches and check reports · 21 December 2026

**Local main `3e20196` · Installed clients.** In the [Daylist exercise](../scripts/verify-todo.mjs) with `--browser`, Chrome received TODO-17 and saved a private design. The first candidate passed 3/3 visible tests and failed 2/2 independent cases. After a reviewed correction the fixture runner reported 3/3 visible passes, 2/2 independent passes and 2/2 passes on the original failure retest. Chrome reopened all six observations, including baseline and earlier failures, with the reviewed two-file change and previewed its Git patch. Only the external fixture runner executed the fixed Todo cases. Rig received the results through its normal import path.

The installed `--links` check downloaded a forward patch in Chrome and compared the bytes with Studio. It previewed the reverse patch and canceled the folder prompt. [Private integration cases](../test/goal-integration.test.ts) passed Git's check-only validation in both directions for LF, CRLF, a missing final newline, spaces and a non-ASCII path. The original and proposed trees were disposable copies. A fresh descriptor-based comparison identified original, proposed and unrelated bytes. It rejected a symlink and a reused consent, preserving an existing folder session. Another test restarted the workspace with a saved assessment. Advancing past expiry or replacing a receipt invalidated the review and prevented export.

**Additional checks.** The [report tests](../test/delivery-reports.test.ts) covered incomplete Go packages, mismatched Python stages and a Go failure through private repair. The parser also consumed actual Go standard-library output from `go test -json -run '^TestCompare$' strings` and reported one pass. Python report checks used synthetic JSON. The [voice cases](../test/voice-work.test.ts) reviewed a two-file Code proposal, a correction and an explicit save, then exercised discard, undo, expiry, stale sources and interruption. They used deterministic model responses. No microphone trial or live inference cancellation timing was measured.

The [model trial](../test/interactive-panel.test.ts) used a loopback receiver double, 100 evidence questions and 100 decisions across three phases. It matched the receiving ledger, detected a deliberate restoration disagreement and rejected reuse. A changed deployment was refused. No real model, cost or independent panel was qualified. F18 and F25 remain open.

Across the focused selections, 47 distinct Node tests passed after correcting two fixture revision identifiers. Rig type checking, the Swift build and the [operation inventory](evidence/operation-inventory.json) passed with 197 operations and 1,689 handler lines on seven surfaces. The native export dialog was compiled only. No agent worker, checkout application, human acceptance, production service or full suite was involved.

## Compiler checks and service impact · 21 December 2026

**Local main `c99d5a6`.** The installed [Inventory exercise](../scripts/verify-todo.mjs) ran with `--types` in a disposable local profile. Changing `count` from 0 to the string "3" in `inventory.ts` produced TS2322 in the unchanged `reader.ts`. Chrome and Studio detected the error and rechecked a correction to the number 3. Studio discarded the result. In Chrome, canceling the request produced no provider call. Explicit send and save created a private draft and preserved the original 0. Each client sent one confirmed request with the diagnostic code. The unrelated file and its contents were absent. The pinned TypeScript compiler ran locally. A deterministic loopback provider supplied the correction. This establishes the review path only. Live repair quality and execution of project tests remain unverified.

**Targeted checks.** Across three selections, 28 distinct Node tests passed. [Integration cases](../test/goal-integration.test.ts) covered changed inputs, used repair keys, unavailable host dependencies, earlier findings and a two-hop caller through HTTP and gRPC. The map separated a streaming method, removed a renamed method and withheld ambiguous links. Reviewed Chat passages preserved headings, adjacent fields and a Markdown table. Conflicting owner records and sensitive passages were excluded. [Delivery questions](../test/voice-work.test.ts) covered review order, requirement revision, pending checks and invalidation. The [connected voice check](../test/voice-connected.test.ts) kept private delivery questions out of the provider calls.

TypeScript checking of Rig itself, the Swift build, [dependency inventory](../dependency-inventory.json) and the [client inventory](evidence/operation-inventory.json) passed. The latter covers 195 operations and 1,662 handler lines on seven surfaces. The native change compiled. No physical voice trial, attended evidence, project execution, checkout write, full suite or live pilot was part of this batch. The [completion criteria](COMPLETION.md#work-packages) remain unchanged.

## Explicit model fallback and linked reviews · 21 December 2026

**Local main `eb5e3a9`.** The installed [Daylist checks](../scripts/verify-todo.mjs) used disposable local profiles, loopback fixtures and synthetic text. In `--research`, Chrome saved an explicit Chat backup. Chrome and Studio reviewed the same cited question, received a simulated 503 on the primary and obtained a cited answer through that backup. Both displayed the backup on ordinary chat replies. Removing the backup produced one failed primary request and zero assistant replies in Chrome. The fixture checked the outbound passages and omitted unrelated file content and names.

**Boundaries.** Focused [routing](../test/model-routes.test.ts), [private commands](../test/private-commands.test.ts), [connected voice](../test/voice-connected.test.ts) and [integration](../test/goal-integration.test.ts) checks passed. They covered credential separation, inactive and missing backups, request cancellation, refusal, settings changes, source revalidation, explicit preview cancellation, reused approvals, invalid citations, stale team grants and late investigation attempts. TypeScript and the Mac build passed. Three [native consent checks](../mac/Tests/HarnessMacTests/NativeVoiceTests.swift) passed, including a change in voice destinations without a new revision. The [operation inventory](evidence/operation-inventory.json) covers 195 operations and 1,656 handler lines across seven surfaces.

**Linked reviews.** In `--links`, Chrome attached a requirement revision and the prior repository's review receipt to a second task. Studio read back the same order. The journey showed both destinations with only the fallback active and made no model request on cancellation. Focused tests rejected stale proofs, a drafted requirement and a cycle through overlapping drafts. They verified restart, downstream invalidation and reverse-order recovery of private drafts. No checkout was changed.

**Remaining evidence.** The saved-passage regression still found support in 59 of 65 supported cases and extracted 8 correct answers. All 40 required abstentions were correct. The restored reference matched all 105 results. No model was involved in that regression. The loopback fixture establishes routing and citation checks only. F18 and F25 remain open. There was no attended microphone or UI assessment, live provider comparison, isolated worker, production pilot, release or full-suite rerun.

## Goal options and evidence changes · 21 December 2026

**Local main `0ed1a4c`.** [Goal integration checks](../test/goal-integration.test.ts) used an unfamiliar ceramics catalog. Before the second action there were zero connector requests. The explicit comparison returned a matching lookup name, omitted change actions and kept the query, credentials and cookies off the wire. Reordering names preserved the catalog fingerprint. Changing a schema or removing a name changed it. Incomplete discovery, reused grants, clearing the assistant during discovery, changed settings, scoped checks and stale evidence prevented disclosure. No MCP tool ran. A pending skill correction withheld the recommendation while the earlier approval remained usable with its own inputs. Withdrawal succeeded at the ordinary history limit.

A greenhouse question reserved six approved reads, completed two and skipped four. Changing the only match proposed one read. Later additions and edits reopened the reviewed check, invalidated the prior preview and blocked its dependent check. An expired earlier miss also reopened a decision while preserving a newer citation. These checks exercised private snapshots.

**Clients.** The installed [workshop exercise](../scripts/verify-todo.mjs) with `--learning` compared a disposable MCP fixture in Chrome and Studio, including rejection of a repeated Studio comparison. Typed and transcribed [goal requests](../test/voice-work.test.ts) produced local suggestions without inference or actions. The Mac build and `goalOptionReviewIsScopedAndExpires` passed. The native test checked the review data and expiry. It did not drive an attended Mac session. TypeScript checking and the [inventory](evidence/operation-inventory.json) passed for 193 operations and 1,642 handler lines across seven surfaces.

**Answer quality.** Focused examples cited explicit definitions and expansions and rejected competing, incomplete, reversed and case-mismatched claims. The [offline regression](../scripts/compare-workspace.mjs) against `4a4e9a5` found support in 59/65, answered 8/65, correctly declined 40/40 and restored all 105 baseline outcomes. The total remained 48/105 against the reference's 47/105. Accuracy and gain fell short. No model was promoted. This regression and the targeted engineering checks leave F18, F25 and human observations open.

## Private next-step learning · 21 December 2026

**Local main `2984d14`.** In [private task tests](../test/adaptive.test.ts), three other work items supported creating a document after a source and a goal. After clearing the history and observing another sequence, the same task prompted a file draft. The answer to an explicit question stayed local. Checks covered a duplicate receipt, several sessions per work item, insufficient support, conflicting actions, terminal matches, stale dismissal, corrections, expiry, restart, opt-out and no automatic document creation. Migration interruption, WAL recovery and [restored-profile](../test/restore.test.ts) checks passed. The store discards learning consent on restore.

**Client checks.** The [installed workshop exercise](../scripts/verify-todo.mjs) with `--learning` enabled the setting in isolated Chrome. A goal created in the open client triggered the suggestion without reopening. Studio showed the same suggestion and answered a typed question. Dismissing the suggestion survived a fresh session read. The [native Mac test](../mac/Tests/HarnessMacTests/AdaptiveTests.swift) `learnsNextStepFromPrivateActions` used a disposable daemon and verified expiry, invalidation, dismissal and preservation of an unsaved note. [Spoken-command checks](../test/voice-work.test.ts) used text input and a model double. They covered fresh private hints with no model call, reordered goals, changed revisions, investigation replacement and mismatched purpose, and unrelated CI and metric snapshots. The Mac build, TypeScript check and reviewed inventory of 192 operations passed.

**Evidence handling.** The [provider history test](../test/incident-envelope.test.ts) retained a future resolution for inspection while excluding it from ordering and telemetry comparisons. A valid reopen took precedence. [Delivery checks](../test/goal-integration.test.ts) rejected missing or superseded build attempts, allowed a new evidence revision on a current patch and rejected changes after patch drift. The disposable Daylist exercise verified that swapping visible and withheld observers across repairs blocks the comparison. It ran fixed fixture tests outside the agent. No new worker or checkout authority was exercised.

These are targeted engineering checks. Action frequency provides a suggestion only. They do not qualify a model, validate an independent unfamiliar task family, establish real-world accuracy or close an attended observation. The board remains at 19 of 34.

## Private service research and recovery · 21 December 2026

**Research** · `99cf21f` and `c03a3d4` · [Regression results](evidence/workspace-relations.json) · [Comparison](../scripts/compare-workspace.mjs). On the same 105 previously scored fictional questions, the candidate displayed the supporting observation for 59 of 65 answerable questions, up from 55 at `4a4e9a5`. It ranked first in 49 cases, up from 45. Eight answers had an exact citation, 57 were missed, all 40 required abstentions were correct and there were no incorrect affirmative answers. **48/105 fails both the 90% accuracy threshold and the five percentage point gain requirement.** The restored reference matched all 105 decisions and rankings. The 2.698 ms p95 measures only in-process search with an empty private store. No provider was called. In 45 of the misses a hypothetical loopback Chat review could include the supporting passage. This measures preview eligibility only. F18 remains failed and defaults are unchanged.

**Mapping and voice** · `4ccf5f2` and `c03a3d4` · [Project scenarios](../test/goal-integration.test.ts) · [Voice inputs](../test/voice-work.test.ts). Six targeted map and workflow cases passed across the integration and focused corrections. A saved service host remained a potential dependency when its route moved. The old route disappeared, the new route had no proven callers, and paths relying on the host alone became unknown. Checks covered three hops through Express, FastAPI and Rust, mount citations, bounded expansion, disabled Rust items, cold and incremental map agreement, Go calls and a private interrupted draft. Thirteen focused research, voice and [private search](../test/local-search.test.ts) cases passed. They covered scoped spoken follow-ups, repeated endpoint names, changed records, drafts, protected excerpts, conflicting sources, preview authorization and cancellation. TypeScript and the operation inventory check passed. Voice commands used transcripts. Physical voice, real sites and attended observations remain open.

**Installed continuity** · [Daylist](../scripts/verify-todo.mjs) `--continuity` ran in a disposable profile with the local installer, web API and Studio. The launcher restarted after an incident during a feature edit. The same session, base, draft and design remained available. A duplicate page created no second incident. The old handle, a stale draft save and outdated impact and research requests were refused. The new route had no matched callers and Studio returned the changed on-call assignment. The scenario uses supplied text and a scripted order. No generated code ran and no checkout changed. This is additional engineering evidence. F25 still requires the independent trials after F18.

## Private engineering follow-up · 21 December 2026

**Delivery and recovery** · `4b6ba54` · The installed [Daylist exercise](../scripts/verify-todo.mjs) in Chrome held the preview request open, verified both private edits and preserved selected reports through refresh. Three visible checks passed, two independent cases caught the deliberate defect and three visible checks passed on the repair. The browser kept the three original reports pinned and the new report selected. The checked-in Todo fixture supplied the executable code. Rig did not execute a generated draft or change a checkout. Studio completed proposal, critique, correction and private save against a loopback double. An unrelated command cancelled the next pending review.

All six [incident intake checks](../test/incident-envelope.test.ts) and eight [team checks](../test/teams.test.ts) passed. The intake case covered replay, earlier and simultaneous readings, a later metric and a conflict. Restoring an interrupted transfer fenced both devices until the original assignee resumed. The Mac target built. Its interactive behavior still needs observation.

**Private research** · `4a4e9a5` · [Offline results](evidence/workspace-research.json) · [Panel and review](../fixtures/evaluation/workspace/manifest.json) · [Comparison](../scripts/compare-workspace.mjs). The original two revisions each scored 41/105 on fictional questions. After inspection the panel became regression material. The revised search displayed supporting text for 55/65 answerable questions, up from 44/65. It directly answered 7/65, declined 58 supported questions and correctly declined all 40 unsupported questions. The resulting **47/105 fails the 90% target**. No unsupported answer was emitted. All 105 baseline rankings and choices were restored. These timings measure in-process snapshot research with an empty private store. No provider, network read or action channel was used. This does not qualify an inference route.

**Optional Chat review** · The [installed exercise](../scripts/verify-todo.mjs) with `--research` used Studio, Chrome and a disposable loopback Chat double. The receiving endpoint saw only the fixed selection instruction, model request fields, question and numbered excerpts. Preview and cancellation before confirmation sent nothing. Confirmation suggested an unverified passage or explicitly abstained. Closing a pending review cancelled the request at the receiver. [RPC checks](../test/goal-integration.test.ts) rejected replay, substituted digests, a changed route, unknown evidence IDs and a source revision changed during inference. This advisory result cannot replace the answer or authorize work. Model quality, serving deployment and physical Mac interactions remain unverified.

TypeScript checking and the Mac build passed. The [operation inventory](evidence/operation-inventory.json) covers 192 operations and 1,624 handler lines on seven surfaces. The inventory measures routing coverage. Human acceptance, worker authority, operational pilots and release decisions are unchanged.

## Private engineering workflows

**20 December 2026.** [Recorded development checks](evidence/workspace-reliability.json) · [Input hashes](evidence/completion.sha256). The owner deferred human acceptance and operational pilots. No release decision changed.

- Across the targeted Node batches, 125 distinct test names passed, including the opt-in historical installer upgrade and the separate on-device model check. The first pass exposed a parser mode unavailable on Node 26 and a test request with an extra field. Both were corrected and checked again. TypeScript checking passed. This count spans overlapping development runs.
- [Joined scenario](../test/goal-integration.test.ts) changed a fictional parcel requirement, traced Go callers, revised a cited design through an anchored comment and suggestion, and preserved the revised document and exact draft through a duplicate incident and restart. The delivery included static findings and no execution receipt. The scenario is a scripted regression.
- [Provider intake](../test/incident-envelope.test.ts) received three transitions on a single lease, then stopped at the agreed count. Other cases checked late reports, a restart, a changed duplicate, separate bridge labels, immutable evidence and private annotations. The receiver and payloads were fictional.
- [Installed browser](../scripts/verify-engineering.mjs) exercised both model roles against a loopback gateway, rejected unsupported pairing and credential-shaped input, cancelled during consent review, stopped a sibling request on failure and recovered for a subsequent edit. It checked a three-way merge and separate save, plus the reviewed native feed scope. [Adaptive web](../scripts/verify-browser.mjs) passed eleven checks including project impact, staged research, delivery and overwritten comparison handling.
- [On-device check](../test/voice-connected.test.ts) used `HARNESS_VOICE_TEST=1 node --test --test-name-pattern='local paired coding' test/voice-connected.test.ts`. The installed Qwen engine returned the requested TypeScript constant change and a separate nonempty bounded review, sequentially. This one case did not grade the advice or exercise physical audio. [Voice commands](../test/voice-work.test.ts) used synthetic inputs for static inspection and a single proposed repair.
- [Headless Mac checks](../mac/Tests/HarnessMacTests/ReplayTests.swift) verified parameter reuse, isolation of unrelated services, revision eligibility, cancellation of a blocking model CLI and a successful subsequent request. The teaching window probe could not retain foreground and key-window status. Earlier attempts did not establish a successful service selection. The full foreground path remains unverified.
- The current research caller differs from the frozen F18 input. The default audit rejects that mismatch. The explicit historical audit reproduced the original source and data checks. No scored panel was reused to promote a route.

## Workspace reliability checks

**20 December 2026.** [Check summary](evidence/workspace-reliability.json) · [Current input hashes](evidence/completion.sha256). These are development checks on disposable profiles.

- The grouped Node run passed 131 cases. The opt-in historical migration ran separately and passed. Two additional cases verified that a cancelled startup check fails and that a simulated Mac build child stops with its own launcher. A targeted repeat of the port test is counted once. The updated installer also refused an occupied port, restarted on the same profile, reused a cached Node runtime and kept the launch link out of check output.
- A compatible loopback chat provider received only complete prior exchanges within the budget. The current question survived an over-budget exchange. An inactive revision and a forged role did not reach the provider. The [mixed-route smoke](../scripts/compare-mixed.mjs) paired nine of nine requests with three bounded load threads. The earlier eight of nine run is still unexplained. This smoke has no quality score and cannot resolve F18.
- Chromium exercised 21 browser scenarios and a second ten-check adaptive run with overlapping setup. A refused document commit preserved the draft once. A malformed bookmark recovered to Assistant. Cancelling navigation preserved an unsent file import. The staged Mac app reached project and inbox reads and the staged web client resumed the Studio incident. These tests provided no human observations.
- The Linux arm64 rehearsal initially rejected the Settings intake module name, then revealed a missing natural voice import. After the staging fixes it ran offline with an unprivileged user on Node 24.24.0. Studio saved a checkpoint and a document. Both survived restart with the same project and task IDs. The [fixture](../scripts/verify-linux.mjs) used no host mounts or network and removed its own container.

- [Connected Settings and Assistant](../scripts/verify-engineering.mjs) ran against a loopback gateway. Clearing a stalled chat closed the provider call. The next question succeeded and no earlier text appeared. A provider giving conflicting model identities in a header and body failed without a fallback.
- [Managed client checks](../test/central-setup.test.ts) passed five cases in the joined TLS run, including a browser-created on-call assignment, a linked transfer, revocation during review and a queued change denied across Mac, Studio and the browser. The [PostgreSQL exercise](../server/check-investigation.ts) passed two investigator exits, takeovers, single cited results, a linked handoff and revocation. The Mac controls compiled. No human walkthrough was scored.
- The expanded adaptive browser check passed eleven scenarios, including the prior ten. It compared both policy versions and cleared prior results on changed selection. Type checking, the operation inventory and eleven focused operation, Studio and CI checks passed. Counts overlap earlier groups.

**Verdict** Development checks only. Full production qualification, operating permissions, deployment quality, licensing and attended acceptance remain outstanding.

## Completion cycle evidence

**20 December 2026 · Private and controlled work.** The [completion plan](COMPLETION.md#work-packages) records **19 of 34** verified packages. F18 remains failed. The Codex comparison met the synthetic accuracy floor but exceeded the interactive latency limits and lacks verified deployment identity and price. F25 remains in progress and thirteen packages require outside evidence or prerequisites. The previous 31-item build has a separate [acceptance record](#outstanding-acceptance).

[Interactive follow-up](evidence/interactive-checks.json) records 33 passing Node cases with no skips, type checking, Mac and web voice checks, and an interruption across three clients. The independent local model smoke initially paired eight of nine requests during other builds and paired nine of nine when isolated. The first mismatch remains unexplained. Neither smoke was a quality trial.

[Earlier checks](evidence/production-checks.json) include 54 passing Node checks across ten files with the opt-in upgrade skipped, then one passing historical upgrade run separately. The targeted Swift consent test, type check, Mac speech probe, installed web Settings probe, staged clients and isolated recovery test passed. These runs used separate disposable profiles. The full release suite remains reserved for the release candidate.

[Release preparation](evidence/release-preparation.json) covers the later private builds, mixed routing, monitoring conversion, organization drill, receipt validation and cold recovery. These are targeted groups on evolving builds. None grants a human or production pass.

The [client matrix and follow-up checks](evidence/readiness-checks.json) cover the installed build, live AppKit views in disposable test builds, generated voice, local TLS and staged research. These are overlapping component results. One query incorrectly matched a staging record when production was requested. The corrected case and the previous-schema installer case passed together. The active panel caught a newly prepared suggestion missing from the current thread binding. Refreshing the thread fixed it. The delayed web renewal test checked both the visible page and the accessibility snapshot. TypeScript, the operation inventory and the locked dependency inventory passed.

The [targeted results](evidence/completion-checks.json) include 53 integrated Node cases, nine migration and recovery cases, 11 Mac boundary checks and one Mac, web and Studio interruption exercise. These groups passed without skips. Additional component checks overlap. Follow-up checks cover a rapid WebKit document change, a joined three-client access interruption, real process exits during two investigations and a separate 128-question search comparison. TypeScript validation passed. The browser used isolated Chrome with only the fixture origin permitted. Generated speech came from a separate local exercise before the final screen changes. No attended scores changed. No full host isolation suite was run.

The [source manifest](evidence/completion.sha256) identifies the integrated working tree and sanitized artifacts for this review. Targeted checks ran as components settled. This was not a frozen release run. The lead recorded the results below. An independent security or human reviewer has not signed off. The [offline tracker](../Rig.html#completion) links to each entry.

## F01

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F01 scope](../Rig.html#completion/F01)

**Verifier** node scripts/operation-inventory.mjs --check and the private command registry cases

**Observation** The [inventory](evidence/operation-inventory.json) classifies 180 RPCs and records 693 named bindings across seven surfaces. The 1,428 handler lines include indirect controls. Each source pin is reviewed separately from generation.

**Negative cases** Unknown RPCs, commands, unreviewed files and changed inputs fail. The check caught new investigation values and the intake cancel action before regeneration.

**Limits** Static inventory. Anonymous handlers inherit their component scope. Handler counts include validators and repeated references. Actual window coverage belongs to F06 and F13.

**Verdict** Verified

## F02

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F02 scope](../Rig.html#completion/F02)

**Verifier** Frozen route inputs, independent expected labels and a separately authored retrieval set

**Observation** The [baseline](evidence/route-baseline.json) scored 93 of 100 across five families before the routing repairs. [Candidate regression](evidence/route-candidate.json) scored 100 of 100 within the one-turn budget. [Retrieval labels](../fixtures/evaluation/knowledge/answers.json) are separate from the questions and their builders.

**Negative cases** Seven initial mismatches. Both runs refused the 20 restraint prompts with zero unintended writes.

**Limits** Only the initial run was unseen for routing. The 128 retrieval questions measure a separate capability.

**Verdict** Verified

## F03

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F03 scope](../Rig.html#completion/F03)

**Verifier** node scripts/waymark.ts --run with isolated Git, control service, PostgreSQL and independent read logs

**Observation** [Waymark](evidence/completion-waymark.json) exercised eight engineers in three teams, onboarding, eight assignments, removal with history retained, four repositories, fixed CI, a local review service, a page and two unattended investigations. Nineteen reads across three transport choices matched the six-source ledger.

**Negative cases** Foreign access, conflicting repeats, lost replies, a failed build, an unrelated release and missing readings were exercised. The scoped stack and local histories were removed. A neighboring profile sentinel survived.

**Limits** Fictional identities and observations. The fixed container is a CI fixture. No generated program ran.

**Verdict** Verified

## F04

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F04 scope](../Rig.html#completion/F04)

**Verifier** Read-only comparison of workerPermission, the exact launcher and recorded guest checks

**Observation** The [review packet](evidence/containment-review.json) pins Node, image digest, evaluator and probe. The fixed guest uses UID 65534, one CPU, 128 MiB, 32 processes, a read-only root and input mount, a separate artifact mount, dropped capabilities, no network and no Docker socket. SAFE-1 and SAFE-2 apply only to the [recorded guest](evidence/worker-isolation-gate.json). RUN-2 is limited to the recorded fixed trial and inert receipts.

**Negative cases** Review covers host access, leaked credentials, untrusted dependencies, escaped work, exhaustion, leftover mounts, ambiguous cancellation and cleanup. The preparation path refuses execution. [Independent review requirements](SECURITY.md#independent-review-requirements) remain mandatory.

**Limits** The review packet is complete. This check did not launch a new guest, establish current host isolation or qualify AGENT-1.

**Verdict** Verified

## F05

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F05 scope](../Rig.html#completion/F05)

**Verifier** [Private command tests](../test/private-commands.test.ts) and Studio receipt recovery

**Observation** Version 1 observations and proposals bind the project, task, session, view, revisions and provider state. A one-use permission links a proposal to the request receipt. A requested screen change remains distinct from a commit.

**Negative cases** Expiry, a changed selection, a manual settings change, a stream ending, stale discussion state, unknown verbs and replay were refused. A receipt can be queried without resubmitting the write.

**Limits** The shared contract covers registered operations. Additional UI observations and live dispatch require separate evidence.

**Verdict** Verified

## F06

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F06 scope](../Rig.html#completion/F06)

**Verifier** Packaged `node scripts/verify-package.mjs --clients`, Studio process, isolated Chrome, native panels and `privateThreeClientInterrupt` · [Targeted checks](evidence/readiness-checks.json)

**Observation** The [client checks](evidence/completion-checks.json) exercised packaged startup, task navigation, discussion, a selected file range, diff, exact draft, provider settings and shared-session recovery.

**Negative cases** A missing list selection stopped an unsafe ordinal lookup. A transient Mac control was reacquired after layout. Interrupted drafts survived.

**Follow-up** The staged signature, resources and local bootstrap passed. The launched Mac app reached its staged daemon for project and inbox reads. Packaged Studio created the RFC, checked CI, entered and left Focus, selected incident tabs and read p95. Packaged web resumed that incident in dark mode and read 2,400 ms. The linked matrix records project navigation, Focus, source files, discussion, settings and task recovery by client. Studio explicitly selected the second competing checkpoint and document drafts and left the first revisions intact.

**Limits** The installed signature and startup check and deeper AppKit interaction probes ran separately. Plain Studio respects terminal settings. Controlled workflow coverage does not certify every handler, operating system restoration or every release destination.

**Verdict** Verified

## F07

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F07 scope](../Rig.html#completion/F07)

**Verifier** [Controlled three-client interruption](evidence/completion-checks.json), [installed HTTPS fixture](../test/central-setup.test.ts), [queue tests](../test/teams-device.test.ts), Mac access and resolution checks

**Observation** The Mac bridge and Studio’s private panel read a permitted assignment. The web client stopped a silent WAV before displaying shared work. With a Mac directory response held, the browser confirmed a second change. Access was withdrawn before release. Both the read and the pending change failed. No assignment reached the service. Reload, native reopen and the same Studio link returned no protected content. The two previous assignments remained. Separate checks covered stale autosave, private drafts and access recovery.

**Negative cases** Withdrawing one source withheld its text without removing the project. Checks included the DOM, the accessibility snapshot, the speech request, console output and files. An expired queued review produced zero outbound writes. Dropping a reply after dispatch produced exactly one write and refused review reuse.

**Limits** The test covers the Swift bridge, a real Studio terminal and its linked web service, Chrome and a synthetic organization. It uses silent audio and an isolated speech provider. Physical voice, window restoration and OS accessibility observations remain separate. To reproduce on macOS with the local test prerequisites, build with `swift build --package-path mac --build-tests` and run `RIG_JOINED_ACCESS=1 RIG_BOARD_UI=1 RIG_PLAYWRIGHT="$(command -v playwright)" node --test --test-name-pattern='trusted central TLS' test/central-setup.test.ts`.

**Verdict** Verified

## F08

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F08 scope](../Rig.html#completion/F08)

**Verifier** [Private access guide](UI_TESTING.md#independent-access-review) · `make access-review`

**Observation** [Attended record](#attended-walkthrough-review) has no complete real sleep and OS restore observation.

**Preparation** The private build and revocation rehearsal verified both terminal panes. Source drift, changed resources, linked files, absent history, wrong reviewer and missing accessibility information prevent review readiness. Only the human review can establish sleep and OS restoration. No practice or participant record was changed.

**Negative cases** Retained state and window probes cover narrower cases.

**Limits** An independent reviewer must observe actual sleep, restoration, accessibility output, terminal history and relaunch on a named managed build.

**Verdict** Blocked

## F09

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F09 scope](../Rig.html#completion/F09)

**Verifier** [Goal integration](../test/goal-integration.test.ts) and the cross-channel private command case

**Observation** An unfamiliar event opened a durable goal, performed bounded reads, paused through the spoken command path, restarted and resumed through text. A revised two-part question retained its restricted sources and produced a cited document.

**Negative cases** A stale permit from another stream failed. Replayed intake stayed singular. Superseded previews and fabricated model choices did not dispatch. Pausing and stopping fence further work.

**Limits** Planning and execution here are restricted to approved evidence reads and private artifacts. This does not establish general autonomous programming.

**Verdict** Verified

## F10

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F10 scope](../Rig.html#completion/F10)

**Verifier** [Provider contract tests](../test/model-routes.test.ts), installed Settings and reviewed route commands

**Observation** [Controlled results](evidence/completion-checks.json) exercised model-free operation, built-in, mixed and provider-only configurations. Seven gateway roles were probed with synthetic samples. A reviewed command saved a pinned assignment and the receipt survived restart.

**Negative cases** Timeout, cancellation and route replacement disconnected the stalled provider. No local fallback occurred. Tokens were absent from saved settings and stale reviews failed.

**Speech-only installation** [Installer cases](../test/install.test.ts) rejected conflicting modes, missing weights during `--check` and a modified disposable copy. [Settings tests](../test/model-routes.test.ts) kept local text roles dormant on a saved profile, blocked new unavailable assignments and restored them on full startup. The installed browser [speech-only check](../scripts/verify-engineering.mjs) configured a loopback gateway through the Settings UI with Playwright, sent one typed question with Control disabled, then disconnected and cleared chat and automatic send. No Qwen weight was installed in the test profile. The [native consent test](../mac/Tests/HarnessMacTests/NativeVoiceTests.swift) verified that a revision change and a disconnect clear sharing and automatic voice choices.

**Receipt integrity** The controlled loopback verifier requires a fresh response echo of the request ID, the assigned model and the expected deployment revision. Receipt v2 records elapsed milliseconds and distinguishes zero reported cost from unknown cost. Missing, reused or contradictory identity fields fail. The text adapter rejects explicit refusals, tool requests and incomplete replies. Ordinary provider requests do not require benchmark-specific headers.

**Limits** Gateway diagnostics test routing and bounded transport. They do not measure semantic media quality. Mac Work by voice requires local recognition and playback. [Connected questions](ENGINEERING_LOOP.md#connected-questions) need separate consent.

**Verdict** Verified

## F11

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F11 scope](../Rig.html#completion/F11)

**Verifier** [Map checks](../test/goal-integration.test.ts) and Waymark

**Observation** Incremental facts equaled a cold parse after removal, rename and parser-role changes. Unchanged inputs caused zero reparses. A disposable Git HEAD and supplied remote and deployment readings gave distinct comparisons. Three hops were checked in both directions. HTTPS references remained references.

**Negative cases** A moved checkout, changed source, expired map or stale cursor could not supply the earlier result. Expiry hid excerpts. Credential-bearing links failed.

**Limits** Remote and deployment facts are supplied observations. Reachability is bounded by accepted sources and declared or detected relationships. No continuous upstream or deployment watcher was certified.

**Verdict** Verified

## F12

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F12 scope](../Rig.html#completion/F12)

**Verifier** [Loopback manifest](../test/mcp-manifest.test.ts), mixed catalog and [Waymark ledger](evidence/completion-waymark.json)

**Observation** MCP and direct lists agreed with the controlled source inventory. Ranking and deduplication retained only authorized capabilities. The ledger matched the requested sources and independent reads.

**Negative cases** Schema drift, looping cursors, rate limits, outages and revocation after the first tools page prevented incomplete results. No further tools page or tool call was observed after withdrawal.

**Limits** Coverage is limited to the admitted protocols, declared endpoints and fixture services. No network-wide discovery or live company access.

**Verdict** Verified

## F13

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F13 scope](../Rig.html#completion/F13)

**Verifier** [Structured screen contracts](../src/observed-screen.ts), `verify-guide.mjs --active-screen`, `verify-browser.mjs --screens`, engineering and Studio entry points · [Targeted checks](evidence/readiness-checks.json)

**Observation** Scoped file ranges, document and draft revisions, discussion references, pending wording, selected controls and a cached fixture chart were resolved from current state.

**Negative cases** Stale offsets and versions, loss of focus, detached controls, revoked chart access and unsupported fields were denied. A [WebKit regression](../mac/Tests/HarnessMacTests/RenderedDocumentTests.swift) switched from A to B to C before B could return. Only the current rendered generation became observable. A thrown render and a process-termination callback hid the editor until reload.

**Follow-up** An active native window exposed the rendered selection and comparison, masked an open comment dialog, verified the pending suggestion against its refreshed discussion and cleared old references on incident and tab changes. The web checked a real selected range, diff and chart. A delayed confirmation on blur dispatched zero writes. A fresh challenge applied once. Studio stopped describing an editor after listing files and refused an earlier wording decision after history replaced the comparison.

**Limits** Only registered in-app views are observable. Unsupported, obscured and protected views have no pixel fallback. No capture, desktop automation or general visual understanding was enabled. Exhaustive destination coverage remains with F34.

**Verdict** Verified

## F14

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F14 scope](../Rig.html#completion/F14)

**Verifier** [Voice and interruption checks](evidence/completion-checks.json) and `node scripts/verify-guide.mjs --speech-panel` · [Targeted checks](evidence/readiness-checks.json)

**Observation** Generated audio exercised recognition and a private project confirmation. Recorded command cases cover navigation, draft correction, paged reviews, stopping, refusal and interruption.

**Negative cases** Noise and echo fixtures, quiet continuation, an outdated selection, ambiguous approval, changed content and repeated confirmation were checked.

**Follow-up** The active native conversation used generated speech, local recognition, the window-bound command path and eight synthesized replies. The test changed tabs, dictated and repeated a review, rejected it and confirmed corrected wording with a live spoken challenge. A second panel becoming key canceled a pending review. Late recognized input did not change the draft. Reopening required fresh consent and spoken stop worked. There were zero typed fallbacks. Earlier window interruptions ended the conversation safely.

**Connected chat** The latest `node scripts/verify-guide.mjs --connected-panel` run used `--audio-only` in a fresh profile with Whisper weights alone. It sent a generated question through the live Mac panel to a disposable provider. Navigation consent alone was insufficient. The returned instruction to navigate did not change tabs or a draft. One request contained a fixed instruction and the question, with no attached workspace data. Closing cleared consent. [Daemon tests](../test/voice-connected.test.ts) also rejected missing and wrong approvals, disconnection and a remote playback route. A failed request did not fall back to local inference.

**Slow and canceled questions** The Mac panel received one answer from a disposable provider after a deliberate 5.6-second delay. The read turn has a 62-second client deadline covering the configured provider limit. The confirmed write uses the original five-second deadline. Both full and speech-only daemon tests observed provider disconnects on stream end and client disconnect. Mac prepared the current task title for local speech. The installed browser requested on-device narration for “List tasks” without another Chat call. No local text weights were in the speech-only profiles.

**Limits** The test supplies generated input and collects output in memory. The fixed utterances were transcribed before showing the window. Echo, interruption, ambiguity and long changes have separate signal and command checks. F31 still needs real devices, second-speaker behavior, latency and unintended-action measurements. A spoken challenge does not authenticate the speaker.

**Verdict** Verified

## F15

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F15 scope](../Rig.html#completion/F15)

**Verifier** [Native Guide probes](../mac/Tests/GuideProbe/GuideRunner.swift) with `--loopback`, `--panel` and `--teaching` · [Targeted checks](evidence/readiness-checks.json)

**Observation** A recorded log step was saved, reloaded and replayed against a different service. A new observation was reported without editing the template. Two windows and the attached session were exercised.

**Negative cases** An unrelated HTTP reader received no content. Changed and removed template revisions could not navigate. Focus loss, replacement, a revoked grant and attachment loss canceled actions.

**Follow-up** The teaching controls recorded Routing, replayed the same search for Media and left the demonstrated service unchanged. A changed outcome paused the replay. Keep preserved revision 1. Navigating to History and back to identical Logs invalidated the prior review. A new reviewed replay saved revision 2 with revision 1 in history.

**Limits** The dedicated test build used AppKit events and markers inside its own panels. The site is a disposable loopback fixture. F27 requires separate origin approval. No production browsing session, passwords or cookies were imported.

**Verdict** Verified

## F16

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F16 scope](../Rig.html#completion/F16)

**Verifier** [Research and skill tests](../test/goal-integration.test.ts), [pattern review](../test/team-work.test.ts), [central browser and TLS tests](../test/central-setup.test.ts) · [Targeted checks](evidence/readiness-checks.json)

**Observation** Private work widened to snapshot search with revision-bound citations. Separate service comparisons withheld the private question. Consent, transfer, a changed observation, corrections and withdrawal were exercised. Two team decisions and six distinct supporters qualified the shared procedure.

**Negative cases** A single team could not promote organization-wide. Changed, relinked or expired evidence invalidated the previous result. A current-state claim did not become a verified answer.

**Follow-up** The protected browser widened a local query one step at a time through team publications, organization patterns and connected fictional sources. Each step required an explicit choice. The connected comparison agreed across direct and MCP reads. Only approved fixture parameters crossed the adapter boundary. A private follow-up survived lease renewal. Expiry cleared the visible excerpt and a late response could not restore it. Separate skill tests used two new region values after review, refused restricted facts, paused on changed controls and blocked reuse after withdrawal. Two teams with three distinct supporters each and three independent reviewer identities were required in the fixture. Losing support removed access.

**Limits** The reviewers were distinct synthetic principals. The controlled transfer result covers bounded skills and policy checks. Real organization pilots and independent human sign-off remain separate. Research quality failed F18.

**Verdict** Verified

## F17

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F17 scope](../Rig.html#completion/F17)

**Verifier** [Service queue](../server/team-investigation.ts), [direct database inspection](evidence/completion-waymark.json), [recovery drill](../server/check-investigation.ts) and [recorded outcomes](evidence/completion-checks.json)

**Observation** Two distinct events each completed once before a board read in Waymark. In a separate Docker drill, an investigator exited between reading evidence and publication. The standby waited for the 15-second PostgreSQL lease, then completed attempt two with one brief and two citations. A restored organization retained the subsequent on-call handoff and duplicate suppression. Fresh grants and enrollment permitted a different event. The same interruption and takeover passed again.

**Negative cases** A pre-restore service cannot adopt a replacement incarnation with an old roster. Its new requests and sweeps were refused. The replacement denied old credentials, removed obsolete readings and citations and refused the prior lease. Replaying the old event after fresh authorization was a duplicate. A late completion and a withdrawn grant were checked separately.

**Limits** `node scripts/verify-service.ts --investigation` uses independent application processes in one disposable stack, one PostgreSQL instance and a synthetic recovery witness. It restores one organization. Database cluster failover, continuous replication and actual monitoring services were outside this check. Only versioned synthetic readings are admitted.

**Verdict** Verified

## F18

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F18 scope](../Rig.html#completion/F18)

**Verifier** [Retrieval comparison](evidence/knowledge-comparison.json) across 128 held-out requests, 14 families and eight fictional teams

**Observation** Exact matching scored 60, lexical 82, MiniLM 82, BGE 77 and reranking 67. All were below the 90% target. Warm p95 was 0.138 ms for lexical and 17.997 ms for MiniLM. No paid inference was used.

**Negative cases** Of 50 required abstentions, lexical and MiniLM each returned unwarranted candidates 31 times. BGE and reranking did so 37 times. The promotion rule rejected every candidate and kept the default.

**Second comparison** [Frozen inputs](../fixtures/evaluation/second/manifest.json) and [scores by family and team](evidence/knowledge-challenge.json) cover a different 128 questions, 96 records and 18 families. `node scripts/measure-knowledge.mjs --challenge` compared exact, lexical and [guarded retrieval](../scripts/guarded-search.ts). The guarded candidate correctly withheld 44 of 48 unsupported answers, compared with 18 for lexical. It found all required evidence on only 42 of 80 answerable questions, compared with 75 for lexical. Totals were 86 and 93 of 128. Restoring the reference route reproduced all 128 rankings. The guarded candidate was rejected. A later type annotation was verified to leave executable logic unchanged.

**Third comparison** [Frozen panel](../fixtures/evaluation/third/manifest.json) · [Per-family scores](evidence/knowledge-transfer.json) · `node scripts/measure-knowledge.mjs --transfer`. The [refined candidate](../scripts/refined-search.ts) was pinned before the new questions. There were 90 passages, 108 queries, six teams, 18 families and 29 required abstentions. Exact, lexical, guarded and refined scored 49, 87, 57 and 69 respectively. Refined reduced unwarranted retrievals from 14 to four compared with lexical, losing too many valid hits. Warm p95 was 0.819 ms versus 0.156 ms. Both candidates missed the 90% floor, the five percentage point improvement and the no-team-regression requirement. Restoring lexical reproduced all 108 reference rankings. No provider fee or product default change.

**Development screen** The [offline candidate](../scripts/evidence-search.ts) adds explicit missing-evidence checks, role lookup and retrieval of calculation rules alongside named records. [The diagnostic](../scripts/screen-retrieval.mjs) evaluates only previously scored inputs. On those 364 cases the [development report](evidence/retrieval-development.json) shows 269 successes versus 262 for lexical. Unsupported matches fell from 75 to 39, while missed answerable queries rose from 27 to 56. Every panel had at least one team regression. The route remains outside the product. These cases cannot serve as a new blind trial.

**Fourth comparison** The [pinned candidate](../fixtures/evaluation/qualification.json) scored 294/364 against 262/364 for lexical on the [development screen](evidence/retrieval-screen.json). The [fresh panel](../fixtures/evaluation/independent/manifest.json) had 144 questions across six teams and 16 families. [Independent results](evidence/retrieval-independent.json) show 105/144 correct against 97/144. Unsupported results fell from 35 to 24, while lost answerable queries rose from 12 to 15. The candidate improved by 5.56 percentage points but scored 72.9% and regressed for some teams. Warm p95 was 0.386 ms against 0.137 ms. The scorer opened labels after the ranking processes exited. A new baseline process reproduced all 144 rankings.

**Mixed decisions** [Frozen local trial](../fixtures/evaluation/mixed/pins.json) · [Results by workload](evidence/mixed-decisions.json) · `node scripts/compare-mixed.mjs --run`. One independently authored synthetic panel contained 100 multiple-choice questions covering incidents, requirements, code, verification and navigation. Both profiles used Qwen3 0.6B Q8_0 with constrained output. Plain instructions scored 30/100 at 229 ms p95. Evidence-focused instructions scored 34/100 at 348 ms p95. Correct abstentions rose from 5 to 9 out of 25. The candidate regressed on requirements and navigation. A receiving ledger matched all 300 decisions to route receipts. Stale and disabled routes failed, reopening required reactivation, and the restored baseline reproduced 100/100 original choices.

**Earlier trials** The first four retrieval panels measured top-three evidence, with warm latency excluding indexing. The local mixed trial measured one small weight. These older panels lacked independent label adjudication. They incurred no provider fees.

**Codex reference** The owner allowed a Codex model comparison with fictional data. Separate contributors authored and reviewed [the inputs](../fixtures/evaluation/codex/manifest.json) before scoring. [Frozen source and budget hashes](../fixtures/evaluation/codex/pins.json) cover the runner, local reference, evidence selection and CLI. The [evaluation](../scripts/qualify-codex.mjs) reads labels after model processes exit. [Codex invocation](../scripts/codex-batch.mjs) used an isolated working directory, read-only mode, temporary sessions, disabled tools and a structured response. See [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode) and the [configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference). This is a development comparison. It never connects a workspace to Codex.

| Frozen fictional cases | Reference | GPT-6.3 Astra | Candidate p95 | Limit |
| --- | --- | --- | --- | --- |
| [Evidence](evidence/codex-evidence.json) across six teams and 30 families | Snapshot scorer 66/120, earlier lexical 70/120 | 120/120, including 34/34 abstentions | 12,207 ms | 150 ms |
| [Engineering decisions](evidence/codex-decisions.json) across five families | GPT-6.2 Astra 100/100 | 100/100, including 25/25 abstentions | 8,091 ms | 1,500 ms |

**Scoring** Each retrieval batch shared one eligible team and time projection. The model saw only questions and aliased eligible passages. Success required every necessary ID among at most three, or an empty result for an unsupported question. Extra IDs on answerable questions were possible. This measures snapshot coverage, excluding the saved-work SQL search. The 100 decisions were multiple choice, with no action channel. Invalid responses were scored separately. All 120 local reference rankings and all 100 baseline decisions matched after restarting the reference.

**Limits** Each question inherits the entire batch time including CLI startup. No single-request timing or live rollback follows from these data. The decision trial had zero percentage point gain against a required five. The model names are requested IDs. Cost and actual deployment revisions are unverified. No conclusion about unauthorized action rates follows from a test without executable actions. Keep both defaults. All scored panels are regression material.

**Individual requests** The [diagnostic](ENGINEERING_LOOP.md#individual-model-checks) and [receiver test](../test/interactive.test.ts) exercised 660 sequential loopback requests. The deliberately abstaining receiver saw 220 per phase and all 220 reference outputs matched after restoration. Two malformed responses were scored as invalid. The ledger reconciled 1,540 simulated millionths of a dollar. Separate missing-price, excessive-price, replay, refusal and tool-request probes stopped on the first attempt. These are regression and transport checks. No approved deployment, new labels or actual billing were involved. [Current evidence](evidence/interactive-checks.json)

**Route recovery** The [local diagnostic](../scripts/compare-interactive.ts) switched the same disposable profile twice and verified three cold settings reads. Connections stayed inactive until explicitly selected again. All 220 valid baseline outputs matched the restored route across 660 sequential requests to a test double. This proves the controlled settings path only. The diagnostic reuses scored inputs and cannot qualify a model.

**Offline audit** `node scripts/check-codex-evidence.mjs --historical` reads the original research caller as data from Git object `d10c11c`. The normal command still checks the working tree and rejects changed sources. The [historical verifier](../scripts/check-codex-evidence.mjs) checks source and data hashes, grouped totals, latency, the local ranking digest, exact decision digest, reference restoration, refusal to promote and rejection of unexpected output events. Individual model rankings are not retained. Future operational comparisons require a permitted deployment, fresh reviewed cases and measured per-request cost and latency.

**Verdict** Failed

## F19

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F19 scope](../Rig.html#completion/F19)

**Verifier** [Preparation and reconciliation tests](../test/goal-integration.test.ts)

**Observation** The [runner contract](../src/isolation/preparation.ts) records the toolchain, baseline, candidate and withheld checks, bounded inputs and resource limits. The gate reports execution disabled before launch.

**Negative cases** Unsupported shell instructions, incorrect attempt generations and conflicting receipts were rejected or marked uncertain. Missing receipts did not enable retry.

**Limits** All attempt observations were inert. Effective resource enforcement and cancellation in a running worker require F21.

**Verdict** Verified

## F20

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F20 scope](../Rig.html#completion/F20)

**Verifier** [Checkout and reversal tests](../test/goal-integration.test.ts) on newly created private Git data

**Observation** The selected path, HEAD, index, literal bytes, mode and draft identity were checked. A reviewed reversal changed private snapshots, preserved an unrelated draft and recovered its receipt after restart.

**Negative cases** Staged, unstaged and executable-bit changes, moved refs, path substitutions, stale reviews and ambiguous results were refused or left unresolved.

**Limits** Checkout previews are read-only. Unsupported Git formats return unknown. Only the selected paths were inspected. Reverting a private draft does not change a checkout.

**Verdict** Verified

## F21

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F21 scope](../Rig.html#completion/F21)

**Verifier** [Worker packet](evidence/containment-review.json)

**Observation** The exact runtime and disabled state are recorded. No worker qualification was attempted.

**Negative cases** The dispatcher denied execution before launch.

**Limits** A reviewer must evaluate the exact boundary, cancellation, cleanup, concurrent isolation and secret exclusion after F08.

**Authority** Independent containment review and explicit worker scope have not been granted.

**Verdict** Blocked

## F22

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F22 scope](../Rig.html#completion/F22)

**Verifier** F21 admission and [controlled builds](evidence/completion-waymark.json)

**Observation** Waymark exercised a seeded failure and repair with fixed inputs.

**Negative cases** The known wrong delay failed an independent check.

**Limits** Generated repairs, a withheld test and the exact final patch have not run inside an authorized worker.

**Authority** F21 is outstanding. No agent execution permission was given.

**Verdict** Blocked

## F23

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F23 scope](../Rig.html#completion/F23)

**Verifier** [Read-only checkout preparation](#f20)

**Observation** A private draft reversal and selected Git bytes were verified. No checkout application ran.

**Negative cases** Lost-response reconciliation was exercised for private receipts.

**Limits** A separate broker must verify a designated disposable checkout, the approved diff and its separately reviewed reversal.

**Authority** The owner has not designated an application target or approved a concrete patch. F22 is outstanding.

**Verdict** Blocked

## F24

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F24 scope](../Rig.html#completion/F24)

**Verifier** [Controlled review, CI and cohort service](evidence/completion-waymark.json)

**Observation** One saved request was independently located after a lost response. Required jobs, artifact and revision were reconciled. A passing build exceeded a stricter release threshold, so the canary was held.

**Negative cases** Duplicate submission, conflicting input, stale attempt, missing control, unrelated artifact and degraded readings received distinct outcomes.

**Limits** Local HTTP, SQLite and fixed CI inputs. No publication, live build, release or rollback occurred.

**Verdict** Verified

## F25

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F25 scope](../Rig.html#completion/F25)

**Verifier** [Packaged installer and recovery checks](evidence/completion-checks.json)

**Additional integration** The [private engineering scenario](#private-engineering-workflows) joined requirement revision, impact, design feedback, a draft, duplicate intake and restart. [Joined handoff checks](#workspace-reliability-checks) exercised a reference tied to the original enrollment and independently authorized readers. A separate integration case preserved a private draft during a team rotation and local restart. Neither exercise ran the entire unfamiliar-task scenario.

**Observation** A staged app verified 69 runtime packages, the lock, notices, local signature, microphone declaration and editor resources. Installer startup, Studio, profile migration, interruption, receipts, backup and restoration were exercised.

**Negative cases** Restored and rotated profiles could not reuse withdrawn evidence or obsolete reviews. Legacy migration and a missing acknowledgement were checked.

**Upgrade** The [historical test](../test/install.test.ts) ran the original daemon and CLI from `76a7fa3` with a disposable local profile. Two installer launches preserved stable IDs, Unicode work and archived history. A separate offline copy of the pre-upgrade registry reopened with the original daemon. Interrupted migrations through schema 20 and a conflicting prior backup were checked. The registry snapshot alone cannot recover later writes. The [packaged and recovery results](evidence/readiness-checks.json) distinguish the opt-in historical check from the ordinary storage batch.

**Additional coverage** The [Waymark rehearsal](evidence/waymark-preparation.json) passed 17 checks including four hash-checked fixture repositories, one corrected fixed build, acknowledgement loss, interrupted work, investigation and service restart. Its fixed CI program has a separate pin. The packaged build also converted a fictional monitoring event and reopened the incident in the web client.

**Joined recovery** [The service drill](../server/check-recovery-board.ts) joined photo-free enrollment, individual and team assignments, on-call transfer and offboarding to [a cold reader](../server/check-recovery-restore.ts). On restoration, assignment history survived and the removed member, expired source, stale cursor and late writes were denied. The [measured result](evidence/production-checks.json) recorded one lost label from a simulated five-minute-old snapshot and a single 162 ms wall-clock recovery. This is a synthetic recovery exercise with known data loss.

**Incoming page during editing** [Mac test](../mac/Tests/HarnessMacTests/AdaptiveTests.swift) and [continuity helper](../scripts/verify-continuity.mjs) delivered a fictional monitoring export while a private file draft was open. The enrolled feed filtered one unrelated event and collapsed two deliveries into one incident. The Mac opened the diagnosis with a 1,375 ms sample, resumed the exact prior session and recovered the draft. Chrome edited that draft and Studio read the diff. Mac rejected stale document and goal previews, verified the revised goal, created the fresh document and confirmed the checkout sentinel stayed intact. This exercise did not perform a team takeover, infer cause or run project tests.

**Limits** F18 is unresolved. None of the six release trials in the plan ran end to end on one frozen candidate. Outstanding work includes cross-repository application, a joined takeover during a live task, independently executed project tests, an unfamiliar authorized provider and site, a physical voice session and full organization recovery on that release candidate. F21–23 authority and pilot and attended evidence stay separate.

**Verdict** In progress

## F26

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F26 scope](../Rig.html#completion/F26)

**Verifier** [Gateway fixture](#f10)

**Observation** Controlled media and model diagnostics exercised provider-only operation. The [receipt path](../src/model/routes.ts) requires an explicit loopback assignment, current route revision, matching deployment header and model identity on the same response. The mixed trial compared each request ID to a receiving ledger. These are provider-reported values. No company identity or inference endpoint was exercised.

**Negative cases** Disabled routes, timeouts and cancellation did not switch providers.

**Limits** A company-only pilot must measure each supported modality and inspect the actual request and model revision.

**Authority** No company endpoint, approved input policy or model revision has been supplied.

**Verdict** Blocked

## F27

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F27 scope](../Rig.html#completion/F27)

**Verifier** [Attached site rehearsal](#f15)

**Observation** Only the explicit loopback test origin and offline pages were exercised. Mac now checks the rendered heading and passage in memory and binds approvals to the exact attachment, navigation, URL and filter. A wrong body under the correct title and URL was rejected. Changing the filter during authorization with an identical result also blocked navigation.

**Negative cases** Unauthorized access and withdrawn procedures were denied.

**Limits** A pilot must cover the intended real origin, redirects, authentication stops, popups, network observations and teardown.

**Authority** No real origin or permitted actions were authorized.

**Verdict** Blocked

## F28

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F28 scope](../Rig.html#completion/F28)

**Verifier** [Source ledger](#f12) and [service investigation](#f17)

**Observation** The only ticket, Git, pager, logs and metrics comparisons used disposable services. The [monitoring export](ENGINEERING_LOOP.md#monitoring-exports) reached one pre-opened diagnosis through the enrolled feed. An unmatched source was excluded and a duplicate was suppressed. Stale, ambiguous and missing readings, nonfinite numbers and query failures provided no current value.

**Negative cases** Denied reads, drift, conflicting events and missing evidence were represented locally.

**Limits** Each named real service needs an independent timestamped comparison and a bounded read-only investigation.

**Authority** Approved tenant, named sources, scopes and retention decisions are absent.

**Verdict** Blocked

## F29

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F29 scope](../Rig.html#completion/F29)

**Verifier** [Controlled delivery exercise](#f24) and [private Git trial summary](evidence/github-pilot.json)

**Additional integration** The [version 3 policy](ENGINEERING_LOOP.md#compare-a-patch-with-supplied-ci-evidence) compares independent supplied branch observations. The local regression refused a green result for an earlier tested base when the selected bytes and head were unchanged. Missing tested bases, unrelated repositories and stale or future reads could not show full coverage. This adds no live service evidence.

**Observation** An operator created one pull request in an owner-only private GitHub project using fictional code. A local Node test rejected the first revision at the inclusive size boundary and passed after the correction. The operator reported both commit statuses to GitHub. A fresh Rig daemon built two review bundles from the Git blobs and matched the retrieved results to the corresponding heads under a local review rule.

**Negative cases** After a base change GitHub still returned the previous base in the PR response. A separate branch lookup and Git ref agreed on the new tip. Rig rejected both mixed snapshots and a fresh pair against the old patch, even though the head status remained green. A replayed opening event counted once. With the provider record withheld, the local reconciliation recovered the same effect and allowed no retry.

**Limits** The opening event and provider readback came from GitHub. The replay tested reconciliation with supplied snapshots. Independent ledger recovery, loss of a real submission response, native CI enforcement and branch protection remain unverified. The private project's plan did not expose protection. The PR remains unmerged. F23 is outstanding.

**Authority** The owner authorized the initial public source snapshot and the separate operator-run private Git exercise. Rig received no GitHub credentials, push rights, merge rights or deployment authority.

**Verdict** Blocked

## F30

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F30 scope](../Rig.html#completion/F30)

**Verifier** [Recovery fixture](evidence/completion-checks.json)

**Observation** A controlled state restoration and a simulated cohort comparison ran separately. The [cold recovery drill](../server/check-recovery.ts) validated a five-minute-old backup and independently pinned access state in a new process. The disposable PostgreSQL aggregate reopened in 134 ms wall time. One label update was lost. Stale credentials, cursors and late writes were denied. A pending transaction, stale pin, changed backup and replay all blocked recovery in the targeted tests. Shared hardware and the simulated clock limit this result.

**Negative cases** The rehearsal fenced old identities and detected a missing signal.

**Limits** A service operator must prove recovery and compare an approved staging rollout with independent cohort readings.

**Authority** No staging service, recovery objectives, restore authority or observation window was agreed.

**Verdict** Blocked

## F31

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F31 scope](../Rig.html#completion/F31)

**Verifier** [Generated speech and native controls](#f14)

**Observation** Prior owner feedback confirmed physical input and output. Current observations used generated audio and separate UI probes. The [optional timing panel](UI_TESTING.md#physical-voice-timing) summarizes playback clock, interruption and target display samples in memory. It cannot measure actual acoustic onset or silence.

**Negative cases** Deterministic echo and interruption cases do not establish real-room false-stop or false-approval rates.

**Limits** A participant must use speakers and a headset on unfamiliar work, recording latency, wrong targets, missed words, interventions and decisions.

**Verdict** Blocked

## F32

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F32 scope](../Rig.html#completion/F32)

**Verifier** [Existing walkthrough](#attended-walkthrough-review)

**Observation** Practice remains unscored. The earlier participant may have seen it. The approved automated keyboard follow-up retains its own scope.

**Negative cases** Skipped observations, missing timing and incomplete OS restoration remain open.

**Limits** Use an unexposed participant for timing and errors. Record VoiceOver, Reduce Motion, composition with an installed method, reopening the draft and OS restoration separately.

**Verdict** Blocked

## F33

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F33 scope](../Rig.html#completion/F33)

**Verifier** [Release trial requirements](COMPLETION.md#release-trials)

**Observation** Only the staged installer, fixed CI and targeted component checks ran.

**Negative cases** The incomplete release gate must return a failure.

**Limits** No frozen release candidate, approved isolated run, reviewed application or final distribution signing and licensing verdict exists.

**Verdict** Blocked

## F34

**Candidate** [20 December local candidate](evidence/completion.sha256) · [F34 scope](../Rig.html#completion/F34)

**Verifier** [Completion board](../Rig.html#completion)

**Observation** The previous build remains at 27 of 31 and 10 of 12 journeys. The separate completion matrix records current outcomes.

**Negative cases** Unexecuted authority, pilot and attended work cannot be counted as passes.

**Limits** The owner retains the release decision after independent evidence review.

**Verdict** Blocked

## Work by voice verification

**20 December 2026 · Private synthetic scope.** The owner reported faster speech but ineffective shortcuts, project and tab navigation and spoken stopping on the earlier build. The checks below cover the subsequent [Mac work session](ENGINEERING_LOOP.md#work-by-voice-on-mac) and ordinary chat repairs. They do not count toward human acceptance. [Current source manifest](evidence/conversation.sha256) · [Browser command record](evidence/conversation-commands.json) · [Decision and scope](APP_CONTROL_RESEARCH.md#voice-work-session).

- `npm run typecheck` and `node --test test/voice-work.test.ts test/selection.test.ts test/interruption.test.ts` passed, 11 of 11. Four [private work tests](../test/voice-work.test.ts) used a disposable registry, real operations and a deterministic model stub. They covered new projects, tasks and checkpoints, goals and investigation, saved metrics and test evidence, file proposals, diffs, draft saves, private comments and replies. Mismatched, dismissed, cross-view, expired-session, stale-draft and repeated decisions failed closed. Spoken code review paginates after expanding punctuation. A changed thread needs a fresh numbered list or a reference to the current thread.
- `RIG_SPEECH_TEST=1 HARNESS_NODE="$(command -v node)" swift test --package-path mac --filter 'nativeVoiceStopsOnlyWholeCommands|nativeVoiceWithOptInDaemon'` passed both checks. The [native test](../mac/Tests/HarnessMacTests/NativeVoiceTests.swift) used generated PCM, real local recognition, the daemon and native model state. A spoken request created a project after a second generated utterance matched a fresh review phrase. The test also exercised tab and project changes, task creation, a real local code proposal, a checkpoint draft and resume. Some commands were supplied as text. The test injected active foreground state, used no physical microphone or speaker, and did not drive every UI step by audio.
- `node scripts/verify-guide.mjs --assistant` drove only its isolated Mac panel. Local events opened the Work by voice consent view with capture off, closed it with Escape, and opened the ordinary companion. The test selected actual controls in the instrumented temporary build. Confirmation opened Documents and switched the selected project. The passive markers locate controls without altering their handlers.
- `RIG_SPEECH_COMMAND_TEST=1 node scripts/waymark.ts --voice-file` used generated audio in Chrome 159. Stop, tab and project requests avoided chat and all three tracks closed. The task reference was typed. Review controls opened Documents and the selected project. This tests ordinary browser chat.
- `node scripts/verify-package.mjs` checked 69 runtime packages, the signed Mac bundle, microphone declaration, private installer and Studio. `make voice-mac` launched a new isolated app with capture off, two Relay tasks and two Waymark tasks. No previous practice process was stopped.
- Unverified items include real-room speech and false approvals, physical review playback, every window transition, and complete voice-only task coverage. A challenge does not establish who spoke. No live monitoring query, test execution, external approval or checkout edit was performed. No change to 27 of 31 or the six attended observations.

## Conversation and navigation verification

**20 December 2026 · Local integration.** [Source manifest](evidence/conversation.sha256) · [Browser result](evidence/conversation-browser.json) · [Timing data](evidence/conversation-latency.json) · [Interaction design and method](ENGINEERING_LOOP.md#voice-interaction-design-and-measurements) · [Installed preview](previews/talk-to-rig.png).

- Chromium 159 used generated microphone audio and muted playback. Dictation remained editable. Ordinary conversation delivered two replies. With interruptions enabled, a generated long answer was cut off, the second utterance was submitted once and Escape stopped the next playback. All seven tracks closed. Workspace capability, ordinal, saved next step and prior attempt questions did not invoke free-form chat. Two automatic playback events occurred 917 and 980 ms after the microphone tracks closed.
- `npm run typecheck` passed. The ten targeted Node checks across voice, selection and interruption passed with `HARNESS_VOICE_TEST=1`. They cover two different transcripts on a single warm worker, grounded inference and rewrite, invalid input, scoped follow-ups, soft resumed speech, synthetic noise, clicks, hum, delayed playback and competing generated speech at 44.1 and 48 kHz. The ten supporting provider, Relay and workspace checks passed. No full-suite rerun.
- Swift’s four native voice checks and the registered-target guard passed across focused runs. A hum initially counted toward speech, so the minimum peak-to-RMS ratio was raised and that case verified again. The on-device daemon test checked a selected task, saved next step, a navigation proposal with no grant or tab change, generated speech, an explicitly attached checkpoint and refusal of deployment. The WebKit containment check passed with `RIG_WEBKIT_TEST=1`. The isolated AppKit probe verified Guide, one-shot Act, offline tab outcomes, cancellation, changed attachment and focus loss.
- The staged package check passed, including local installation, signed native bundle, fictional Relay work and a Studio question about active work. `make voice-mac` started a separate signed process and disposable daemon. The earlier practice launcher was left alone.
- Hardware quality, false stops in an actual room, physical end-to-end latency and the entire voice-to-confirmation gesture in a live companion are still unverified. These results do not establish general desktop control, live browsing, semantic interruption handling or a full-duplex model. The 27 of 31 acceptance baseline and attended observations are unchanged.

## Talk to Rig verification

**20 December 2026.** The owner confirmed physical input and audible output using the earlier manual controls. The extra clicks and voice quality were unsatisfactory. The new flow and voices still need the owner’s listening judgment. [Installed control](previews/talk-to-rig.png) · [Compare generated voices](previews/voices.html) · [Automated result](evidence/talk-to-rig.json) · [Earlier source manifest](evidence/talk-to-rig.sha256).

- `node scripts/waymark.ts --voice-file` used a disposable Chromium 159 profile, generated microphone input and muted output. Manual dictation remained editable before Send. With the manual options off, one click initiated two complete automatic replies, followed by a third listen. Escape released capture. All four tracks, including the manual turn, stopped. The narrow layout check used 390 px. The repeated WAV checks turn-taking independently of follow-up accuracy.
- In a separate empty profile, the Settings UI saved Michael, Samantha and Heart in sequence. Its sample action returned 24, 16 and 24 kHz WAV respectively. Reload restored Heart. The browser tab opened for the owner with capture off. The two neural samples were generated locally and reviewed for intelligibility.
- `npm run typecheck` passed. `node --test test/model-routes.test.ts test/voice.test.ts` passed 5/5. The voice tests cover saved routes, invalid voice names, missing weights and a loopback provider that must request confirmation. `RIG_SPEECH_TEST=1 HARNESS_NODE="$(command -v node)" swift test --package-path mac --filter nativeVoice` built the app and passed 2/2. The native daemon test resampled synthesized input, transcribed a question, used selected checkpoint context and generated audio. No test spoke through a physical output device or used a physical microphone.
- Open observations include revised physical voice quality, live native turn-taking, acoustic noise and latency. That earlier build paused listening during synthesis and playback. The exercise did not change the four human acceptance items or rerun the full suite.

## Waymark verification

**20 December 2026 · Fictional organization.** See the [recorded drill](previews/waymark.html), [completed run](evidence/waymark.json), [muted voice result](evidence/waymark-voice.json), [Waymark 307-input manifest](evidence/waymark.sha256) and [reproduction guide](ENGINEERING_LOOP.md#waymark-organization-drill). The earlier adaptive manifest identifies the prior candidate. Nineteen inputs changed and nine were added. That inventory covers the Waymark sources before the voice update. Each result below describes the run that was actually observed.

| Check | Result and boundary |
| --- | --- |
| Completed drill | All 14 recorded checks passed through teardown, including removal of the unique Compose project’s containers, networks, volumes and temporary profile. The duration includes inspection. The subsequent two-tab launch adds a separate directory check and waits for an exit or timeout. |
| Runtime | macOS arm64, Node 26.5.0, Docker Engine 29.9.3. The local daemon processed real polling, SQLite state, evidence, goal and draft operations. Docker ran the organization API and PostgreSQL 17. The four Linux builds ran a fixed program with hash-checked inputs as a non-root user, without a host mount, Docker socket or network. |
| Change and release | Four distinct build runs produced waits of 6, 6, 12 and 9 s. The proposal failed two of five checks. The repair passed all five and missed the separate 8 s objective. Forty repeated virtual waits per build exercise deterministic calculation. They give no production latency estimate. A local HTTP review fixture committed one request despite a lost response. A separate lookup and SQL read found exactly one row. |
| Organization | Eight assignments survived offboarding and control restart. Seven members retained access under their grants. An independent reviewer published the runbook. Removing a contributor invalidated quorum. A duplicate page was ignored, conflicting replay rejected, missing sequence flagged and withdrawn service evidence hidden. A controlled relay connects the two profiles. |
| Defects found | The team client excluded supported intake operations. The browser directory read only the offline projection, hiding Waymark despite current access. Added the bounded intake routes, a live directory and expiry checks. On a new inspection run, Chrome opened the eight assignments and reviewed runbook through the central profile and showed WM-31 and WM-92 in the private profile. The board remained visible after 5.4 s and cleared on blur. |
| Interface | The installed browser grouped four identical map warnings, showed service hops one through three, displayed release limits and kept long IDs expandable. At 390 px the inspected release view had no horizontal overflow. See [captured screens](UI_DESIGN.md#adaptive-plans). |
| Focused checks | TypeScript passed. The initial team and goal run passed 27/27. The directory batch passed 22/22, including central TLS and real browser focus and authority loss. After adding in-flight revalidation, the two affected files passed 13/13 including a role change between read and delivery. Counts overlap. The full suite was not repeated. |
| Native | `swift test --package-path mac --filter TeamDirectoryTests` built the client and passed the selected test for valid, expired, oversized-duration, wrong-context, wrong-scope and duplicate results. Native interaction remains unobserved in this exercise. |
| Speech | Local speech generation supplied a fake WAV microphone in Chromium 159. The transcript was editable before Send. A local answer included five or 5, the microphone track closed and muted audio finished. The [physical check](ENGINEERING_LOOP.md#check-physical-voice) remains open. |

**Acceptance remains 27 of 31.** This exercise supplies automated evidence only. No participant was timed. DOC-2, ACCESS-1, OPERATE-1 and QA-1 remain open. No live provider, production identity, agent shell, autonomous code edit, external pull request, rollout or rollback was exercised.

## Adaptive build verification

**20 December 2026 · Local and controlled candidate.** The owner authorized implementation and gap review with one lead and three contributors. The [run record](evidence/adaptive-build.json) and [298-input manifest](evidence/adaptive-build.sha256) identify this working tree on `76a7fa3`. The prior 268 inputs matched before implementation. The new inventory includes 29 changed and 30 additional inputs. It reflects the last targeted corrections. Earlier checks used the source available at that step. Counts overlap.

| Check | Observation | Limit |
| --- | --- | --- |
| Node regression | `npm test` ran 192 cases. 189 passed, one terminal rehearsal failed and two opt-in tests skipped. | Compose ran separately. The hardened Docker guest trial was skipped. No second full run. |
| Terminal correction | Extra private command help pushed the Relay marker outside the 110×22 walkthrough screen. Restricted project commands to eligible contexts and kept Relay help visible. All eight cases in `node --test test/walkthrough.test.ts test/studio.test.ts` passed, including the failed rehearsal. Final typecheck passed. | Automated rehearsal records no human evidence. |
| Adaptive contracts | The [12 integration cases](../test/goal-integration.test.ts) passed in the broad run. They cover plan revision and recovery, graph freshness and relinks, selected roots, event redelivery, controlled comparison, skill drift, delivery, service identity, cross-source discovery, Git reuse, deletion and provider priority review. | A focused run first expected an empty intake list on loss of permission. The test now requires the field to be absent. No real provider credential was used. |
| Browser | [10 groups](../scripts/verify-browser.mjs) passed with `--adaptive` against an installed local profile in Chromium 159. Captures include a [goal](previews/adaptive-goal.png), [map](previews/adaptive-map.png), [390-pixel map](previews/adaptive-mobile.png) and [delivery review](previews/adaptive-delivery.png). The check saved a report, compared fictional sources, reviewed a skill, observed a pause after drift and compared deliberately mismatched rehearsal outcomes. | An input named `dataset` had hidden the form metadata, blocking submission. Reading the form attribute directly fixed it. The test also now selects the specific Open Files button. Supplied failures are simulated evidence. |
| Mac and continuity | Swift built. Of 38 discovered cases, 27 passed and 11 gated cases skipped. A separate `privateThreeClientInterrupt` run passed. A browser revision invalidated the Mac review. A fresh preview succeeded. Studio, browser and Swift shared the disposable daemon. The final Mac build also passed two targeted checks for Investigate scope and draft recovery. | Bridge evidence excludes native visual acceptance, real sleep, physical voice and an attended accessibility run. |
| Install and service | Locked inventory passed for 100 packages including 14 in the server lock. Staging verified 69 runtime packages, Mac bundle assets, installer and Studio. An offline unprivileged Linux arm64 container on Node 24.24.0 preserved work on restart. The separate Compose replay, two-device scope and archive test passed. | Staging and Linux preceded the final menu and help corrections. No packaged GUI launch, signing, production failover or external service trial. |

**Gap review.** The implementation passes addressed stale review and relink scope, partial evidence, request reconciliation, wrong-task skills, source selection, draft presentation and packaging. The browser and terminal checks exposed the additional issues above. The last client comparison also found that Investigate offered private commands on ineligible Mac projects. It now hides them, preserving the selected scope without widening the request. See [remaining gaps](ADAPTIVE_EXECUTION.md#remaining-gaps) for capabilities outside the demonstrated paths. No independent worker authorization, generated code execution, checkout writes, provider PR, CI run, deployment or rollback was performed.

**Human evidence is unchanged.** The approved baseline remains **27 of 31**. DOC-2, ACCESS-1, OPERATE-1 and QA-1 stay open. Preserve the keyboard result and six missing observations covering uncoached timing and errors, VoiceOver, Reduce Motion, installed input composition, reopening the draft and actual OS restoration. [Outstanding acceptance](#outstanding-acceptance) remains authoritative.

## Engineering work and private learning

**20 December 2026 · Local and synthetic follow-up.** Read the [procedure and design rationale](ENGINEERING_LOOP.md), [results](evidence/engineering-loop.json) and [268-file manifest](evidence/engineering-loop.sha256). This records the final inputs including corrections on top of `76a7fa3`. The integration lead ran one broad Node suite and targeted checks. The runs overlap and reflect different points in the repair cycle. They are not additive.

| Area | What was exercised | Boundary |
| --- | --- | --- |
| Assignment, page and code review | [RPC integration](../test/adaptive.test.ts) opened separate sessions from a loopback feed, inspected the initial diagnosis, completed the PRD stages, refused unrun testing and invalidated decisions after a new file edit. Restart deduplicated deliveries. Conflicting IDs stopped the feed. Mixed service reads returned independent fixture records. | Private drafts and declared findings with synthetic CI. No checkout apply, generated test execution, external acknowledgement or proof of root cause. |
| Preferences and promotion | [Service tests](../test/team-work.test.ts) covered duplicate devices, overlapping teams, reviewer authority, suppressed peer information, six independent people, withdrawal, fresh consent and offboarding. [Restoration](../test/restore.test.ts) passed all three tests, preserving private draft bytes while clearing consent, counts and reminders. | Voluntary procedure IDs in a shared project. No automatic sharing or cross-project inference. |
| Managed delivery | [TLS and Chrome](../test/central-setup.test.ts) passed seven tests including preview, explicit contribution, withdrawal, confirmed assignment, focus loss and loss of access. [PostgreSQL service](../scripts/verify-service.ts) exercised the team threshold, approval, withdrawal, migration and recovery with 20 devices, four teams and two organizations. The 40-concurrent burst had 55.08 ms p95. | Native board controls compiled. The native shared-board consent flow was not driven end to end. No new sustained load run or production capacity claim. |
| Browser and model routing | [Chrome](../scripts/verify-browser.mjs) passed 22 checks at desktop and phone widths with local voice. [Installed Settings](../scripts/verify-engineering.mjs) ran without built-in models, exercised seven gateway routes, fixture discovery, a draft-only settings suggestion and incoming page review through a request for changes. [Protocol tests](../test/model-routes.test.ts) covered compatible and Ollama endpoints, disabled restart, stale edits and refused redirects. | Protocol doubles, synthetic WAV and media headers establish routing. No real company model, media comprehension or live site was tested. The first extended driver dismissed the unsaved-form exit prompt. Explicitly discarding its own unsaved sample allowed the check to pass. |
| Mac and Studio | The private and WebKit run reported 31 executed test cases and seven skipped cases. Separate targeted runs passed for [three clients](../mac/Tests/HarnessMacTests/AdaptiveTests.swift) and [generated voice](../mac/Tests/HarnessMacTests/NativeVoiceTests.swift). The [AppKit probe](../mac/Tests/GuideProbe/GuideRunner.swift) confirmed one-shot actions, changed log outcomes and all seven roles in ephemeral native Settings. | No physical microphone or listening test. Template history and deletion were checked via RPC. The AppKit probe exercised changed outcomes without driving every teaching button. |
| Installation and folder access | The native helper built and a scoped read, linked-file exclusions, changed bytes, import and revoke passed. The [offline package](../scripts/verify-package.mjs) verified 69 runtime packages, the signed Mac bundle and Studio. [Linux arm64](../scripts/verify-linux.mjs) ran unprivileged without networking on Node 24.24.0 and preserved IDs and saved work after restart. | Folder confinement was exercised on the Mac. Linux verified installation and continuity only. The offline package check preceded final presentation and test edits. |

**Corrections.** The initial Node run reported 175 passes, two failures and two skips out of 179. A missing proof for previously consulted CI records hid the inbox reason. Retaining a reference-only record fixed the lookup without saving the source payload. The new membership test had an undefined role field that canonicalization correctly refused. The ten affected checks passed after repair. A further 19 targeted checks passed for provider routes, adaptive work, storage, Studio and voice. The separate Docker test passed. Guest execution stayed disabled. TypeScript, Swift and inventory checks passed after resolving type narrowing, actor isolation, a file comparison and the workspace view compilation issue.

**No human verdict changed.** The approved baseline is still 27 of 31. DOC-2, ACCESS-1, OPERATE-1 and QA-1 remain open. See [outstanding acceptance](#outstanding-acceptance). Credentials, employer projects, the prior practice profile and attended results were not used.

## v1.3 integration review

**20 December 2026 · Local and synthetic candidate.** The Codex integration lead exercised all five [approved batches](EXECUTION.md#delivery-board). See the [machine-readable report](evidence/v13-integration.json), [238 input hashes](evidence/v13-inputs.sha256) and [current capabilities](FEATURE_STATUS.md). The working tree is based on `76a7fa3`. The manifest digest is `5c53f50fc3e42a0a6618710da849125eb1cc78653d15b6bf7f1b868493070c80`. Run `shasum -a 256 -c docs/evidence/v13-inputs.sha256` from the project root to compare files. The manifest identifies the resulting candidate after focused corrections. Earlier checks apply only to unchanged paths or the portions tested again.

### Results by workflow

| Expected behavior | Observed result and limit |
| --- | --- |
| Keep projects, sessions and documents separate | [Browser](../scripts/verify-browser.mjs) passed 22 checks in Chrome 159 at 1360×920 and 390×844. Swift and Studio shared a disposable daemon, restarted, retained distinct drafts and refused a stale suggestion. The field, key loop and offscreen capture checks passed separately. The corrected key loop includes Files and Activity. Capture now waits for the real briefing and rejects a launch error banner. |
| Work on a new ticket through an interruption | [Three-client test](../mac/Tests/HarnessMacTests/AdaptiveTests.swift) used a private feature with a 5 MB request and 1 MiB contract. After a Relay page, Mac reopened the same file and session. [Chrome](../scripts/verify-continuity.mjs) edited that draft. Studio showed the diff. Mac refused a stale proposal, saved the fresh document and verified the checkout contained only its unchanged input. [Daemon checks](../test/adaptive.test.ts) varied limits, corrected stale evidence, checked a missing log and fenced cross-task reuse. The new ticket uses imported observations. An independent live-source investigation is outside this result. |
| Share only reviewed work | [Harbor](../scripts/org-lifecycle.ts) passed 11 lifecycle, 12 knowledge and 10 incident checks across the three rehearsals. Only the Routing handover ran through completion. The [TLS test](../test/central-setup.test.ts) confirmed an on-call assignment in Chrome, checked that preview alone made no change and denied a stale response after a handoff. It cleared the board on blur and revocation and refused generic RPC access. [Board tests](../test/team-work.test.ts) covered two organizations, a second device, role loss, conflicting grant revisions, reviewed correction, withdrawal and restoration. Preferences stayed local. |
| Guide or navigate a Mac window | The [AppKit probe](../scripts/verify-guide.mjs) pressed no global keys. It registered real task controls only with Guide open, highlighted Documents and selected that tab through a single-use grant. It refused Stop, replacement, hidden controls, a changed scope and focus loss. An early WebKit attempt contacted an isolated loopback listener before the policy callback. Blocking raw inputs before WebKit fixed this. The containment test observed zero connections on unauthorized URL and hostile HTML probes. Only two fixed practice pages can load. General web and proxy behavior were not tested or enabled. |
| Install and recover | The packaged local installer, Studio, signed local Mac bundle, assets and inventory passed with 69 runtime packages. The Linux check used staged packages, arm64 Node 24.24.0, no network and an unprivileged account. The TLS exercise used a separate synthetic profile. SQLite interrupted all ten migration boundaries. Local recovery took 40.1 ms with five refused copies and all 13 receipts and fences retained. Independent whole-profile recovery took 7.3 ms. [Rotation](../test/restore.test.ts) preserved private source bytes and cleared learning, choices and schedules. No fresh Linux download, x64 or public distribution check. |
| Talk to Rig | Native tests used generated speech, local recognition, a grounded model response and synthesized PCM. Chrome used recorded audio, muted playback, automatic resumption and interruption. These runs cannot establish physical microphone quality, speaker output or natural turn-taking. |

### Regression and measurement

- On Darwin arm64 with Node 26.5.0, the integrated Node run recorded 170 passes, two failures and two skips. The failures exposed an incorrect error code after revocation and an obsolete terminal prompt expectation. An independent incident exercise also caught “Triage INC-42” narrowing to the wrong project. After fixes, all 22 tests in the four affected files passed and all ten incident checks passed. The extended TLS path passed five checks. The Docker skip ran separately and passed. Guest execution stayed off. Type checking, editor bundle and dependency inventory passed. There was no second full-suite run.
- Swift ran 32 checks with five conditional skips. The five passed in separate processes, along with the three-client test and standalone Guide probe. The diagnostic panel needed to wait for the window to regain focus and scroll the control into view after reopening. The private reading cleared on order-out. The CLI test runner could not establish foreground occlusion for Guide, so a disposable AppKit host ran the real lifecycle instead. Production visibility checks stayed enabled.
- With two concurrent streams and 24 samples, the native switch proxy initially reached 181.6 ms p95 including two display callbacks. Registering navigation markers only while Guide is open brought it to **141.7 ms**. The accessibility control alone took 131.8 ms p95. Key to forced glyph layout took 5.3 ms p95 or **20.1 ms** including callbacks. WebKit reported hidden visibility. Neither proxy measures physical pixels or proves accessibility. Idle offscreen session switching measured 1.5 ms p95.
- PostgreSQL 17 verified migrations, rollback, independent recovery and 20 devices across four teams and two organizations. A burst of 40 had 51.13 ms p95. The simulated recovery took 19 ms and lost one label change 285 seconds old. It rejected late writes and the stale cursor. The first lifecycle load overlapped other checks and failed one of 45,501 sent requests. The cause is unconfirmed. An isolated run sent 54,984 of 66,000 scheduled requests with zero failures and zero incorrect responses. Busy clients skipped 10,758 slots and the driver was late for 258. The highest window p95 was 45.99 ms. These figures cover lifecycle reads only.
- A separate private ticket requested 9 MB against a 3 MiB limit. With only selected synthetic findings, local Qwen identified the conflict (9,000,000 vs 3,145,728 bytes) and declined to name an unknown deployer. Its first suggested edit copied the instruction. A first prompt revision omitted the test. A worked example and a guard against literal copies of common directives corrected this case. The unaccepted draft added a test one byte above the limit, used thousands separators and left the expected result unstated. No document was created. Type checking and all four [voice checks](../test/voice.test.ts) passed with local inference enabled. The package and three-client runs predate this focused correction. This single example cannot establish general quality.
- The frozen discovery panels found all expected top-three records and capabilities on 24 and 18 cases. The separate in-memory index recorded 1,161 lookups with no failures. The earlier [private retrieval comparison](evidence/private-comparison-2026-12-20.json) remains below the harder threshold at 107 of 120 complete BGE matches, with 14 incorrect answers on 24 unanswerable cases. No fresh blind evaluation or model promotion occurred.

### Outstanding acceptance

The v1.2 baseline remains **27 of 31** and 10 of 12 workflows. DOC-2, ACCESS-1, OPERATE-1 and QA-1 remain in review. V05 and V10 stay partial. Preserve the [attended results](#attended-walkthrough-review) and the subsequent [keyboard check](#keyboard-navigation-follow-up). For the remaining six observations use an uncoached participant for timing and errors, then collect VoiceOver, Reduce Motion, installed input-method composition, reopening that draft and genuine OS restoration. Record prior practice exposure and the actual sleep and accessibility conditions. Keep private results outside the repository. The [human procedure](UI_TESTING.md) and separate decisions still apply.

## Assistant study 05 checks

**Offline prototype only · 20 December 2026.** Focused headless Chrome checks opened [study 05](previews/assistant-study.html#adaptive) from a local file. They covered the three layouts, retry budget, interruption and draft return, incident time ranges, decision inbox, project filters, private preference and undo, sample edits and diff, reduced motion, simulated voice, cancellation and reload. No external requests were observed. A header overflow at 320 CSS pixels was corrected. Targeted resize checks then passed down to 320 pixels. Review follow-ups verified mixed-task refusal, long prompt preservation, unsaved memory notes and keyboard focus during progress updates.

This checks fictional interactions only. It does not establish native behavior, learning, microphone access, model quality, live file access, browser control, human acceptance or a new product verdict. No full suite rerun.

## Synthetic build · 20 December 2026

**Result.** The [local Relay workflow](lld/RELAY.md) ran across the real terminal process and Swift client model. A daemon restart preserved the feature checkpoint draft and the separate unsent incident update. With the Mac still holding suggestion A, a terminal reply advanced the thread to 2. The daemon refused A, accepted a newly inspected suggestion B once and left document revision **2** with an attached, open discussion at **3**. The [native test](../mac/Tests/HarnessMacTests/RelayTests.swift) checks the exact replacement and the digest after reopening. The web tracker is a separate offline application.

**Build under test.** Local `main` working tree based on `76a7fa3`, including the additions in this checkout. Darwin arm64, Node 26.5.0, SQLite 3.53.3, Swift 6.4.4, Apple WebKit and loopback Compose with PostgreSQL 17. Disposable synthetic profiles only. Fresh IDs are randomized. The [fixture sources](../fixtures/lab/seeds.ts) select deterministic data. The initial Relay run used no remote model, real connector, company repository, guest execution or worker. Subsequent authorized local trials are recorded below.

**Historical v1.2 verdict.** The review found passing evidence for **27 of 31** approved items within the synthetic scope. DOC-2, ACCESS-1, OPERATE-1 and QA-1 remain in review. All 76 transport comparisons passed. Of 12 workflows, 10 passed and V05 and V10 still need live Mac observation. [Rig.html](../Rig.html#tracker) lists evidence by item and keeps two deferred decisions separate. An implementation result here grants no new production, worker or distribution permission.

### Local product checks

These checks followed the owner's additional authorization. [Feature status](FEATURE_STATUS.md) distinguishes user-input features, test doubles and unfinished production work. All verification used fictional content, disposable profiles or local model weights.

- **Current browser.** The [installed browser test](../scripts/verify-browser.mjs) passed **21 of 21** checks with `--voice` using Chromium 159.0.8154.108 at 1360 × 920 and 390 × 844. It covered saved-work navigation, keyboard selection and cancellation, Unicode discussion anchors, draft protection, private revisions, MCP refresh and feedback, six approved Relay reads, dark reports and separation of public results from private tasks. The run rejected foreign requests and page errors. A synthetic microphone file produced a spoken answer grounded in the test checkpoint (Kai Liu). Muted playback ended before the microphone reopened. Escape released it. A separate simulated blur released dictation and restored locked attachment and auto-send controls. This exercises the transition to turn two. The five-turn cap is a configuration limit.
- **Native speech and rendering.** [Swift audio tests](../mac/Tests/HarnessMacTests/NativeVoiceTests.swift) converted 44.1/48 kHz input to bounded 16 kHz PCM. Generated speech ran through local transcription, an explicit checkpoint, Qwen3 and a synthesized WAV. The model named Kai Liu. The next prompt started empty. A deployment request caused no inference or checkpoint change. The test did not use a physical microphone or play the WAV. A task-switch test caught an out-of-range SwiftUI row after clearing Assistant choices. Rendering captured items fixed the crash and the [workspace test](../mac/Tests/HarnessMacTests/WorkspaceStudyTests.swift) passed. The local ad-hoc bundle launched and passed strict signature verification. A clean staged build ran its own `--check-resources` entry point from an unrelated directory, located the microphone description and embedded editor and matched all three asset hashes. The [WebKit input test](../mac/Tests/HarnessMacTests/EditorInputTests.swift) passed after this packaging change. Skydive recognized Rig but Computer Use did not have permission to operate its window.
- **Discovery and retrieval.** [Five discovery tests](../test/mcp-manifest.test.ts) covered both entry points, real loopback metadata, protocol variants, ranking changes and stale authority. A task remained readable during revocation. Live project checks blocked discovery, and regrant invalidated feedback. [Private search](../test/local-search.test.ts) passed two isolated daemon tests for eligible heads, stale excerpts, revocation, profile separation, drafts and linked evidence. Secret filtering is heuristic. No employer endpoint or production credentials were used.
- **Portability.** The [Linux arm64 check](../scripts/verify-linux.mjs) used cached Node 24.24.0, 69 staged runtime packages and an unprivileged, read-only-root Docker container with no host mounts or network. It exercised the local HTTP launcher, Studio, checkpoint, document, MCP and persistence across restart. It did not cover clean network bootstrap, x64, central mode or a graphical Linux browser. On Mac, 19 integration tests covering installer, central setup, voice, selection and Relay RPC passed, along with strict TypeScript and the staged package check.
- **Interface alignment.** [Compare ten screens](previews/compare.html) from the installed clients and the approved study. Offline Chromium loaded both images for each screen, switched layouts and checked horizontal fit at 1490 and 390 px. The Mac views are [offscreen renders of the native root](../mac/Tests/HarnessMacTests/WorkspaceStudyTests.swift). Studio shows real PTY output rendered with its ANSI colors. With Chromium configured for a light system preference, eight tracker routes and the comparison page opened dark with no horizontal overflow at 1400 × 900. All ten image pairs decoded. These are visual comparisons, without a pixel-equivalence claim.
- **Earlier voice-disabled run.** The [browser exercise](../scripts/verify-browser.mjs) passed **13 of 13** checks in Chromium 159.0.8154.108 with a disposable voice-disabled launcher, 1360 × 920 and 390 × 844 viewports. It covered session privacy, project and task creation, checkpoint and document persistence, comment lifecycle, unsent question protection, optional Relay, an over-budget simulation, temporary document adjustments, returning to an unsent incident draft and report isolation. No foreign requests or page errors were observed. Two [Studio tests](../test/studio.test.ts) passed, with separate 96 × 28 and 48 × 16 terminal checks. Six focused Swift tests passed and the compiled Mac app launched with a disposable Relay profile. The staged package check verified 69 runtime packages, bundled Mac resources, installer startup and Studio operations. Strict TypeScript passed.
- **Voice after the redesign.** A spoken question about an attached incident initially opened the task picker. The browser now distinguishes attached questions from navigation while still blocking action requests. A generated microphone file went through the capture worklet and local transcription. The local model returned the fictional engineer named in the saved test checkpoint, Kai Morgan. The muted browser started playing a 149,704-byte synthesized WAV. A subsequent briefing left an unsent question intact. Physical sound quality remains untested.
- **Installer.** On Darwin arm64, an isolated home without Node on PATH fetched and verified the pinned Node 24.24.0 archive, installed 75 packages with scripts disabled and opened and closed a working local daemon. [Two installer tests](../test/install.test.ts) checked workspace restart, persisted checkpoint state, session rotation, denied host, origin and cross-site requests, disabled AI and failed login. [Six setup cases](../test/central-setup.test.ts) exercised the real launcher with loopback TLS and a test CA, hidden projects, wrong credentials, rejected redirects, server trust and changing device identities. A switch between first authentication and the daemon's first open was rejected before project reads. Tokens were absent from the captured output and profile. `npm run verify:package` also exercised the staged installer and terminal from an unrelated folder.
- **Live browser.** Ad hoc Playwright in local Chromium drove `./install --local --voice --no-open`. It created a project containing literal angle brackets, an incident task, a checkpoint, a design revision, comment, reply and resolution. Reopening recovered the discussion and checkpoint. Further checks covered a user-edited proposal, approval to revision 3, no-op saves, leading blank lines, unsaved navigation and 375 px layout. All eight report sections rendered at desktop and mobile sizes. The authenticated Stop Rig control closed the test launcher.
- **Voice.** A generated question about the on-call engineer went through Chromium's file-backed microphone, AudioWorklet capture, local Whisper, an attached checkpoint, Qwen3 0.6B and macOS speech. Both manual submission and Send after recording worked. The model returned Kai Morgan for INC-42. The muted browser fired a playback event for a 131,128-byte WAV. Previewing an answer left the saved checkpoint intact. Physical input, audible playback and natural conversational quality remain unverified. [Offline input checks](../test/voice.test.ts) covered bad headers, limits, injected roles and closure. One local rewrite repeated the passage and was suppressed. Four short follow-up examples changed requested details about storage, retries, ownership and duration. This is a smoke check, not a generation benchmark.
- **Client audit.** Studio and the Mac client stopped inserting fictional voice prompts. Studio still points to browser voice. The later Mac release adds native recording. Task selection uses actual projects and titles. The exact RFC alias, incident templates, scripted suggestions and specific retry actions remain lab-scoped. Eleven targeted terminal and RPC tests and two Swift checks passed during this update. Strict TypeScript passed across the workspace.
- **Harbor.** [Lifecycle](evidence/harbor-lifecycle.json) passed 11 checks with four teams and twelve engineers. Two revoked devices lost access while the original work and audit evidence remained. Nora used an earlier permitted copy for a distinct handover reviewed by Maya. Ten assignments stayed queued. [Knowledge](evidence/harbor-knowledge.json) passed 12 checks including duplicate evidence, scoped provisioning, promotion and rollback. [Incident](evidence/harbor-incident.json) passed ten checks. For 100 distinct scans and 108 attempts per release, notification counts were 100, 108 and 100. Replaying the eight retries after restart produced no extra rows. The page and releases were fictional.
- **SAFE-2.** Independent source review, 14 host and trial tests and the owner-authorized [schema 2 guest run](evidence/worker-isolation-gate.json) covered pre-start rejection, 44 positive checks and eight negative detector proofs on Docker Desktop 29.9.3. The first run failed on the read-only detector. An unprivileged open returned EACCES while the privileged control saw EROFS on the same protected mounts. A targeted regression preserves failed-write requirements and rejects unexpected differences. The successful run used three isolated attempts for two bounded calculations, simulated loss before publication and rejected duplicate and stale handoffs. The reported containers were cleaned up. This did not kill a running agent or test arbitrary agent code. Worker authorization remains disabled.
- **Private retrieval.** [Frozen comparison](evidence/private-comparison-2026-12-20.json) used 144 queries in 48 families, 140 passages, four teams and separate on-device processes. All required evidence in the first three results and correct abstentions are distinct outcomes.

| Method | Complete matches out of 120 | Correct abstentions out of 24 |
| --- | ---: | ---: |
| Exact identifiers | 18 | 24 |
| Lexical | 95 | 13 |
| MiniLM hybrid | 103 | 13 |
| BGE hybrid | 107 | 10 |
| BGE with MiniLM reranker | 67 | 10 |

BGE's paired gain was 10 percentage points over lexical retrieval with a family-bootstrap 95% interval of 4.24 to 15.93 points. It missed the 108 required matches and increased false responses. No alternative was promoted. [Three validation cases](../test/private-comparison.test.ts) passed. The report retains the source hashes at measurement time. Subsequent TypeScript annotations in the comparison driver and identifier helper did not change ranking logic.

A separate [scale run](evidence/model-scale-2026-12-20.json) checked 612 exact scans of synthetic 384-dimensional int8 vectors at 10,000, 100,000 and one million candidates. All 3,060 returned positions matched the oracle. The million-vector warm p95 was 634.59 ms with full eligibility and 2.87 ms with 0.1% eligibility. This measures exact scanning on one Mac. It does not validate approximate indexing or production search latency.

### Earlier Relay integration

**What changed during the review**

- **WORK-2 passed.** [Studio](../src/studio.ts) and the [Mac inbox](../mac/Sources/HarnessMac/RigWorkspace.swift) expose the project's reason for attention and per-principal unseen state. An in-process accessibility press on a visible row matched the project, DEV-284 and its blocked status. Rig restored both the blocker and the saved next step. The separate [service exercise](../test/teams.test.ts) kept the archived case reachable after 101 more jobs.
- [Private resolution](../test/resolution.test.ts) used a real daemon, private socket, disposable HTTP service and independent ledger. Six retained cases paged as five plus one without disclosing the seventh. Ordinary RPC and the CLI receive no references. Scope changes during delivery, stale generations, a missing receipt, expired decisions and replay after a lost reply all failed closed. Restoring a credential after a failed check required a fresh review. A view-only identity could not read the final proof. No case markers appeared in daemon logs or local storage. The [Swift bridge](../mac/Tests/HarnessMacTests/ResolutionTests.swift) opened the [archived fixture](../fixtures/lab/resolver-daemon.ts), verified a negative receipt, confirmed once and observed an empty list. This last result exercises transport and state, without a human clicking the resolution sheet.
- [Task context](../test/context.test.ts) now separates a last-observed Git branch and revision from fictional CI references. A new grant requires a new read before approval. Stale seen tokens cannot clear a newer checkpoint. Blockers survive acknowledgement. A mismatched session cannot read a draft. A revoked source disappears from the active summary and saved fixture references.
- [Session resume](../src/rpc.ts) reads an existing authorized session in one transaction. The Mac sidebar remembers identifiers. Both clients reload the checkpoint, flow drafts and document list under the current context. No old provider output is restored. A new session still uses the ordinary mutation and recovery path.
- [Document tests](../test/documents.test.ts) cover Unicode selections in newly created paragraphs, stable server-assigned block IDs and isolation of drafts. The native editor preserves an explicit save during composition and protects unsaved comments when switching.
- [Sync audit](../test/sync-audit.test.ts) exercised lost and missing acknowledgements across restart. A pre-send record prevents blind replay. A mixed queue of 161 invalid legacy labels left the valid registration and incoming archive usable. The [two-device test](../test/docker-sync.test.ts) exercised private linking, detach, fresh relink and a remote archive. Archive denied relink and preserved a private draft. A substituted or missing team journal blocked reopening.
- [Operations checks](../test/operations.test.ts) distinguish artifact, deployment, rollback, flag state and observed customer traffic. A previous resolution requires a matching incident and independent verification. Missing, non-numeric, ambiguous and misaligned metrics cannot establish a comparison. The default fictional rollout leaves exposure unknown. Positive flag, traffic and history observations came from test-only data.

### Test record

| Check | Evidence |
| --- | --- |
| TypeScript and client entry points | `npm run typecheck` passed. Invoked `./rig daemon`, `./rig studio`, `./rig lab cases` and the stdin bridge. In an interactive terminal Sam resolved through the synthetic directory, GUS ranked the tracker first, a two-branch investigation returned DEV-284 and relay-a7, and the Media impact check identified the changed upload limit. |
| Node tests | **133 distinct local cases** passed in one `npm test` run with zero failures. Of 135 cases, two were opt-in. Docker passed separately and the guest remained off. After final access and confirmation changes, the nine affected team, recovery and resolution tests passed with a fresh TypeScript check. |
| Routes | [Lab tests](../test/lab.test.ts) passed **76 source comparisons** across four transports, covering 12 North, six Media and one Relay scenario. Each Relay route also passed [two-client dispatcher replay](../test/relay-rpc.test.ts) with a reopened store. The native cross-client test uses mixed transport. |
| Mac app | `npm run bundle` and `swift build --package-path mac` passed. The integrated [Swift suite](../mac/Tests/HarnessMacTests) passed 16 enabled tests with Mac and WebKit support. Two idle diagnostics and the visible native test run separately. The additional archived-resolution bridge test passed on the final daemon. No microphone or user study. |
| Storage | [Migration tests](../test/storage.test.ts) interrupt each of seven commits, verify a consistent backup with an outstanding WAL, preserve archived history and block an unrecognized checksum or older writer. A private pre-upgrade registration was excluded after sharing a new alias. [Crash test](../test/interaction.test.ts) verifies a competing daemon cannot take the lock and a SIGKILL preserves a Unicode selection. |
| Identity and knowledge | Eight checkout tests cover folder and Git metadata swaps during a read, inherited grant denial, redirected refs, unsafe paths and return to an earlier revision. [Claim tests](../test/approvals.test.ts) cover stale and tampered evidence. [Catalog tests](../test/lab-catalog.test.ts) cover support, drift, expiry and bounded preferences. The [two-client check](../test/workspace.test.ts) rejects stale votes even when both datasets expose the same capability. [CI checks](../test/review-ci.test.ts) distinguish a missing suite from failed or contradictory attempts on the same revision and withhold conclusions for incomplete evidence. |
| Team service | `npm run test:docker` passed separately on a unique disposable stack with loopback-only publishing. Verified per-project sharing, two-device visibility, role denial, feed replay, v2 registration and lifecycle, task expiry and archive. [Device](../test/teams-device.test.ts), [server](../test/teams.test.ts) and [frozen import](../test/teams-migration.test.ts) tests cover fences, scoped snapshots, lost outcomes, authorization changes and an independent inert ledger. The fixture uses per-organization PostgreSQL aggregates. No live migration was attempted. |
| Optional inference | [Scripted SDK comparison](../test/model.test.ts) passed 20 cases against the loopback OpenAI-compatible stub, with zero transport violations. Includes delayed, cancelled, stale and malicious responses. No weights, inference account or tool execution. |
| Packaging | `npm run inventory` verified 100 locked packages, 14 also in the server lock, 25 platform skips and 13 editor contributors. [Private staging](../scripts/verify-package.mjs) checked 69 production packages and three Mac resources, launched the copied daemon, ran Studio from an unrelated folder and verified a 6-second simulation, RFC creation, CI lookup and acknowledgement. Binary format and permissions were checked. No installer, signing, GUI launch or distribution. |
| Safety | Independent source review of the inert fixture and 11 host and evaluator cases covered private scratch controls, bounded evidence, pre-start denials, runtime identity, detector failures, collision and symlink handling. A failed control now stops subsequent trials. The later bounded Docker experiment is described under [local product checks](#local-product-checks). |

**Corrections during integration.** Fixed the pre-existing parser errors, an incorrect workflow insert, nested evidence response, file creation mode and a terminal input race that discarded commands during startup. The team snapshot now returns ordinary JSON records. A composition update could replace an explicit Save with an autosave. The updated editor preserves the review request and the [WebKit regression test](../mac/Tests/HarnessMacTests/EditorInputTests.swift) passed. Only affected checks were repeated after these fixes.

### Recovery and access

- The [terminal](../test/checkpoint.test.ts) and [Mac](../mac/Tests/HarnessMacTests/CheckpointTests.swift) recovered five editable checkpoint fields across competing versions. A draft rebase retained independent changes, applied an explicit choice to collisions and rejected changed versions. Replaying its acknowledged ID did not apply it twice.
- The [local restore](../test/restore.test.ts) refused copies from before withdrawal and before deletion, an interior gap, a changed interior fence and a missing seal. With a surviving independent seal the eligible copy rotated its generation, kept 13 of 13 receipts and fences and recovered one eligible private draft. The integrated run measured 30.8 ms from closing the writer through the first restored draft read including the refusals. Snapshot preparation was outside this interval. A second exercise discarded the entire synthetic working profile. With a separate surviving seal and matching closed copy it took 8.8 ms to recover the draft and receipt. The original checkout was unavailable, grants were empty and an attempt without an independent seal failed. Simultaneous loss of all independent records remains unrecoverable by this procedure.
- The [service rehearsal](../test/team-recovery.test.ts) simulated a 300-second-old backup, independent access history and an inert ledger. Recovery took 4.13 ms in memory. One label change from 285 seconds before shutdown was lost and the obsolete alias was withheld. The new incarnation rejected old writers, delayed sends and revoked access. The resolver reconciled two uncertain actions with one total simulated effect. This one-organization exercise excludes PostgreSQL failover and complete loss of both stores.
- [Access tests](../test/access-loss.test.ts) withdrew access during paginated discovery, including immediate regrant. Cross-profile calls failed, restricted draft sources stayed withdrawn on restore and unrelated drafts survived. Checked synthetic markers in local files, backups and restricted CLI output. The [view route](../test/managed.test.ts) also rejected withdrawal during the metric read. The actual Swift client received the online-only queue value over a private socket. [View state tests](../mac/Tests/HarnessMacTests/TransientMetricTests.swift) rejected malformed, mismatched and 1,300 ms late data, invalidated displayed values and kept unrelated edits. An offscreen AppKit window test exercised focus, hiding, minimization, simulated sleep, session changes, close and pending responses through injected notifications. A subsequent live panel confirmed that hiding the window cleared the pending read and the displayed value, including its accessibility text on return. Actual sleep, OS restoration and terminal history observation remain open.

### PostgreSQL and service rehearsal

The [operational check](../scripts/verify-service.ts) ran against PostgreSQL 17 on a unique disposable Compose stack. The database had no published port. Only the control service on loopback accepted requests. The command removed its stack and volumes on exit.

- [Migration tests](../server/check-migrations.ts) created a separate test database, ran concurrent bootstrap and restart, and rejected a modified checksum, a future version, an incompatible writer, an invalid date and table drift. An injected exception before commit rolled back the schema change on populated legacy records. A subsequent upgrade preserved the owner, project event and unresolved job without inventing a device identity. The existing team fixture shape also upgraded. This proves transaction rollback under an exception. A forced database process crash was outside the exercise.
- [Recovery](../server/check-recovery.ts) restored a single fictional organization through a replacement connection pool and reopened its separate SQLite action ledger. The simulated backup was 300 seconds old. One label update 285 seconds old was lost. The replacement returned a fresh permitted snapshot after **20 ms** of wall time. A rotated service incarnation rejected prior credentials, an older cursor and a late write. The interrupted action was reconciled as unapplied with zero counter changes. The scope is one aggregate, excluding cluster failover and the loss of the independent witness.
- Twenty synthetic devices in four teams across two organizations checked every visible and hidden project in **660 timed lifecycle reads**. Three rounds at each concurrency level had zero incorrect or failed responses. The test sampled up to two outstanding requests per device. Throughput was still increasing at the last step. No sustained saturation limit was established.

| Concurrent reads | Samples | Median | p95 | p99 | Requests per second |
| --- | --- | --- | --- | --- | --- |
| 1 | 60 | 4.77 ms | 6.47 ms | 7.49 ms | 185–211 |
| 5 | 60 | 9.61 ms | 16.09 ms | 17.39 ms | 358–469 |
| 20 | 180 | 20.53 ms | 27.26 ms | 30.16 ms | 690–861 |
| 40 | 360 | 34.09 ms | 43.51 ms | 47.10 ms | 886–985 |

#### Sustained metadata load

The [load driver](../scripts/service-load.ts) scheduled 66,000 reads over 18 four-second windows, with three seeds, two streams per device and the same 20 devices. The [measurements](evidence/service-load-2026-12-20.json) cover 72.24 seconds including drain. Of the offered reads, **51,876 were sent and verified**, with no failed or incorrect responses. Busy client streams skipped 14,124 scheduled reads without queuing or retry. No scheduled read missed the driver's lateness threshold.

| Offered mix at 1,500 reads/s | Verified reads/s | p95 for sent reads |
| --- | --- | --- |
| 70/10/10/10 | 851–904 | 42.08–52.53 ms |
| 25/25/25/25 | 1,024–1,054 | 49.32–55.89 ms |

The control process peaked at 94.16% CPU and 172.6 MiB, PostgreSQL at 144.88% and 236.6 MiB. One CPU is 100%. Each container was capped at 512 MiB, with 1 and 1.5 CPUs respectively. These results locate a limit in the tested combination of clients and services. They cannot establish a maximum for the server alone. The run used a matching local rehearsal image before the resolver changes. Subsequent changes to the image comparison and same-day evidence handling received static review only. No fixture containers, volumes or networks remained for this run.

### Workflow verdicts

The [verification matrix](lld/VERIFICATION.md#workflow-acceptance) sets a higher bar than the route comparisons. Pass applies within the tested synthetic boundary. Partial means some variants remain unverified.

| Check | Result | Scope |
| --- | --- | --- |
| V01 | Pass | test/selection.test.ts and RelayTests.swift · identical IDs, forged choices, stale turns, denied reads and preserving an existing prompt when opening voice help. |
| V02 | Pass | test/relay-rpc.test.ts · changed preview, expiration, revocation, simultaneous confirmation and conflicting reuse of an ID. |
| V03 | Pass | test/relay-rpc.test.ts and test/lab.test.ts · 6/12/8 seconds, stable event, bounded attempts, 7.5× p95, unsupported comparison withheld. |
| V04 | Pass | test/storage.test.ts, test/interaction.test.ts and test/studio.test.ts · interruption at all ten migration commits, checkpoint, selection, incident draft, and competing versions. |
| V05 | Partial | [V05-navigation passed on the revised build](#keyboard-navigation-follow-up) under the owner-approved automated check. WebKit verified title wrapping at 200%. The [attended walkthrough](#attended-walkthrough-review) recorded zoom and a verified reply. VoiceOver, Reduce Motion, composition with a system input method and reopening that draft remain open. |
| V06 | Pass | test/documents.test.ts and test/boundaries.test.ts · Unicode boundaries, movement, removed target, confirmed reattachment, independent resolve and reopen. |
| V07 | Pass | test/relay-rpc.test.ts and test/boundaries.test.ts · competing draft, reply, source and proposal changes, rejection and saved body. |
| V08 | Pass | test/relay-rpc.test.ts, test/boundaries.test.ts and test/interaction.test.ts · one winner, lost replies, receipt recovery, explicit fence in both orders and blocked late save. |
| V09 | Pass | test/relay-rpc.test.ts, test/briefing.test.ts and test/boundaries.test.ts · denied plans, dependency failure, deadline, cancellation, deduplication and visibility. |
| V10 | Partial | Revocation, regrant, profile isolation, late replies, native dismissal, private draft recovery and tmux history checks passed. The protected reading disappeared from the accessibility tree in automated checks. [Attended observations](#attended-walkthrough-review) need review for accessibility and real sleep. OS restoration was skipped. |
| V11 | Pass | test/restore.test.ts · archived review blocked, five unsafe candidates refused, one eligible draft and all 13 receipts and fences recovered with a new generation. Requires an independent surviving seal. |
| V12 | Pass | test/studio.test.ts and test/model.test.ts · manual editing without inference, scripted provider parity, cancellation, delay and hostile output. |

### Offline measurement

**Discovery quality.** The original [development set](../test/discovery-quality.test.ts) scored 20/24 on records and 20/24 on capabilities, with 18/24 joint hits. The first [independent panel](../test/discovery-holdout.test.ts) initially scored 15/18 on records, 15/18 on sources and 14/18 on both. After tuning, these two regression sets scored 24/24 and 18/18 on both measures. A separate evaluator then wrote [24 fresh questions](../test/discovery-evaluation.test.ts) using the fixture data without seeing the ranking code or prior questions. The first run found the labeled record and read capability in their respective top three for **24/24** questions. No tuning followed that result. The test now enforces a 90% minimum. Eight questions covered each dataset. They reuse a small fictional corpus and can overlap earlier topics. This supports the lab target only. Keep all labels fixed and use unseen questions for future evaluation.

The [index harness](../scripts/measure.ts) ran three seeds (1741, 2741 and 3741) with 10,000 records per configuration and 100 descriptors per source per team. Across 1,161 lookups, including 90 negative probes, there were zero errors or foreign hits. All 15 revocation and regrant probes passed. Peak RSS was 195,360 KiB. The [raw measurement](evidence/index-2026-12-20.json) includes the index and seed digests, cold start, per-seed percentiles, clearing times and 1,000 versus 1,001 entry index probes. These last probes measure the index independently from the broker descriptor limit.

| Configuration | Query p95 | Queued p95 | Throughput |
| --- | --- | --- | --- |
| Single engineer, two logical clients | 19.85–21.02 ms | 38.44–40.97 ms | 349–363 queries/s |
| Two organizations, four teams, 20 logical clients, 70/10/10/10 split | 2.11–2.98 ms | 83.55–91.25 ms | 1,076–1,319 queries/s |

The benchmark uses isolated in-memory SQLite indexes on one event loop with two requests queued per logical client. It measures index behavior. Separate evidence is needed for physical clients, typing latency, end-user search quality and sustained load. The [service rehearsal](#postgresql-and-service-rehearsal) measures the metadata API separately.

### Mac latency and remaining manual checks

[Native diagnostics](../mac/Tests/HarnessMacTests/InteractiveLatencyTests.swift) used an idle synthetic debug build with two warmups and 24 samples. Switching between existing sessions originally measured **549.8 ms median, 559.1 ms p95**. After replacing sequential CLI reads with a validated session snapshot, the sidebar path measured **0.8 ms median, 0.9 ms p95**. This includes the daemon and client model. It excludes SwiftUI rendering, multi-page lists, concurrent streams and unsaved edits. Offscreen WebKit produced no animation frames during the 400 ms probe. Insertion plus forced layout and the Swift round trip measured 0.8 ms median and 1.9 ms p95. The following visible test adds frame timing.

In the [native window test](../mac/Tests/HarnessMacTests/NativeWindowTests.swift), the WindowServer reported the test panel on screen. Two concurrent read streams refreshed the UI from independent sessions at roughly 40 ms intervals. After two warmups, 24 measurements per action included the corresponding model update or WebKit input event and two display-link callbacks. Warm switching measured **45.0 ms median, 58.1 ms p95**. Synthetic native key input measured **26.8 ms median, 32.9 ms p95**. Both estimates are within the 150 ms and 50 ms targets. Display callbacks cannot prove exact pixel presentation. The test also checked the accessible discussion and both versions of the proposed wording. Japanese marked text entered through the native text input client survived a paragraph split, draft save and reopen with its selection.

The later full dark desktop diagnostic used two streams, two warmups and 24 samples per path. Task switching reached the selected task in the accessibility tree at **105.0 ms median and 117.0 ms p95**. Including two callbacks gave **116.4 ms and 129.5 ms**. Key-to-glyph layout took **4.1 ms and 6.4 ms**, or **14.8 ms and 16.6 ms** including callbacks. An earlier switching run reached **154.4 ms p95**, above the 150 ms goal. WebKit reported the nonactivating diagnostic panel as hidden despite its presence in WindowServer. These measurements do not establish pixel latency or stable compliance. Twelve native privacy and reconciliation checks passed. Dismissal removed pending and visible readings and their accessibility text. Actual system sleep and OS restoration remain unobserved.

The [Mac tester guide](UI_TESTING.md) lists each action and expected result. The [guided session](../scripts/walkthrough.ts) separates automated rehearsal, unscored practice and human observation. `node scripts/walkthrough.ts --rehearse` passed against a disposable daemon and Studio. It distinguished the right and wrong acknowledgement and a changed checkpoint, verified the RFC-12 reply and draft selection, compared Studio content and checked that a revoked reading stayed invalid after regrant while an unrelated draft survived. [The five earlier walkthrough tests](../test/walkthrough.test.ts) and two [Studio tests](../test/studio.test.ts) passed. A private tmux server checked plain and interactive terminals, scrollback and Up after revocation. Interactive Studio sets its own dark background in the alternate screen. This produced no participant times or accessibility verdicts.

The earlier rehearsal verified all 14 automated checks. Launching `make ui-practice` from a terminal opened a separate Rig process with two unseen Relay tasks. Return ended it and removed the temporary profile. No participant record was created and the existing preview stayed up. The practice-mode test rejected piped input and combinations with `--record`. The bundle passed signature and resource checks. No Skydive action, accessibility observation, microphone check or human timing was inferred from this launch.

#### Skydive practice follow-up · 20 December 2026

The owner reported unscored practice in a separate Relay window. UI-01–05 reached both dark-mode cards, the feature checkpoint and blocker, RFC-12, the simulator and the suggestion comparison. The suggestion stayed pending. UI-07 reached several fields with Tab and more controls with Option-Tab. Traversal was partial. UI-09 interrupted practice before UI-10 and full UI-11. UI-12 recorded the two visible defects below. No participant timer ran.

- **UI-06.** The editable title clipped at 200% even though the page fit. The [packaged WebKit test](../mac/Tests/HarnessMacTests/EditorInputTests.swift) now measures the wrapping field itself. At 200% the complete seeded title reflowed at 780 → 520 → 330 → 520 → 780 points with no unintended draft. Document zoom affects the title, text and simulator. Threads remains a separate native panel.
- **UI-08.** The 160-point cap split Range across lines. The [chart test](../mac/Tests/HarnessMacTests/IncidentChartLayoutTests.swift) measured the native picker at 203 points on this Mac. The group fits intact at header widths of 560 and 440 points and moves below the measurement at 260. Offscreen full-window renders at 840 × 590 and 1320 × 820 showed the intact label and chart.
- **UI-09 recovery in the original build.** Refreshing All projects restored both fictional cards. Two sessions held different next steps. The resumed draft matched the daemon. The longer edit was absent and the save receipts could not explain its loss.
- **Reproduction and fix.** [Workspace access tests](../mac/Tests/HarnessMacTests/WorkspaceAccessTests.swift) held a real `project.get` reply across a same-project switch. Before the fix a cancelled check cleared the new view. Refresh then sent an empty context ID. Both messages matched practice. Checks now apply only to the same selection, context and project. Inbox refresh obtains a new context when needed and restarts an expired read once. Current access failures and revocations still clear the view. The tests also covered regrant, explicit draft resume, delayed saves and edits during a slow refresh.
- **UI-09–11 verification.** The [offscreen Mac tests](../mac/Tests/HarnessMacTests/WorkspaceStudyTests.swift) resized the incident window without changing the task, project or reading. An independent AppKit field test inserted ` — practice note`, retained focus through autosave, appended `x` and recovered the full draft after switching to INC-42 and back. The checkpoint stayed unchanged. This tests the native editor with programmatic input. It cannot establish how the original input reached Rig.

The integrated run passed 19 focused Swift tests and the separate native field test. `npm run inventory` and `npm run verify:package` passed with an isolated signed app, three editor resources, installer, daemon and Studio.

#### Targeted Skydive retest

On 20 December 2026 the owner reported these five [unscored practice checks](UI_TESTING.md#recheck-the-reported-practice-issues) in a fresh `ui-practice` profile on the updated build.

| Check | Observed result |
| --- | --- |
| UI-06 | At 200% zoom the main RFC-12 title wrapped and stayed fully readable as the pane narrowed and widened. |
| UI-08 | The INC-42 Range label and the 15m, 30m and 60m controls stayed intact during resizing. |
| UI-09 | The Next step field retained focus after its first local save. A second edit preserved the entire draft and saved without refocusing. |
| UI-10 | Narrowing the window and widening it again kept INC-42 selected. The tester saw no overlapping controls. |
| UI-11 | The tester switched between DEV-284 and INC-42 twice, waited 12 seconds, refreshed the inbox and switched back. Both cards remained visible, the complete draft survived and no access or identifier error appeared. |

The tester saved no checkpoint, approved no suggestion and revealed no protected queue reading. UI-07 remains partial. This practice supplied no participant timing or human acceptance credit. DOC-2, ACCESS-1, OPERATE-1 and QA-1 remain in review.

#### Skydive keyboard and window practice

The owner reported these observations on 20 December 2026 in the fictional Relay window before the keyboard changes below. No suggestion was accepted, rejected or posted. No changes were saved during these checks.

| Check | Unscored result | Observation |
| --- | --- | --- |
| UI-07A | Fail / concern | Plain Tab visibly reached Heading, title and body, followed by one invisible stop before cycling. Shift-Tab retraced that stop, body and title. No trap in the observed segment. |
| UI-07B | Pass | Option-Tab reached the delay slider, Exponential and Fixed. Shift-Option-Tab returned through Exponential and the slider. Values stayed unchanged. |
| UI-07C | Partial | With the thread collapsed, two ⌥⌘2 attempts left visible focus in the editor. After pointer expansion, ⌥⌘2 reached Reply and ⌥⌘1 returned to the editor. |
| UI-07D | Fail / partial | Keyboard-only access to the collapsed discussion and Inspect suggestion was unconfirmed. Option-Tab inserted a literal tab in the empty reply. Discard unsent text cleared it. Plain Tab skipped Inspect and moved to proposed wording. Pointer inspection showed the red struck-through original and green replacement. |
| UI-13 | Pass | Switching to Finder with no open window and back with ⌘Tab retained RFC-12. |
| UI-14 | Pass | ⌘H and ⌘Tab restored the same document without visible errors or duplicate windows. Workspace returned to DEV-284 and its practice draft. |
| UI-15 | Pass for fixture consistency | The independent Studio fixture matched RFC-12 · Webhook delivery guarantees v1, exponential waits of 2 and 4 seconds, 6 seconds total against 10, the open attached “How long will the retries take?” discussion and the pending suggestion. |

UI-13 and UI-14 covered ordinary window state only. Neither exercised interruption of a protected reading. UI-15 compared independent fictional fixtures and established no live synchronization. No human acceptance verdict changed.

**Keyboard investigation.** A [hidden Mac panel](../mac/Tests/HarnessMacTests/ReviewKeyboardTests.swift) reproduced two ⌥⌘2 attempts leaving the WKWebView as first responder and Option-Tab inserting a tab in Reply. The previous shortcut requested focus on the segmented filter. The [editor](../mac/Sources/HarnessMac/DocumentEditor.swift) now relinquishes keyboard focus before the [discussion panel](../mac/Sources/HarnessMac/ReviewScreen.swift) targets a specific thread. Space opens it without automatically focusing Reply. Tab from an empty reply and reverse Tab from proposed wording reach Inspect when that action is available. ⌥⌘3 reads the existing pending suggestion. Displaying the comparison no longer queues a keyboard focus change over a quick return to the editor.

**Focused evidence.** The isolated panel test exercised ⌥⌘2, Space, ⌥⌘3 and ⌥⌘1, both Tab directions with and without Option, an unsent reply and the unchanged document revision, draft list, thread revision and pending suggestion ID. Two [WebKit checks](../mac/Tests/HarnessMacTests/EditorInputTests.swift) and the [unsent discussion guard](../mac/Tests/HarnessMacTests/WorkspaceStudyTests.swift) also passed. The editor inventory matched. The simulator now draws an explicit focus outline even when WebKit omits the default indicator. Programmatic focus checks at 100% and 200% verified the outline without editing content. They could not identify the exact invisible stop in UI-07A. Live traversal across the WebKit and native controls and VoiceOver still require observation on the updated build.

#### Attended walkthrough review

The first private Mac report matched the source and app binary at review. The interview finished with **8 observed, 1 failed and 6 skipped** across 15 checks. The verifier reported seven open checks. Several gap messages describe the same skipped check. The recorder saved the report before returning exit 1 for the failure. Keep the original private. All four acceptance items remain in review.

- **OPERATE-1** was skipped. The timed attempt and error count remain open. Use an uncoached participant without prior exposure to the scenario.
- **V05** recorded a focus failure during keyboard navigation. The first affected control is unknown. The earlier hidden panel test began inside the document and did not cover the route from Workspace. Zoom was observed and the daemon verified the reply. VoiceOver, Reduce Motion, composition and draft reopen lacked qualifying observations.
- **V10** recorded observations for visible and pending interruptions, accessibility, sleep, access changes and history. The fixture and terminal checks corroborated access changes and history. Confirm how the accessibility tree was inspected and whether the Mac actually slept with a visible or pending reading. The app was still running at the restoration step, so no OS restoration attempt was recorded.

#### Keyboard navigation follow-up

**V05-navigation passed by automated verification.** The owner accepted an independent check in place of a second participant run for this item. The earlier failure stays in the sealed report for its original build. The participant could not identify the first affected control.

With Keyboard Navigation off, the earlier Workspace had no valid AppKit focus target after opening from Assistant. Plain Tab also skipped the simulator in WebKit. The revised client gives navigation controls a visible focus ring and Space activation. Plain Tab includes embedded figure controls and leaves the document at the end.

The [regression test](../mac/Tests/HarnessMacTests/ReviewKeyboardTests.swift) used a disposable Relay daemon and a hidden Mac panel. It opened Workspace, DEV-284, Documents and RFC-12, traversed the retry figure both ways with Tab and Option-Tab, switched the comments filter both ways, opened the quote, reached Inspect suggestion and returned to the editor. The simulator settings, document revision, saved draft list, discussion revision and pending suggestion stayed unchanged. An unsent reply survived. AppKit traversed native buttons using its key view loop. The panel received synthetic key events for shortcuts, activation, editor controls and fields. Offscreen captures showed the focus rings on Documents and Inspect. This verifies the functional route without claiming a live user observation or a VoiceOver result.

Five related Mac checks passed for workspace state, editor input, focus, bundled rendering and unsent text. A separately staged Rig.app passed signature and resource checks. The editor inventory matched. The practice launcher and original report were untouched.

#### Human observations still required

For an attended check, run `make walkthrough` in an interactive Mac terminal. It builds the local Rig.app and starts `node scripts/walkthrough.ts --record`. Prefer a separate session from any unrelated open Rig window. Leave both updates unseen until the timer starts. The guide opens a temporary Mac profile and bounds the first correct acknowledgement between daemon reads, with a 200 ms polling interval. A measurement crossing 30 seconds is inconclusive. It asks for each observation separately, allows skips and saves a private mode-0600 result in `~/.rig-walkthrough-*/results.json`. The guide changes no system settings and removes the disposable profile. Use `node scripts/walkthrough.ts --verify /absolute/path/to/results.json` to verify private file permissions, the record checksum, current sources, Mac binary and 15 observation fields. Exit 2 indicates missing or incomplete evidence, 1 invalid evidence and 0 readiness for manual review. Running without a result returned 2 with 15 gaps. A checksum cannot authenticate a participant. Review the observations before changing any verdict.

Use a clean fictional profile for the remaining [workflow checks](lld/VERIFICATION.md#workflow-acceptance). Record the application revision, hardware, OS, exact input settings, observed behavior and any failure before changing a verdict.

1. **V05** — Work through RFC-12 with VoiceOver and keyboard only. Move between text, the retry figure, a discussion and the suggestion diff. Check announcement order, focus return, zoom at 200% and reduced motion. Compose text with a real system input method, split a paragraph, save, reopen and compare the selection and discussion with Studio.
2. **V10** — Show the temporary INC-42 queue value and interrupt both a displayed and a pending reading. Test focus loss, hiding, real sleep and relaunch with window restoration. Revoke and restore fixture access. Confirm the old value never returns in the view, accessibility tree, terminal history or drafts. Verify an unrelated edit survives.
3. **OPERATE-1** — Time a person returning to the blocked task and acknowledging the correct update. Compare with the 30-second goal and report errors separately. Confirm visible paint timing with presentation-level instrumentation before making a pixel latency claim. Server cutover and failover require separate scope.
4. **QA-1** — Record the remaining V05 and V10 observations before closing the workflow matrix.

## Existing log at 76a7fa3 • 19 December 2026

| Gate | Recorded outcome |
| --- | --- |
| Project continuity | Local CLI/PTY tests passed on the Mac for unrelated launch, switching, persisted resume and relink without modifying the checkout. |
| Native Mac interface and synced folder picker | Swift package build passed. Live GUI walkthrough remains open. |
| Docker/Postgres sync | `npm run test:docker` passed for two devices, separate owner, credential denial, replay and conflict, concurrent feed ordering, explicit linking, archive and exclusion of raw paths and resume text from the tested feed. The test uses an explicit project alias. |
| Fixture task queue | The Docker suite covered two project claims, owner and device scoping, expired leases, archive fencing and recovery state without blind requeue. An explicit resolution workflow remains open. |
| Dummy MCP and private Git | `npm test` covered the fictional contract and local bare remote, clone and fetch. No company endpoint or actual remote provider was involved. |
| Read-only evidence pilot | `npm test` passed for explicitly granted bundled MCP contract and Git HEAD reads, including clearing grants on relink. |
| Worker isolation fixture | `npm run gate:isolation` recorded 39 passing checks and 8 rejected negative controls on Docker Desktop 29.9.3, Linux VM, arm64. See the [gate record](evidence/worker-isolation-gate.json) and its scope. Independent review remains pending. |

All records were fictional. The automated Compose teardown targets its own generated stack. The recorded container probe did not measure isolation of the Docker Desktop VM from macOS or prove a working agent sandbox. The host control is a separate part of the test.

## Documentation verification • 19 December 2026

In a temporary export of `76a7fa3` with Node 26.5.0, `node --test test/fixtures.test.ts test/registry.test.ts` passed all three tests. A separate CLI walkthrough started `./rig daemon` with fresh private state, listed and added a disposable project, granted the synthetic upload read, observed it and retrieved the same entry. `./rig isolation` reported a recorded pass and disabled write agents. The daemon then stopped. This only read the prior isolation record. No full suite, host probe, Docker stack, model inference or Mac UI was run in this documentation check.

## Architecture document checks • 19 December 2026

In the local design working tree based on `76a7fa3`, read-only Python checks parsed both [fixture specifications](FIXTURES.md), checked unique keys, grants and evidence references, and compared all 18 expected cases with their input records. The checks covered directory collisions and changed aliases, assignments, CI revision coverage, on-call time, handover visibility, contract limits, service links, rollback time and revocation. Markdown checks covered local paths, heading links, tables, fences and reachability from README. The dependency count comes from the npm lockfile.

These are internal consistency checks on documents. They neither execute the product nor evaluate an AI model, retrieval quality or service behavior. The checks were ad hoc. Reproduce their assertions in the independently approved fixture suite before counting any product result.

## Low-level design review • 19 December 2026

The owner accepted the [architecture](ARCHITECTURE.md) and authorized design. In the working tree on `main` based on `76a7fa3`, ad hoc Python checks parsed 16 JSON examples in [LLD v1](LOW_LEVEL_DESIGN.md) and its supporting documents, inspected version fields, request IDs and envelope shape where applicable, verified all 25 [backlog IDs](PLAN.md) appear in both [verification](lld/VERIFICATION.md) and the [roadmap](ROADMAP.md), and checked the estimate sums. The 18 fictional answer keys were rechecked against the records. All local Markdown path and heading checks and `git diff --check` for tracked Markdown passed. These checks do not validate live wire compatibility, rendered diagrams or the feasibility of estimates.

Read-only TypeScript parsing with Node 26.5.0 `stripTypeScriptTypes` reproduced syntax errors in separate uncommitted edits to [daemon.ts](../src/daemon.ts) near line 46 and [isolation.ts](../src/isolation.ts) near line 388. No repair was attempted in this design phase. Reconcile the live files and verify host-test safety before affected runtime tests. No product entry point, worker, Docker service, live connector or model was run as part of LLD review.

## LLD v1.1 and offline interface review • 19 December 2026

Technical review of [LLD v1.1](LOW_LEVEL_DESIGN.md) on the same local baseline covered approval bindings, late dispatch, uncertain effects, first-share recovery, source limits and clearing protected views. Ad hoc checks parsed 19 JSON examples, matched all 25 plan IDs to the roadmap and verification matrix, checked effort sums and rechecked the 18 fictional answer keys. Local Markdown links and headings passed. The owner’s interface and build decisions remain open.

The [offline tracker](../Rig.html) opened from disk in a fresh local Playwright Chromium profile with networking disabled. Checks covered the [prototype walkthrough](UI_DESIGN.md) including namesake lookup by email and username, draft retention across tasks, conflict resolution, a terminal edit visible on desktop, simulated revocation and a read-only web view. The tracker rejected missing completion evidence, saved and reloaded a sample task and route, restored a JSON export and rejected a malformed backup. All five diagram paths and their step connections were checked, along with node inspection, quick search and rendering the 41 bundled sources. The [screenshots](UI_DESIGN.md) document browser simulations.

These checks exercise design artifacts only. The 72 route comparisons are planned product checks. No product result, native client verification, host probe, worker, model or remote service was involved. The working-tree parse errors and [host probe warning](SECURITY.md#host-probe-warning) remain open.

## Interface study 02 • 19 December 2026

On the same design baseline, the [offline lab](../Rig.html#lab/desk) replaced the earlier checkout-first screens. The previous entry describes the first study. The [updated walkthrough and screenshots](UI_DESIGN.md) cover fictional Relay sessions. The web simulation now accepts in-memory edits independent from desktop and terminal.

Local Playwright opened the file in Chromium with networking disabled. Checks exercised both a failing and passing retry budget, inert code drafting, creating a design from the proposal, timeline inspection, editing a response, switching back to an unfinished draft, cursor retention, restoring a document revision and checkpoint conflict handling. The terminal checks covered slash completion, policy edits, shared status and document drafts, a new design and a concurrent desktop edit. The web session had separate drafts. The lock control hid the work area. The tracker backup round trip, five architecture paths and rendering of all 41 sources passed again. Browser checks found no page-level horizontal overflow at widths of 320, 390, 830, 1100 and 1440 CSS pixels on the sampled routes.

These ad hoc checks exercise the HTML design only. The preview has no live PagerDuty connection, model, terminal process, file mutation, deployment or native app integration. A simulated passing result does not enter the product test matrix. The earlier source and host probe warnings remain open.

## Assistant home study 03 • 19 December 2026

Local Chromium opened [Rig.html](../Rig.html#lab/home) offline. Playwright checks covered reduced motion, animation and pause, project filtering, ambiguous task selection, direct references, briefing, unsent incident drafting, new design creation, request recall, voice sample cancellation, access loss, retained workspace edits, the terminal shortcut and separation of the web demo. Checked the home and response pages at 320, 390, 540, 768, 830, 1030 and 1440 CSS pixels for horizontal overflow. See the [review walkthrough](UI_DESIGN.md#assistant-home).

Only the offline HTML prototype was exercised. This supplies no evidence of speech recognition, live AI routing, native accessibility, provider authorization or executable agents.

## Interactive document study 04 • 19 December 2026

On the same design checkout, local headless Chromium ran [Rig.html](../Rig.html#lab/review) offline with fictional RFC-12. Ad hoc Playwright checks reached the review from the tracker, Assistant, editor, terminal simulation and documentation. The web example retained separate data. Tested selecting text, paragraph and whole-document discussions, posting replies, resolving, reopening, reattaching, rejecting a suggestion and saving an accepted replacement as a new revision. A reply or new revision invalidated the old suggestion. An unsaved editor draft prevented replacement. The exercise included repeated lines, an emoji, reordered text, duplicate deletion, literal markup, a simulated access lock and exclusion of review content from a tracker backup.

The retry slider and policy switch showed 6, 9, 12 and 8 seconds of wait in the tested cases. Reset restored the original 6 seconds. Checked timeline and delivery flow interactions, inserting a block in a new design, and the review layout at 320, 390, 830, 1100 and 1440 CSS pixels. Accepted an edit at 320 pixels. Rechecked the assistant, work surfaces, tracker backup and restore, five architecture flows and document reader. The offline snapshot contains 40 Markdown files and two JSON datasets. See the [walkthrough](UI_DESIGN.md#review-an-interactive-document) and [proposed contract](DOCUMENT_REVIEW.md).

The study has no external editor, live inference, persistent review storage, multiplayer sync, product approval or publication. No package was added. These checks provide no evidence for a production model, library compatibility, native clients, access enforcement, assistive technology or other browser engines. The existing source and host probe warnings remain open.

## UI approval • 19 December 2026

The owner approved [interface study 04](UI_DESIGN.md) on the design checkout based on `76a7fa3`. [Governance](../GOVERNANCE.md) records the scope. The prototype results above remain browser evidence only. No build or product verification case advanced. A read-only syntax check using Node 26.5.0 `stripTypeScriptTypes` reproduced parse failures in the pending daemon and isolation edits. No worker, probe or runtime test was run for this decision.

## Final planning and tracker checks • 20 December 2026

On `main` based on `76a7fa3`, the owner authorized planning only. The [v1.2 proposal](LOW_LEVEL_DESIGN.md) and [scope](ROADMAP.md) are ready for a build decision. Independent design review identified stale-decision ordering, draft-only evidence withdrawal, anchor history, changing retry budgets and migration dependencies. The proposed contracts and adverse cases address these findings. No runtime behavior was changed.

Static checks parsed 21 JSON examples, compared all 33 backlog IDs with the roadmap and verification matrix, reconciled 31 proposed items plus two exclusions and verified both the 35–63 day increase and 86–157 day total. The two original answer inventories, Relay sample count, reference and final latency, Markdown links and offline source equality passed. The reader bundles 43 Markdown files and two fictional JSON datasets.

Ad hoc Playwright checks in local offline Chromium covered legacy progress import, validation and round-trip backup of old and new entries, group and verdict filters, all 121 tracker keys, six architecture paths and the [11-step review sequence](../Rig.html#architecture/relay). The [tracker](../Rig.html), review, diagrams, documents and simulated client surfaces were checked at 320, 390, 830, 1100 and 1440 CSS pixels for horizontal overflow. These exercises used a disposable browser context.

The 76 route results and 12 additional workflow checks remain **planned**. No daemon, product tests, Mac build, worker, Docker fixture, live model or company source was used in this phase. The earlier parse failures and host safety findings remain for authorized work.

## Unproven scope

Live accessibility review, managed-view expiry across profiles, independent whole-profile disaster recovery, physical purge of historical backups, representative user performance and release packaging remain open. Production identity, hosted models, employer connectors, general worker execution and external publication require a separate decision.
