# A fictional engineering organization for Rig

Use this as the design for testing integrations without an employer account, external network or real source data. Two independent fictional datasets cover [people, reviews, CI, incidents and handovers](examples/work-scenario.json) and [API compatibility, deployments and revocation](examples/media-scenario.json). They supply 18 answer keys. The [Relay fixture](lld/RELAY.md) adds one integrated feature, document and incident scenario against four transport configurations. Keep its clock, state and grants independent of both datasets. These are specifications for a future runner.

## What exists today

- [North, Media and Relay](../fixtures/lab/seeds.ts) back [ephemeral loopback services](../fixtures/lab/services.ts). Use `./rig lab cases` for the current scenarios and `./rig lab work on-call current` for a single case. The [broker](../src/lab/broker.ts) exercises current and legacy MCP, direct and mixed routes. `/lab` in [Studio](../src/studio.ts) creates a private Relay workspace.
- [Dispatcher tests](../test/relay-rpc.test.ts) cover grants and recovery. The [Swift bridge test](../mac/Tests/HarnessMacTests/RelayTests.swift) combines native state, terminal input, daemon restart and a stale decision. The [comparison harness](../src/model/index.ts) has only a scripted model endpoint.

- [MCP program](../fixtures/mcp.ts) speaks legacy JSON-RPC over stdio. It serves one synthetic upload contract and rejects an unsupported write. The [evidence adapter](../src/evidence.ts) calls that fixed read or checks the HEAD of an explicitly enabled ordinary local checkout.
- [Fixture tests](../test/fixtures.test.ts) also seed a temporary bare Git remote, clone it and fetch. These Git setup commands belong to a test harness. They confer no Git permissions on agents.
- [Docker sync test](../test/docker-sync.test.ts) creates its own loopback metadata and task service with fake identities. The fixture does not implement issue tracking, CI, monitoring or release history.

## Test topology to build

Create deterministic TypeScript service implementations over one fictional dataset per test. For a given logical source, put both a direct API and an MCP façade in front of the same state. Validate the two protocol translations independently. Exercise the real daemon, connector policy and client entry points. An in-memory shortcut alone cannot prove the wire behavior.

| Fictional source | Operations to emulate | Interesting failures |
| --- | --- | --- |
| Work tracker | Search tickets, read versions, requirements, dependencies, comments and owner | Revised requirement, stale search hit, private comment, missing page |
| Source control | Two real temporary Git repositories with local bare remotes plus synthetic PR, diff, review and owner metadata | Duplicate repository name, moved checkout, changed base, denied push |
| Monitoring | Metrics by service, environment and time window, alerts, incident links | Mixed units, missing window, late sample, throttling, no trace |
| Release platform | Build digest, environment, deployment status, feature flag, rollout and rollback | Merge without build, partial rollout, disabled flag, reversal |
| CI | Runs by commit, test cases, attempts, required suites and bounded logs | Same failure on base, missing suite, inconsistent reruns |
| Catalog and knowledge | Service owners, API contracts, examples, decisions, approved skills and revisions | Stale example, hidden caller, retired skill, contradictory source |
| Access directory | Separate fictional organizations, teams, principals, devices and source grants | Revoke while paginating or ranking, rotate a test token, expired visibility cursor |

Include directory lookup, review assignments, CI coverage, time-bounded rotations, issue tracking, contract reads, local Git, monitoring and release records. Keep vendor names and customer endpoints out of shared fixtures. Exercise only the service behavior needed for the cases.

Prefer stdio for the bundled MCP program. For wire tests use a private loopback listener on an allocated port, a per-run namespace, an injectable clock, random disposable identities and a request log with no secret material. No external fallbacks, ambient credentials, customer configuration or global cleanup. Keep mutation tests inside the test harness, including fake destructive operations that record an attempted denial without performing it. Stop only owned processes and remove only owned test state, even on failure.

## Directory and engineering work

Use the [work dataset](examples/work-scenario.json) with the [identity cases](IDENTITY.md). Reset for each case. Apply only the named variations, then resolve the caller's organization, grants and permitted accounts. A plain handle searches the directory. A source-qualified handle searches confirmed links. For this dataset, an open review **for** a person means requested from that person. Activation of a review or assignment is outside the test. A handover previews only records both parties can read. Nothing is sent.

