# Integrations and discovery

The [current broker](../src/lab/broker.ts) supports approved synthetic MCP and direct reads, alongside two opt-in local observations. Deployment-specific discovery remains a design target. The [acceptance log](ACCEPTANCE.md) records what has passed.

## What Rig can discover

For each discovery request, the daemon takes an explicitly selected project ID and checks the project's approved sources. It shows where each candidate came from, which account and environment it applies to, when it was checked and which operations the project allows. A discovery result grants no permission to call a tool.

| Source | What Rig can learn | Boundary |
| --- | --- | --- |
| User-selected local configuration | Server aliases, transport types, skill names and configuration origins from supported formats | Preview selected files locally. Ignore embedded secrets and executable directives. Never scan the launch directory, expand shell expressions, run an installer or start a discovered process. |
| Managed catalog or private registry | Approved service identities, owners, versions, endpoints, policies and deprecation notices | Authenticate first and import only visible entries. The [public MCP Registry](https://modelcontextprotocol.io/registry/about) describes public offerings. Keep internal names, endpoints and searches private. |
| Approved MCP server | The tools, resources, templates, prompts and optional extensions it advertises to this caller | Query only a configured server after connection approval. An empty or partial listing says nothing about other servers or users. |
| Direct service API | A documented operation on a code host, issue tracker, build service, knowledge base or internal service | Use a narrowly scoped adapter. An approved [OpenAPI description](https://spec.openapis.org/oas/latest.html) can seed candidate mappings. Importing a schema never enables its operations. |

Connections have distinct states for configured, authenticated, discoverable, usable and unavailable. Keep the reason visible to an authorized operator. A user can preview local metadata without connecting. A change of endpoint, executable or publisher requires a new trust decision. No network scanning or automatic installation.

## One policy boundary

The TypeScript daemon owns the source registry, credential broker, [capability mappings](CAPABILITIES.md) and access checks for both clients. An adapter translates native identifiers, argument schemas, results, pagination and errors. The rest of Rig works with a stable project ID, capability ID, source reference and versioned evidence.

1. Bind the connection to a verified service origin, tenant, account and environment. Keep credential references in configuration and secrets in the device credential store. For remote MCP, follow [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) over HTTPS. Validate the issuer and intended resource. Never forward a caller token to a different service.
2. Require current source access, organization policy and project grants for the specific operation and target. Unknown access blocks discovery or use of protected data. Recheck before dispatch and before storing or returning results. The model, clients and isolated workers receive no host credentials.
3. Validate arguments, destinations and returned data against the approved mapping. Bound time, bytes, pages and rate. Keep only permitted evidence fields. Log redacted outcomes with source and operation IDs. A timeout after a possible write requires reconciliation before any further attempt.

The loopback Docker fixture models metadata sync. Its test tokens confer no service access. External executable adapters and skill scripts stay disabled until the [isolation requirements](DESIGN.md) are proven.

## Swapping a fixture for a connector

Use the same versioned adapter interface for [synthetic services](FIXTURES.md), MCP and direct APIs. Pass the daemon's validated project, caller, grant reference and deadline to each operation. The adapter holds no implicit current project.

| Proposed operation | Contract |
| --- | --- |
| `describe` | Return the connector version, stable source identity, environment, supported protocol and health. |
| `listCapabilities` | Return a bounded page of native operation descriptors, input and output schemas, freshness hints and an optional opaque cursor. |
| `read` | Accept an approved mapping version, typed target and parameters. Return a typed result with upstream object ID, revision, observation time, source reference and completeness. |
| `watch` when supported | Emit scoped change or invalidation signals. A dropped stream triggers a refresh before reuse. |

Use distinct outcomes for denied access, missing data, incompatible schema, throttling, timeout and partial results. Keep provider-specific errors inside the adapter. A conformance suite should exercise identical requests against the dummy MCP server and direct service fixture, then compare normalized evidence, scope enforcement and failure handling. For the [Media scenario](examples/media-scenario.json), both routes should preserve the staging deployment of `image-B` in `deploy-1` and the 15-minute p95 comparison in `metric-1` (110 ms to 390 ms). Neither record establishes the cause.

For each project and environment, configuration binds a logical service to an approved adapter, source ID, mapping version and credential reference. Default to synthetic bindings. Once a real connector passes conformance and receives separate approval, change that binding without changing clients, skills or task logic. Revalidate access, clear affected caches and keep synthetic history distinct. Never fall through from a failed fixture to a real endpoint.

## MCP compatibility

The lab implementation uses the [official TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk). Keep protocol translation separate from [model SDK selection](SDK_REVIEW.md). The [test matrix](../test/lab.test.ts) exercises pinned MCP 2.6.0 packages against fictional services. Require independent wire-level fixtures to catch matching assumptions in a client and server built with one library.

The [bundled fixture](../fixtures/mcp.ts) supports two legacy versions. The [pilot adapter](../src/evidence.ts) requests `2025-11-25`, sends the initialized notification and calls the fixed synthetic `read_upload_contract` tool. The [fixture test](../test/fixtures.test.ts) separately checks `tools/list`. The pilot does not discover arbitrary servers.

| Protocol | Proposed client behavior |
| --- | --- |
| [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning) | Use `server/discover` to learn versions, identity and capabilities. Send protocol version, client information and capabilities in each request’s metadata. Follow the transport’s version rules. |
| [2025-11-25 and earlier](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) | Use the legacy `initialize` handshake, verify the negotiated version and capabilities, then send `notifications/initialized`. Keep compatibility handling in the adapter. |

For supported capabilities, enumerate `tools/list`, `resources/list`, `resources/templates/list` and `prompts/list`. Follow [opaque cursors](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/pagination) until absent or null. An empty string is a valid cursor. Report incomplete discovery if a limit or error interrupts pagination.

For modern servers, request supported list-change notifications through `subscriptions/listen`. [Resource content updates](https://modelcontextprotocol.io/specification/2026-07-28/server/resources) and list changes have separate filters. Invalidate affected entries and fetch fresh metadata on changes, reconnect or expiry. Respect [cache scope and lifetime](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/caching). Partition private results by authorization context, server, project, method and parameters. Purge on revocation.

[Agent Skills](https://agentskills.io/specification) package instructions and optional files. Use `skills/list` and `skills/get` only when the server advertises the optional [beta Skills over MCP extension](https://skills.extensions.modelcontextprotocol.io/specification/beta/skills). Listings may omit addressable skills. A resource read only retrieves bytes. The [skill policy](SKILLS.md) governs verification, activation and permission to use individual tools.

## Rig as a read-only MCP server

Offer an opt-in local bridge for approved clients such as OpenCode. Bind each client grant to a project and allowed view. Require an explicit matching project ID for each query. Serve bounded views of the resume summary, verified knowledge references and available capabilities through the daemon. Filter before listing, ranking or returning links. Exclude raw notes, paths, secrets and transcripts by default. Any downstream model sharing needs a separate data policy.

Proposed read-only operations include `rig.resume.get`, `rig.knowledge.search` and `rig.capabilities.list`. Expose no arbitrary file reads, general proxying, tool execution, policy changes or writes. Disable the bridge by default. Treat each client handoff as an export. Permit only fields explicitly approved for that destination. Online-only material stays inside managed views. Revocation stops future disclosures. Rig cannot recall content already delivered to an external client.

## Failure checks for disposable fixtures

- Import a configuration containing a dummy secret and a startup command. Previewing it starts no process, sends no traffic and exposes no secret.
- Exercise both protocol versions, an unsupported version, an empty cursor, a repeated cursor and a disconnect halfway through listing. Preserve the distinction between unavailable, incomplete and empty.
- Change access between pages or before returning a result. Discard the affected results and ensure a second account cannot see cached titles or counts.
- Request another project or a write through the read-only bridge. Deny both, including after reconnect. Confirm revocation stops an already connected client.
