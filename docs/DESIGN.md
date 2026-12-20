# Rig design index

[Completion plan](COMPLETION.md) · [Current dependency board](../Rig.html#completion) · [Evidence and decisions](COMPLETION.md#how-to-close-a-package)

**The architecture and UI are approved.** The [v1.2 build scope](ROADMAP.md) was authorized on 20 December 2026. The [acceptance log](ACCEPTANCE.md) identifies measured coverage and the [handoff](HANDOFF.md) maps code to design responsibilities. Open the [offline product tracker](../Rig.html) for the architecture, progress notes and interface studies.

## Adaptive agent design review

The owner clarified that the PRD, page and log examples are evaluation cases. The [approved design](ADAPTIVE_AGENT.md) defines how Rig chooses work from a goal, evidence and current capabilities. Review [source mapping, three-hop impact and search](PROJECT_KNOWLEDGE.md), the [framework and protocol decision](AGENT_TECHNOLOGY.md), the [interactive map](previews/knowledge-map.html) and the [changing plan](../Rig.html#architecture/adapt). The owner approved this design on 20 December 2026. The owner authorized the local and controlled build. The [delivery board](ADAPTIVE_EXECUTION.md#delivery-board), [installed workflow](ENGINEERING_LOOP.md#try-an-unfamiliar-goal) and [verification record](ACCEPTANCE.md#adaptive-build-verification) distinguish the integrated paths from the broader design.

## Assistant design review

Start with the [v1.3 execution plan](EXECUTION.md) and [integration decisions](LOW_LEVEL_DESIGN.md#integration-decisions-for-v13). The owner approved Study 05 and requested one lead for testing and documentation at each substantial batch boundary. The owner authorized all five local and synthetic batches on 20 December 2026.

Compare [study 05](UI_DESIGN.md#assistant-study-05) and the [installed contracts](LOW_LEVEL_DESIGN.md#installed-v13-contracts). Review [personalization research](ADAPTIVE_RESEARCH.md), the [file workspace across clients](FILE_WORKSPACE_RESEARCH.md) and [control inside the Mac app](APP_CONTROL_RESEARCH.md). The [delivery order](ROADMAP.md#build-order-and-proof) keeps the existing build and its acceptance evidence separate.

The [engineering workflow and privacy review](ENGINEERING_LOOP.md) covers the installed settings, assigned work, automatic incident reading, private demonstrations and team recommendations. [Current verification](ACCEPTANCE.md#engineering-work-and-private-learning) distinguishes a working local integration from a production deployment.

## Implemented subset

- [Compare the approved interface and installed build](previews/compare.html). The browser and [SwiftUI shell](../mac/Sources/HarnessMac/WorkspaceShell.swift) start with Assistant. The [browser views](../ui/workspace/views.js) and [terminal renderer](../src/studio-terminal.ts) handle presentation and transient input. Task identity, selected evidence, saved work and review checks belong to the daemon. The browser can also plot private in-memory readings. Relay test services require explicit selection.

- [Feature status](FEATURE_STATUS.md) distinguishes local user input, synthetic services and future integrations. [Setup](../scripts/setup.ts) starts a [loopback browser client](../scripts/web.ts) with a narrow RPC allowlist, fresh per-start secret and optional [on-device voice](../scripts/voice.ts). The daemon retains authority over every stored task and document revision. The offline tracker is independent. The owner chose dark defaults for every graphical client and the interactive terminal.

- The [daemon](../src/daemon.ts) owns the private Unix socket. [RPC v2](../src/rpc.ts) validates the profile, project, work item, task, session and expected revisions. A private SQLite store keeps local checkpoints, independent drafts, events and receipts. The compatibility registry still supports project-level notes.
- [Studio](../src/studio.ts) and [SwiftUI](../mac/Sources/HarnessMac/RigWorkspace.swift) use the [same client](../src/client.ts). The Mac editor bundles ProseMirror and Lit inside WebKit. Only validated blocks, messages and anchored suggestions reach [document storage](../src/documents.ts). Terminal descriptions preserve the underlying values.
- The daemon assembles an authorized [session snapshot](../src/rpc.ts) for resuming work and stores [checkpoint context](../src/task-context.ts) separately from editable notes. Acknowledgements apply to one principal and version. A fictional CI result always identifies its source project, independently of checkout evidence.
- [Assistant](../src/assistant.ts) offers explicit selection and short-lived previews. The [broker](../src/lab/broker.ts) talks to fictional loopback services and [ranked capabilities](../src/lab/catalog.ts) remain grant-bound. The [SDK exercise](../src/model/index.ts) uses a synthetic local endpoint. No live model is needed.
- Browser and Mac send bounded audio and explicitly selected text to the [opt-in local voice service](../src/voice-service.ts) through the private daemon. The daemon owns inference. A tentative local transcript can overlap the pause before the input closes. Only the settled turn reaches the router. Ordinary chat hands control back for navigation. The separately enabled Mac [Work by voice](ENGINEERING_LOOP.md#work-by-voice-on-mac) mode uses structured in-app state, a restricted set of reads and a fresh, revision-bound review for each permitted private change. Model output never supplies a confirmation. See the [operation boundaries](APP_CONTROL_RESEARCH.md#voice-work-session).
- [Private search](../src/local-search.ts) scans eligible saved heads within one project. [MCP discovery](../src/lab/manifest.ts) accepts a versioned local manifest of up to eight named sources. Each uses an in-process fixture or `http://127.0.0.1:PORT/mcp` with port 1024–65535. Discovery lists metadata without sending a task query, credentials or content. A changed project grant, checkout generation or authority invalidates session feedback. The browser pins the manifest at launch. [Fictional parallel reads](../src/investigations.ts) remain a separate operation with an explicit preview.
- The [inbox](../src/briefing.ts) filters local attention and unseen changes. A separate [Mac view](../mac/Sources/HarnessMac/ResolutionPanel.swift) checks current resolver access, shows short-lived case details and requires explicit confirmation against an independent receipt. Archived cases can be reviewed without reopening a project. [Client contracts](lld/CLIENTS.md#review-execution-and-interruption) describe the failure path.
- [Device sharing](../src/teams/device.ts) records first-share outcomes separately from local edits. The [fixture server](../server/teams.ts) uses PostgreSQL for organizational state and a separate [inert ledger](../server/ledger.ts). Both the v1 alias feed and v2 journal require explicit sharing. Lost acknowledgements require authoritative receipts. Detaching preserves private history and leaves shared lifecycle decisions with the server. No source files, notes or documents enter either feed.
- Checkout grants require a live identity check and expire on restart. The [worker gate](SECURITY.md) remains closed. Git worktrees only isolate changes made by developers.

## Which document answers my question?

| Question | Read |
| --- | --- |
| What did the architecture review settle? | [Design decisions and authority](DESIGN_REVIEW.md) |
| Where are the detailed contracts and proposed scope? | [LLD v1.2](LOW_LEVEL_DESIGN.md), [verification](lld/VERIFICATION.md) and [roadmap](ROADMAP.md) |
| What do engineers need and how will we evaluate it? | [Vision](VISION.md) and [research ledger](RESEARCH.md) |
| How do names, email and usernames map to work and access? | [People and account identity](IDENTITY.md) |
| Which questions need RAG, embeddings or a model? | [Retrieval architecture](RETRIEVAL.md) and [AI research and evaluation](AI_RESEARCH.md) |
| What licenses, notices and costs apply? | [Dependency review](DEPENDENCIES.md) and [Rig commercial direction](../COMMERCIAL.md) |
| Where does behavior belong? | [Architecture](ARCHITECTURE.md), [data and behavior contracts](LOW_LEVEL_DESIGN.md) and [decision record](decisions/README.md) |
| Which AI library and development models should we use? | [SDK comparison and proposed test](SDK_REVIEW.md) and [model selection](MODEL_SELECTION.md) |
| How will MCP, direct APIs and coding clients interoperate? | [Integration design](INTEGRATIONS.md) and [capability ranking](CAPABILITIES.md) |
| How can we test without company systems? | [Fictional services](FIXTURES.md), [12 directory and work cases](examples/work-scenario.json) and [six Media cases](examples/media-scenario.json) |
| What can Rig remember, infer and reuse? | [Knowledge](KNOWLEDGE.md), [skills](SKILLS.md) and [private intelligence](INTELLIGENCE.md) |
| How do we run it and protect data? | [Local operation](SELF_HOSTING.md), [security boundaries](SECURITY.md) and [reporting](../SECURITY.md) |
| What remains undecided before sharing Rig? | [Governance](../GOVERNANCE.md) and [commercial plan](../COMMERCIAL.md) |
| How does another engineer or agent resume? | [Handoff](HANDOFF.md), [working rules](../AGENTS.md), [contributing](../CONTRIBUTING.md) and [plan](PLAN.md) |

If implementation and design diverge, inspect the active checkout and document the gap. Cite [acceptance evidence](ACCEPTANCE.md) for passes. Never promote a proposal or a test fixture to a production claim.
