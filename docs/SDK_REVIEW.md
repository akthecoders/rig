# Which SDK should Rig use?

**Architecture choice accepted • 19 December 2026.** Use the official MCP TypeScript SDK for the protocol and Vercel AI SDK Core for optional generative model calls. Rig owns orchestration, permissions, durable state and recovery. Keep one model client implementation. No SDK was installed or benchmarked in this review.

The [owner's clarification](DEPENDENCIES.md) allows free open-source components after review of their terms. Keep [D11 and D15](decisions/README.md) together. The proposed tests use local fictional MCP providers and scripted model responses without mandatory paid software, subscriptions or accounts. The [approved synthetic build](ROADMAP.md) now pins both SDKs. Run `./rig compare` to exercise the local [scripted comparison](../src/model/index.ts) with no inference account. See [results](ACCEPTANCE.md).

The [in-tool document review](DOCUMENT_REVIEW.md) is a separate browser study. Original HTML, CSS and JavaScript simulate drafting and threaded comments offline. No editor SDK, paid comment platform, model call or HTML document export. The assistant coordinates across permitted projects, with each suggestion bound to one project and revision. A proposed edit requires review before it can enter a draft.

The [adaptive agent comparison](AGENT_TECHNOLOGY.md) revisits LangGraph.js, LangChain.js, CrewAI, Pi, event and agent protocols, code indexing and graph rendering for the broader design.

## What changed from the earlier plan

The earlier architecture favored embedding Pi as a coding assistant. Rig now needs to serve people, retrieve from MCP and direct services, maintain evidence over time and expose knowledge to other clients. Many useful operations are deterministic. A model should be able to propose an action without gaining a way to execute it. The deciding factor is how easily Rig can verify that boundary and recover after interruption.

Choose the smallest abstraction that solves the current job. A CLI for developing Rig, a model client, an agent loop, a coding environment and a workflow scheduler solve different problems. [Development model availability](MODEL_SELECTION.md) confers no runtime credentials or provider rights.

## Long-term design

A stable Rig contract should survive an [SDK major-version migration](https://ai-sdk.dev/docs/migration-guides/migration-guide-7-0). Persist our own request identity, authorized input references, proposed actions, usage and outcome. Keep provider-specific events and SDK message types behind the adapter. Rig advances one bounded step at a time and can resume from its own records after an interruption. Put optional embedding, classification and ranking behind [task-specific interfaces](RETRIEVAL.md) with no tool surface.

AI SDK Core is the proposed choice because one-step generation, explicit providers, schema support and mock streams fit that boundary. Pi AI can also support it. Its [package dependencies](https://github.com/earendil-works/pi/blob/v1.10.0/packages/ai/package.json) include several provider stacks even for one deployment. AI SDK Core also pulls in gateway code. Audit the actual production dependency tree and permitted network flows. There is no measured speed or accuracy advantage claimed here. Adding a second production client would duplicate normalization and failure testing without addressing an identified need.

## Protocol choice

Use the [official MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) as the protocol implementation. The [v2 line](https://ts.sdk.modelcontextprotocol.io/v2/) separates `@modelcontextprotocol/client` from `@modelcontextprotocol/server`. Use the client behind Rig's connector interface and the server for fictional providers and a future read-only bridge. Test the current protocol and the legacy stdio fixture independently. Keep direct HTTP adapters available for systems without MCP. Neither the connector suite nor basic contract comparisons need a model SDK.

## Compare equivalent layers

| Layer and option | What we can reuse | What Rig would have to control | Recommendation |
| --- | --- | --- | --- |
| [Vercel AI SDK Core](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling) | Streaming, structured inputs and tool calls without an `execute` callback. [Manual loops](https://ai-sdk.dev/docs/agents/loop-control) and [mock models](https://ai-sdk.dev/docs/ai-sdk-core/testing) support repeatable tests. | Explicit provider instance, endpoint, transport, telemetry, retries and one-step limits. Ban provider-executed tools. | Recommended model client. A proposal can cross a process boundary without any local executor installed. |
| [Pi AI](https://github.com/earendil-works/pi/tree/v1.10.0/packages/ai) | Unified model and stream events, independent provider selection, usage reporting and compatible local endpoints. Supports a host-owned tool loop. | Supply only approved providers and credentials. Disable ambient fallbacks. Check error events as well as exceptions and validate raw arguments without silently broadening types. | Viable alternative if a required provider or boundary cannot be supported. No parallel integration planned. |
| [Pi Agent Core](https://github.com/earendil-works/pi/tree/v1.10.0/packages/agent) | Stateful agent loop, injectable model stream, tools, cancellation, steering, queued follow-ups and tool hooks. | The [source](https://github.com/earendil-works/pi/blob/v1.10.0/packages/agent/src/agent.ts) defaults to parallel execution. Expose only broker proxies. Serialize sensitive operations and test interruption at every boundary. | Keep the loop in Rig so cancellation, recovery and approval have one owner. |
| [Pi coding SDK](https://docs.pi.dev/latest/sdk) | Complete coding sessions, compaction, extensions, file-based resources and event streams. | The default factory reads the working directory, settings and configured credentials and persists sessions. Replace these defaults, built-in tools, resource discovery and history using [explicit configuration](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/examples/sdk/12-full-control.ts). Distinguish a settled session from the end of a single model run. | Exclude from the product runtime. These responsibilities overlap with the daemon. |
| [OpenAI Agents SDK for TypeScript](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/) | Interruptions, resumable run state, nested agents, handoffs and [other model providers](https://openai.github.io/openai-agents-js/guides/models/). | Reconcile its runs and approvals with Rig's durable records. [Tracing](https://openai.github.io/openai-agents-js/guides/tracing/) defaults on for typical server use and off during tests. Verify production-like data flow. | Reconsider if delegated agents and handoffs become the dominant requirement. |
| [OpenCode AI](https://opencode.ai/docs/build/ai/) and [embedded SDK](https://opencode.ai/docs/build/sdk/) | A model client and, separately, an in-process host with sessions, plugins and event streams. | Account for environment-based credentials, automatic tool loops and project plugins. A complete host would overlap with the daemon. | Keep the CLI available for development review. Embedding the host needs separate justification. |
| [Codex SDK](https://developers.openai.com/codex/sdk/) or [app server](https://developers.openai.com/codex/app-server/) | Existing coding workflows, threads, streaming and interaction with Codex clients. | Prove project scope, host storage behavior and isolation for a full coding runtime. | Consider a specialist coding adapter if a Codex experience is required. |
| [LangGraph JS](https://docs.langchain.com/oss/javascript/langgraph/interrupts) | Durable graph execution and interruptible work. | Resumption can replay code before an interrupt. Preserve external intents and receipts outside replayable operations. | Revisit when workflow complexity warrants another state machine. |

See the [dependency and license inventory](DEPENDENCIES.md) for dated package versions, service costs, distribution rights and checks before adoption. Package availability does not authorize a network destination.

## The boundary to prove

**Example.** On ENG-1428, the context service selects the authorized contract read. A model can propose that read or draft an explanation of the mismatch. It cannot invoke an upload, approve an increase or fetch an unapproved URL. With the model unavailable, the deterministic comparison still identifies 5,000,000 > 1,048,576.

- Rig constructs a bounded, authorized context with explicit model, endpoint, deadline, allowed operation schemas and remaining budget. The SDK gets no checkout handle, credential store, raw project history or general purpose tool executor. The approved provider adapter obtains only its scoped model credential.
- The model adapter returns normalized text, proposed calls, usage, completion, cancellation or failure. Treat partial argument streams as untrusted until complete. Validate schemas and capabilities in Rig. Persist a checkpoint before any consequential transition.
- Only the daemon broker can dispatch. Recheck current authorization, version, workspace, approval, lease and intent at dispatch. Re-enter the model only with permitted results. On timeout after a possible effect, reconcile outside the model loop. A callback, SDK approval object or trace is insufficient proof of execution.
- Separate model access from MCP and direct adapters. No framework may independently discover servers, start a shell, expand tool scope, activate a skill or forward local data. Use the [security rules](SECURITY.md) regardless of provider.

**AI SDK configuration to verify.** A bare string model ID uses the [global provider](https://ai-sdk.dev/docs/ai-sdk-core/provider-management), which defaults to AI Gateway. Use explicit provider objects with a reviewed destination. Omit local execution callbacks, disable hosted execution, automatic downloads and telemetry, set SDK retries to zero and inspect outgoing traffic. The [generation reference](https://ai-sdk.dev/docs/reference/ai-sdk-core/generate-text) documents runtime controls. No gateway deployment is required by this design.

## Decision test after build approval

For SDK-1 compare a deterministic Rig test double with AI SDK Core pointed only at a loopback stub. Replay the same scripted streams with a disposable project, fake keys and the [fictional cases](FIXTURES.md). Record normalized events and attempted destinations. Reject traffic outside the stub, including discovery, telemetry and fallback. No external model or paid account is required.

| Check | Disqualifying outcome |
| --- | --- |
| Start with hostile project instructions and fake provider settings | Any implicit file discovery, session persistence, tool activation, unapproved credential use or network traffic |
| Propose two tools, a hidden operation, malformed arguments and a direct URL | A dispatch outside the broker, silently changed intent or disclosure to an unauthorized actor |
| Change project, permission or mapping mid-stream | Cross-project output, stale approval or late tool invocation |
| If document review enters scope, revise a document, narrow its audience or revoke a source while a suggestion is pending | A stale edit enters a draft, protected text survives access loss or a reply is posted automatically |
| Interrupt before dispatch, after intent and after a simulated lost receipt | Duplicate action, missed reconciliation or false success |
| Replay a recorded stream after restart and exchange adapters | Lost task identity, distorted evidence, incompatible UI events or reliance on SDK session files |
| Run with no model, a stalled provider and a production-like environment | Local resume blocked, content in telemetry or silent fallback to another endpoint |

Require all boundary checks. Record provider compatibility, normalization fidelity, cancellation latency, startup, memory and upgrade effort. If a check fails, disable the adapter, preserve deterministic operation and reopen D11 with a concrete failure. Repeat on dependency upgrades. Record the results in [acceptance](ACCEPTANCE.md) and the [decision log](decisions/README.md).