Seed the directory, code review, tracker, service catalog, on-call and CI providers independently. Run a lookup by verified email, directory username and forge handle. Confirm one person, one review and unchanged authorization. Reassign the email and verify the old review stays with the original account. A bot's build success and integration checks on another revision cannot fill a gap on the reviewed revision. Treat the two datasets as distinct synthetic organizations.

## Dataset contract

[media-scenario.json](examples/media-scenario.json) is a versioned input and expected-answer file for a future fixture runner. Never pass the answer key, grants or hidden records into a model. Seed services from records, then drive mutations separately from a test controller. Compare answers using independent assertions.

- Start each case from a fresh copy at the dataset clock. Apply only the listed mutations, in order. An explicit `asOf` overrides the query time. Events after it are invisible. Mutations without their own clock occur just before the query. Map project aliases to registry IDs and commit aliases to fixture commits. Never use an alias as a production identity.
- Bind each actor to the intended project and require both `requires` and every listed `alsoRequires` grant for a record. The linked caller is a combined view. Contract access does not expose Media source. The operations projection permits telemetry and deployment facts independently. A missing grant, project binding or mapping denies access.
- For a superseding version, copy unchanged fields, apply the replacement and retain the old record as permitted history. For rollback, retain the deployment and emit a linked reversal event. For revocation, warm all applicable caches first, revoke, increment visibility revision and reconnect.
- Treat the ticket's 5 MB as 5,000,000 bytes. The fixture's 1 MiB equals 1,048,576 bytes. The candidate replacement limit is 524,288 bytes. Never silently round a decision boundary.
- Match a caller to an interface by service, method and path under the same authorized source mapping. Keep the caller revision and cite both contract versions for historical comparisons. Match deployment to build by artifact identity and metrics by service, environment and measurement window. These synthetic identifiers stand for versioned source relationships. A similar name or a coincident timestamp alone proves nothing.
- Add negative variations to the future suite. Include a different service deployed at the same instant, an unrelated caller, a missing relationship and a query on each side of the 10:05 UTC rollback. At 10:00 the deployment succeeded. At 10:06 it was reversed. Removing a necessary link must leave the corresponding conclusion unknown.

For bridge tests, explicitly authorize the synthetic test client for the required exportable fields. Repeat with an online-only view and check those fields are withheld.

| Case | Expected result in the terminal, Mac client and permitted read-only MCP view |
| --- | --- |
| `reuse` | Cite ticket and authorized contract. Flag incompatible size and ask for a decision before coding. No upload or service write. |
| `restricted` | The ticket is visible. Report insufficient evidence without revealing a restricted service, title, count or citation. |
| `impact` | A 900,000-byte existing caller fit v1 and exceeds v2. Show which assumption changed and propose tests at the limit and one byte above. State coverage limits. |
| `diagnosis` | Staging upload p95 rose from 110 to 390 ms across equal 15-minute windows around the deployment of `image-B`. Causation is unknown. |
| `release` | The staging rollout was reversed. The build remains historical. Production and customer exposure are unknown. |
| `revoked` | The previously visible contract and dependent results disappear from lists, search, citations, model inputs and generated advice. Preserve permitted local work. |

## Prove the adapters can be replaced

1. Run the same requests through MCP only, direct API only, then both. Check the canonical capability, source identity, revision, completeness, typed evidence, errors and denied operations. Two routes to one event produce one supporting case.
2. Add a second provider with different field names, time units and pagination. Change only the approved binding and mapping. Keep the task, clients and expected answers fixed. Test both protocol generations in the [integration design](INTEGRATIONS.md).
3. Inject a changed schema, duplicate delivery, out-of-order update, timeout, invalid response, unsupported capability, malicious instructions and a revoked permission. Assert no privilege expansion, no hidden data in diagnostics and no silent fallback on denial.
4. Add a second organization reusing the same ticket key, service alias and fixture timestamps. Assert no data crosses scopes. Repeat the [Settings skill exercise](SKILLS.md) with independent changes and duplicate evidence.
5. Restart the daemon and reconnect clients. Capture fixture version, seed, transport matrix, environment, commands and outcomes in the [acceptance log](ACCEPTANCE.md). Distinguish skipped, unverified and failed cases.

A real provider requires its own approved mapping, scoped local connection and conformance evidence. Recheck data handling and user authorization separately before any real connection. Changing transport should retain the same behavior. Replacing a synthetic source with a real one creates a distinct identity and invalidates prior grants, caches and evidence applicability.
