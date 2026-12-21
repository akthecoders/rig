# Security boundaries and open reviews

Rig is a local development harness with an optional disposable sync fixture. Use fictional records and credentials. The [acceptance log](ACCEPTANCE.md) is the record of tests performed. The controls proposed here for shared services and workers require separate verification.

## Host probe warning

**The current host-only control uses a private temporary directory, exclusive scratch files and an ephemeral loopback listener.** It cannot authorize guest execution. The [normal suite](../test/worker-isolation.test.ts) checks the safe control and pre-start rejection cases. Keep `HARNESS_GUEST_TEST` unset for routine verification. Read recorded status with `./rig isolation`. No worker is enabled.

Historical warning for `76a7fa3` and earlier copies of that probe. The old code attempted writes to fixed host files, including `/etc/hosts` and `/etc/resolv.conf`. Do not run those historical controls on your workstation. Never use elevated privileges for a probe. Running guest trials or changing isolation evidence requires separate scope.

## Threat model

Protect project identity, source, local notes, credentials, task state, review decisions and evidence. Treat checkout content, discovered tools, remote responses, generated artifacts and model output as untrusted. The current local trust boundary assumes the OS account and Docker operator are trusted. A compromised process running under that account can reach the registry. Docker administrators can inspect fixture configuration and data.

| Risk | Current behavior | Required before broader use |
| --- | --- | --- |
| Wrong checkout or stale edit | Launch directory suggests a project. Explicit IDs scope operations. Local edits check revisions and relinking clears evidence grants | Bind each action to the verified checkout identity, project and current revision. Reject a replaced checkout or changed scope |
| Data disclosure | The daemon checks state directory ownership and permissions, uses a private Unix socket and stores SQLite state locally. Explicitly shared aliases and bounded lifecycle metadata can leave the profile | Review outbound fields, classify names as potentially sensitive and enforce per-source permissions before discovery, ranking, display or export |
| Impersonation or cross-team access | Loopback HTTP and static bearer tokens simulate owner and device scope | Require authenticated encrypted transport, registered devices, revocable identities and project-level authorization. Deny unknown access and invalidate dependent data on revocation |
| Malicious instructions or exfiltration | Two fixed read actions require project grants. No general agent execution path exists | Keep credentials with the [broker](INTEGRATIONS.md), validate tool requests independently and treat retrieved instructions as data. Never send host credentials or the Docker socket to workers |
| Duplicate or uncertain writes | Fixture leases check device and generation. Expired or archived running jobs can enter `needs_reconciliation` | Expose blocked work and evidence to authorized reviewers. Require an explicit recorded resolution. Never retry an ambiguous write automatically |

The local socket relies on filesystem ownership. The fixture token map and database password reside in environment variables. Keep them out of logs, tickets and examples. The v1 fixture binds a token to an owner. The v2 fixture checks fictional organizations, principals, devices and project roles. Neither provides production identity or authenticates the server behind a reused loopback port. Keep tokens disposable and use a separate profile for each binding.

The [team journal](../src/teams/device.ts) has a pinned local identity. Losing or substituting it blocks startup. Reconcile against the independent history before any cutover. A [legacy metadata send](../src/sync.ts) records an attempt before transmission. A missing receipt leaves that event unresolved across restart. Only the originating device can obtain a matching receipt. Invalid legacy labels are quarantined by reference. An archive still closes access to a registered or linked checkout.

The [resolution panel](../mac/Sources/HarnessMac/ResolutionPanel.swift) reads case references through a separate local socket route. A team profile always displays the same navigation control, including when no case is visible. Administrative or read access alone cannot reveal independent receipts. Confirming uses a short-lived, single-use reference bound to the current context and proof. Failed access checks retire the pending review. Closing a case changes only the synthetic ledger workflow and cannot resend the original effect.

## Browser and central setup

The [local web bridge](../scripts/web.ts) binds only to 127.0.0.1. A random key per process travels in the initial URL fragment and is removed from the address bar. The browser keeps it in session storage. Treat the private terminal link as a credential. The browser checks and server enforce a fixed host, exact origin and session header. Only the interface files and synthetic reports are readable without that key. No central token is sent to the page. A malicious local process with access to the user's terminal or browser remains outside this boundary.

The [installer](../scripts/setup.ts) accepts the device token from hidden input or a bounded stdin pipe. The daemon receives it on a private pipe. It verifies the same organization, principal and device at every authenticated open. HTTPS requires a trusted certificate. The explicitly addressed HTTP test exception is loopback only. An untrusted or unavailable central server cannot cause silent fallback or data upload.

The optional built-in voice pipeline uses private sockets, explicit recording, verified local binaries and a network-denied subprocess policy. Whisper receives audio via stdin. The speech synthesizer writes a temporary WAV in a private directory. Chat text is held in the browser tab. Stop Rig to close the inference process. Crash recovery, hostile local applications and secure erasure of temporary OS files remain separate concerns.

## Configured providers and consent

