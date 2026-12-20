# Architecture and product decisions

Accepted by the owner as architecture direction on 2026-12-19. These decisions carry forward architecture v0.5, LLD v0.2 and the subsequent review. They express intent. Check [acceptance](../ACCEPTANCE.md) before describing a feature as available.

| ID | Decision | Reason and trigger for reconsideration |
| --- | --- | --- |
| D01 | Put durable work items, tasks, decisions and evidence under Rig's control. | Interruptions and tool changes should not erase a task. Keep adapter sessions optional. |
| D02 | One local daemon and private socket serve both clients. Store local state in SQLite. | One policy implementation keeps terminal and Mac behavior consistent. Preserve local resume without inference or network. |
| D03 | Use a modular private service and Postgres for authorized shared records. | An ordered transactional feed and explicit leases cover the fixture. Consider separate workers, queues or a workflow engine only when measured recovery or scaling needs warrant it. |
| D04 | Keep TypeScript and SwiftUI. Use a versioned boundary for any additional language. | One language across contracts, daemon and adapters limits drift. Evaluate Go for guest packaging, Rust for a measured hotspot and Python for optional offline model experiments. No wholesale rewrite. |
| D05 | Support MCP and direct adapters over the same capability and evidence contracts. | Companies expose overlapping systems. Verify semantics with [fictional services](../FIXTURES.md) before considering real bindings. Keep authentication with approved local mechanisms. |
| D06 | Offer an optional read-only Rig MCP interface. | Existing clients can reuse permitted project context. Do not create a second tool execution channel. |
| D07 | Separate evidence, verification, visibility, skill review and authority to act. | A popular tool, a generated procedure, a verified claim and an approved change have different meanings. Invalidate dependent results when inputs change. |
| D08 | Improve retrieval and reviewed skills before training. | Changing facts need correction and revocation. A private small model must beat simpler approaches on held-out cases before introduction. Keep training optional and organization-specific. |
| D09 | Broker operations centrally and deny worker writes by default. | Worktrees isolate edits only. A probe report is insufficient authority. Require independent review, live enforcement, exact approvals and reconciliation. |
| D10 | Aim for public source with separate rights for company use, including derivatives. | Business-use restrictions rule out an OSI open-source claim. [Legal terms and contributor rights](../../COMMERCIAL.md) remain open. |
| D11 • Accepted | Official MCP TypeScript SDK v2 for connectors and server. Vercel AI SDK Core for optional generative calls. Rig owns orchestration. | Supersedes the earlier Pi coding SDK preference. [SDK review](../SDK_REVIEW.md) documents the alternatives, failure tests and rollback. No SDK installed. |
| D12 • Accepted | SQLite FTS5 locally, PostgreSQL full text and optional pgvector on permitted shared data. | [Retrieval review](../RETRIEVAL.md) keeps permissions and search tied to the same records. Require [controlled comparisons](../AI_RESEARCH.md) before enabling semantic features. |
| D13 • Accepted | Link verified organization-scoped accounts and look up people by email or username. | [Identity review](../IDENTITY.md) separates the requesting user from the person being queried. Withhold uncertain joins and prevent permission transfer. |
| D14 • Accepted | Separate durable offline-safe data from live restricted views. Use one authority for shared project lifecycle and one-use reservations. | [Failure review](../DESIGN_REVIEW.md) covers stale views, target aliases, lost receipts and restoration. Withhold access or dispatch if required proof is missing. |
| D15 • Accepted | Require a base CLI and self-hosted service with no mandatory paid third-party subscription. | [Dependency inventory](../DEPENDENCIES.md) distinguishes SDK licenses, paid services, platform tooling and Rig's own rights. Recheck every release artifact. |

## Technical references

- [Node.js TypeScript execution](https://nodejs.org/api/typescript.html) strips supported syntax without checking types. Add a dedicated type-checking step. [Node event loop guidance](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop) informs the responsiveness tests.
- [Git worktrees](https://git-scm.com/docs/git-worktree) share repository state. Evaluate worker boundaries independently, including any future [native Mac virtualization](https://developer.apple.com/documentation/virtualization) option.
- [Pi SDK](https://docs.pi.dev/latest/sdk) and [OpenCode SDK](https://opencode.ai/docs/build/sdk/) remain comparison references. The [development workflow](../MODEL_SELECTION.md) is separate from runtime choices.
- [Go builds](https://go.dev/doc/tutorial/compile-install) and [Rust ownership](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html) motivate possible specialist components. Neither establishes a performance advantage for Rig or guarantees an isolated worker.
- Preserve alternatives for future evaluation, including [PowerSync streams](https://docs.powersync.com/sync/streams/overview), [Temporal](https://docs.temporal.io/workflow-execution) and [permission consistency](https://authzed.com/docs/spicedb/concepts/consistency). No external service is required by this record.

When a decision changes, add a dated record with the problem, options, chosen behavior, risks, evidence, rollback and IDs superseded. Update affected specifications and the [plan](../PLAN.md). Preserve the old rationale for future reviewers.