[Settings](ENGINEERING_LOOP.md#models-and-tools) can also send explicitly requested inference to a configured provider. A remote route changes the data destination. Verify the endpoint, retention terms, model authorization and allowed inputs before use. Use synthetic endpoints here. A local HTTP service can forward requests elsewhere. The provider’s networking policy is outside Rig. Activation is per daemon session and the private settings file excludes tokens. Never place credentials in labels, model IDs or paths.

The local event adapter accepts bounded text records from a selected loopback path. It cannot grant tool permissions, instruct a model, acknowledge a page or approve its findings. The attached training tab has no general network navigation or exported authentication state. [Shared recommendations](ENGINEERING_LOOP.md#who-learns-what) rely on enrolled identities, current consent and explicit reviews. A private server record can be linked to a principal. Small-group thresholds alone cannot guarantee anonymity.

## What the isolation gate measures

The [launch specification](../src/isolation.ts) pins an image digest and requests a Linux container running as UID and GID 65534, with networking and IPC disabled, all capabilities dropped, no new privileges, a read-only root and limits of one CPU, 128 MiB and 32 processes. It supplies a read-only synthetic workspace and a writable artifact directory. The probe checks the observed guest environment and the gate compares the returned report with the host-visible artifact.

The historical eight controls exercise bridge networking, an extra fixture directory, a simulated Docker socket created in the guest, a fake credential variable, root with capabilities, a writable workspace, a missing artifact mount and direct host execution. Each modeled condition must be demonstrated and rejected by its corresponding checks. No real host Docker socket is mounted. The suite does not measure isolation between Docker Desktop's Linux VM and its host.

Two distinctions matter when interpreting the [evidence](evidence/worker-isolation-gate.json) committed in `76a7fa3`. Re-evaluate later implementations against the current source and record.

- The historical fixture evaluated inspection data after the probe ran. The current fixture refuses missing or mismatched pre-start inspection. A real worker still requires a separate containment review.
- The current reader treats the historical schema as stale. It bounds the record size, rejects unsafe files, checks the specification, probe, evaluator and runtime fingerprints, and verifies the expected positive and negative checks. A matching record cannot authenticate a reviewer or establish current live containment. `workerPermission()` always denies write-capable agents.
- Independent fixture source review covered the created process state, masks, read-only paths, image and kernel identity, health checks, expected failure inventories and cancellation. Unexpected results stop the sequence. If creation has an uncertain outcome, investigate only the unique `rig.gate` label in that diagnostic. Never remove a container by guessing its name. The [recorded Docker trial](ACCEPTANCE.md#local-product-checks) covered a specific engine and guest. A different configuration requires fresh evidence.

## Operator and connection boundaries

The [operating guide](CONTROLLED_OPERATION.md) describes the separate enrollment, review and recovery interfaces. A private reference labeled with a team or organization stays local until an explicit publication. Discovery reads named configuration locations and can request approved metadata without adopting the discovered credentials or executing the listed commands. A catalog selection, permission to send excerpts to Chat and a one-time embedding comparison are separate decisions.

A [private connection packet](../src/daemon.ts) belongs to one existing profile. The gateway and provider relays accept bounded sessions on distinct ports. The Mac journey binds one HTTPS origin, exact paths, certificate, address, private task and expiry. It uses inert page projections. It cannot supply general browsing credentials or replay an authenticated session. Revisit claims after any authority or source revision change.

The [offline review](../scripts/worker-review.ts) distinguishes recorded measurements, matching signatures and compiled trust. The [default trust list](../src/isolation/installation.ts) is empty. No client, command flag or model request can add a root. The normal daemon cannot grant worker authority. The separate job and checkout paths require current, independently controlled evidence. Keep retained originals, witness records, private credentials, signing keys and activation files outside the workspace. A recovered receipt alone never grants a second effect. A prior proof can support historical inspection and bounded cleanup after a change. Require a fresh decision before any new forward operation.

## Independent review requirements

These are proposed release conditions. A passing probe alone cannot authorize a worker.

1. **Execution boundary.** Independently review the approved guest, runtime, launcher, evaluator and probe. Reproduce the positive and negative evidence after relevant changes. Verify pre-start denial, current permission checks, cancellation, resource bounds and cleanup. Git worktrees organize changes and provide no execution isolation.
2. **Change review.** Validate all returned artifacts against size, type, path and project constraints before opening them. Bind approval to an immutable diff, base revision, target, action, evidence and policy version. Revalidate access and contents at dispatch. Changed inputs require fresh review. Keep tools disabled by default.
3. **Shared data.** Exercise separate teams, revoked devices, offline access, stale caches and forbidden metadata. Keep restricted shared content out of offline storage by default. Verify retention, deletion and [off-host recovery](SELF_HOSTING.md#what-a-private-service-would-still-need), including that restores cannot revive expired grants or silently replay uncertain work.
4. **Operational approval.** Record the scope, reviewed versions, evidence, limitations, reviewer and rollback decision. Review remote Git, real service connectors, model data sharing and any deployment independently. A fixture pass grants none of these permissions.
