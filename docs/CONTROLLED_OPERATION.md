# Using Rig and its controlled integrations

[Current task list](../Rig-tasks.html#plan) · [What was exercised](ACCEPTANCE.md#handoff-verification) · [Risk boundaries](SECURITY.md) · [Recovery guide](HANDOFF.md#start-here)

Rig keeps work in a local profile. An ordinary engineer can open a project, bring in reference material, ask for evidence, prepare changes and review a delivery in that workspace. Connecting an external service, running project code, editing a checkout and publishing a pull request each have their own requirements. **This source distribution cannot authorize a command worker.**

## Start a workspace

From an installed checkout with [the prerequisites](../README.md), run one launcher in a private terminal. Use a fresh private `HARNESS_HOME` when rehearsing. Leave the launcher open and keep its private link on this computer.

```sh
./install --local --no-voice
```

This starts the local workspace without starting a speech service. Select model routes in Settings. A local model server is optional. For connected audio without a bundled text model, see the [voice options](../README.md). Grant microphone access only to the intended foreground client.

For an authorized central workspace, use `./install --central https://your-approved-server.example`, replacing the example origin. Enter the device credential at the private prompt. Keep the original launcher running. Use the selector that it displays in another terminal with the same `HARNESS_HOME` parent.

```sh
./rig --central-profile SELECTOR studio
./rig --central-profile SELECTOR sync-status
```

Replace `SELECTOR` with the displayed value. The selector also supports `list`, `projects` and, on macOS, `mac`. Use `/team` in interactive Studio to open the connected board. If the server, identity or launcher is unavailable, reconnect before relying on shared data. An expired selector cannot choose an unrelated local workspace.

### Give Rig project context

Use the project picker to choose the project and the work item. Add only the repositories and folders you intend to include. The launch directory is a suggestion. Inspect revisions, incomplete coverage and possible upstream or downstream paths before relying on an impact estimate. A path of up to three edges identifies something to inspect. It cannot establish a production effect on its own.

The following are **interactive Studio inputs**, one at a time. Use the numbers returned by your own review. Paste plain text only, never credentials. In a single input use literal `\n` for a new line.

| Intent | Studio command | Decision |
| --- | --- | --- |
| Add a project reference | `/onboard add TITLE \| TEXT` | Inspect extracted statements. Use `/onboard set expiry YYYY-MM-DD` where relevant. |
| Organize personal or group references | `/onboard add-profile TITLE \| TEXT`, `/onboard add-team GROUP \| TITLE \| TEXT` or `/onboard add-org GROUP \| TITLE \| TEXT` | Team and organization labels in this library are private. Sharing requires a separate reviewed publication. |
| Save or abandon the preview | `/onboard save` with the numbers you reviewed, or `/onboard cancel` | Confirm only statements the cited text supports. |
| Explore evidence | `/onboard TOPIC`, `/onboard source N` | Check the revision, heading and line. Use `/onboard find TOPIC` if a topic starts with a command word. |
| Clarify a question | `/onboard answer N \| VALUE` or `/onboard skip N` | A skipped question can reappear in a new brief. A changed source requires a fresh review. |
| Request model help | `/onboard advice answer` or `/onboard advice questions` | Review quotations and the destination before sending. The preview expires. |
| Save a procedure | `/onboard steps`, then `/onboard save-steps` after reviewing the draft | Saving creates a private copy. Running it and updating it are separate choices. |
| Revisit material | `/library project` or `/library profile`, then `/library show N` | Inspect or review the relevant item before editing. |
| Maintain a reference | `/library edit N \| REPLACEMENT`, `/library renew N YYYY-MM-DD` or `/library withdraw N` | Edit replaces the entire text. Renewal uses midnight UTC. Check the new revision or withdrawal before relying on an earlier answer. |

A focused task can stay open while you move between its plan, documents, comments, proposed changes and evidence. Use the task and session identifiers to distinguish separate drafts for the same work item. A locally saved draft, a committed checkpoint and an externally applied change are three different events.

### Choose models and compare retrieval

Settings assigns **Chat, Code, Control, transcription, speech, image, video and embeddings** independently. Multiple roles can use one compatible deployment. Confirm that each route supports its assigned inputs. Only an explicitly configured, eligible fallback may handle failure. Without an eligible route, a connected action is unavailable. Saved work and local citations can still be inspected.

In **Settings → Diagnostics**, choose a saved route and enter a fictional sample. **Assistant control** returns a proposed navigation target without opening it. **Embeddings** shows the number of dimensions and keeps vector contents private. Inspect the selected route and any fallback. Cancel or edit an in-flight request to discard its answer. Cancellation cannot recall input already delivered. In **Settings assistant**, review suggestions before applying them.

Rig screens outgoing text, including prior exchanges, prompts and embedding batches, for credential patterns and active provider tokens. A refusal prevents dispatch to the fallback as well. This is a partial filter. It cannot determine what an image, video or recording contains. Keep credentials out of all samples.

For an optional retrieval comparison, choose an embedding route, inspect `/library show N` and identify a known relevant line. Use `/library compare N LINE \| QUESTION`, inspect the exact destination, question and 2–12 reviewed passages from the same source, then use `/library measure CODE` within 60 seconds. The comparison checks where the known section ranks. A pinned deployment can reuse the in-memory comparison for up to 90 seconds while access remains current. This does not start a background index, train a model, qualify an answer model or change the default search order.

### Discover tools privately

1. Use `/tools scan rig codex` to review just those locations. Other selectable locations include `claude`, `cursor`, `vscode`, `cli` and `organization`. An unreadable location may leave coverage incomplete.
2. Inspect the displayed source, protocol and destination. `/tools inspect N` requests metadata from a trusted loopback destination. Plain mode also requires the full destination digest. Do not run discovered commands or import credentials as part of discovery.
3. Use `/tools keep 1 3 ignore 2` with your actual choices. Review removals and replacements for the selected locations, then `/tools replace confirm` or `/tools cancel`.
4. Use `/tools TOPIC`, `/tools rate N yes`, `/tools rate N no` or `/tools forget N`. Removing a catalog entry leaves the installed software in place.
5. Use `/mcp configured` to review paired sources. A catalog entry alone grants no read or invocation rights. Review the specific descriptor and resource or tool inputs before using them. Stop and rediscover after a changed descriptor, expired session or lost grant.


## Pair scoped services

This section is for a trusted operator. The regular settings page configures models and reviews connections. Enrollment belongs to the operator so that a page, a discovered tool or a model cannot install its own access. Treat the examples as message **shapes**. Never put bearer values, tokens, full profile records, raw provider replies or private signing material in a repository, command arguments, logs or screenshots.

While the private launcher is still running, choose the intended project. Open an existing task and session if the operator needs a site journey. In Web choose **Show private pairing IDs** in Project knowledge. On Mac choose **Show IDs** in the private project map. In Studio type `/pairing` directly in a private interactive terminal. Check the profile, project, checkout generation, optional session and sources against the intended selection. A repository needs a current local scan. Use `/context-map` to match Studio source numbers to names. No grant or network read occurs. References are displayed briefly. Plain terminal scrollback can retain them. Never include the output in model input or support logs.

Use [the setup reader](../scripts/setup.ts) and [the daemon enrollment handler](../src/daemon.ts). For an existing private profile, stop its previous launcher cleanly. Supply one UTF-8 JSON object on a private FIFO or socket to `./install --local --no-voice --connections-stdin` and close the writer. The limit is 32,768 bytes. Include `version` equal to 1, the original `profileId` and one or more of the following fields. Omit unused fields. Use distinct local service ports. Expiration times are milliseconds since the Unix epoch. An invalid or mismatched enrollment rejects startup.

| Field | Contents | Limit of authority |
| --- | --- | --- |
| `providers` | Up to eight records containing `port`, `bearer` and `expiresAt`. Include the relevant `projectId` and issued subscription, format and scope fields for a project feed. See [relay enrollment](../src/incident-feed.ts). | A project grant is tied to its available private root. Archive, relink or loss of access invalidates the grant. |
| `gateway` | Version 1, a `source` with `id`, `protocol` and exact loopback `url`, plus `bearer` and `expiresAt`. See [the gateway binding](../src/lab/manifest-gateway.ts). | The credential stays with the daemon. A changed descriptor or revoked authority requires another review. The older `--gateway-stdin` accepts only a single pairing up to 4,096 bytes. |
| `forge` | Version 1, `context`, `origin` and a `sources` list. The loopback fixture takes a port. An approved HTTPS origin requires a pinned IPv4 address, `serverName` equal to `api.github.com` and private authorization. See [enrollment](../src/forge/map.ts). See [the private exercise](../scripts/verify-connections.mjs) for the source, repository, account, checkout, branch, commit and service bindings. | Only the mapped source and authorized revisions are available. Compare the proposed revision before refreshing a map. |
| `journey` | `origin`, `address`, `certificateSha256`, `routes`, `expiresAt` and the specific `projectId`, `workItemId`, `taskId` and `sessionId`. See [site grants](../src/journey-grant.ts). | One HTTPS origin, 1–32 exact routes, at most five minutes and ten reads. The client cannot substitute a URL, headers or account. |

A private pairing cannot be combined with central enrollment. Never copy test credentials into an operational profile. Stop the paired processes and retire their grants at the end of the session.

### Review before connection

- **Event and read relay.** Use [the relay](../scripts/provider-relay.ts) with [version 2 enrollment](../src/provider-relay/enrollment.ts). First submit `action=preview` with the intended identity, scopes, policy, port and destinations. Inspect the returned binding and expiry. Supply the same selection, its binding, explicit confirmation and separate credentials only for `action=start`. Keep the relay bearer separate from the upstream credentials. The version 1 loopback exercise uses fictional services.
- **MCP bridge.** Use [the gateway](../scripts/mcp-gateway.ts) in version 2. Inspect `action=pins` with the context and proposed bridge. Compare the returned binding, descriptors and digests with the approved inventory. Start a new session with those reviewed pins, distinct upstream and downstream credentials and bounded pages and requests. Review a read separately. Recheck the source after any change.
- **Investigation.** Link the subscription to the intended private project. Review the issuer, event identity, severity, timestamps, coverage and evidence before relying on a conclusion. A repeated event must not start a second investigation. A resolved event remains history. A missing metric window is unknown. A measured zero is evidence for that interval only.
- **Taught web procedure.** Review each visible target inside the Mac guide. The private HTTPS reader projects inert content and checks the origin and certificate. Redirects, authentication, active forms, cookie requests and unexpected observations can stop the run. On drift, compare the changed target or result. Keep a confirmed prefix if useful and review a new revision before saving it. Never export cookies or browser credentials to a model. This path does not drive an authenticated general-purpose browser.

## Review an isolated worker

Use a full trusted source installation with its locked dependencies and native sources for operator tasks. The [client-only packaging check](../scripts/verify-package.mjs) omits those tools. The following offline inventory reads files and existing evidence. It does not run a host probe, contact Docker, execute a job or install trust.

```sh
node scripts/worker-review.ts --manifest
```

Keep the report private. Interpret its fields separately.

| Field | Interpretation |
| --- | --- |
| `gate` and `recorded` | Historical guest evidence for the recorded mode and runtime. A previous pass cannot grant a new job. |
| `rootStatus` | `no-compiled-roots` in this distribution. A separately reviewed operator build must bind an installation, epoch, owner and independent reviewer. No environment or UI override exists. |
| `checkoutPackage` | `linux-required`, `broker-missing` or `present`. Presence only describes packaged bytes. No addon is loaded by this check. |
| `executionAllowed` and `trustInstalled` | Always false for this offline utility, including after signatures match. |

The [worker review tool](../scripts/worker-review.ts) also accepts an offline private packet. Identify an installation against the measured build, runtime, project, journal anchor, endpoint and two public job keys. Prepare only after independently observing all ten [review controls](../src/isolation/installation.ts). Verify separate owner and independent signatures over the exact, role-specific signing bytes and report commitments. All four keys must be distinct. Never send private keys. The operator store still checks current authorization, times, runtime, supervisor, receipts and the exact job. Changing the package invalidates the reviewed identity. Read the [host probe warning](SECURITY.md#host-probe-warning) before any isolation exercise.


## Delivery and recovery protocol

The [delivery operator](../scripts/delivery-operator.ts) is a separate attended process for an approved installation. These are integration contracts for a trusted front end. The normal daemon, a voice confirmation and a model cannot mint worker, checkout or provider grants.

1. Open the current delivery in Web or Mac, or use `/deliveries` and `/delivery N` in Studio. Review its private operator reference. Stop the launcher cleanly. Use the same explicit private `HARNESS_HOME`, an existing local profile and exclusive ownership. Managed team and sync profiles are excluded. Keep the checkout, Rig profile, private journal directory and separately controlled witness directory physically distinct. Protect private directories with mode `0700`.
2. Launch `node scripts/delivery-operator.ts` from the trusted package with private pipes or sockets for both input and output. Wait for one prompt at a time. Reply with one UTF-8 JSON line containing `version` equal to 1, the exact `promptId` and one `response` object. Never pipeline. The limits are 90 seconds per prompt, 15 minutes per session, 2 MiB per input frame, 16 MiB total input and 64 commands. A disconnect may leave a durable outcome. Inspect the journal before taking another action.
3. For the `reference` prompt, supply a [version 1 selection](../src/operator/session.ts) with `action`, `profileId`, `scope` and `installation`. Scope binds the exact project, work item, task, session and delivery IDs. A current review contains `proofId`, `expectedTaskRevision` and `expectedRevision`. A successor requires its own identity. Never reuse another project's receipt. When prompted for `read-git-revision`, verify the intended project and revision before returning the exact pin and confirmation.
4. For `provision`, supply the [registration](../src/operator/storage.ts) with `installationId`, `runtimeDigest`, endpoint, distinct Ed25519 public keys `operatorSpki` and `reviewerSpki` in base64 DER, `journalDirectory` and `witnessDirectory`. Retain the returned anchor privately. If the first reply is lost, `provision.receipt` can read only a matching, untouched installation from the same original stores.
5. Use `identify` with the retained anchor and intended selection to obtain the activation digest. The independent operator controls its witness, `activation.sha256` in the witness directory. Each witness must be owner-only, mode `0600`, with exactly 64 lowercase ASCII hex characters and no newline. `open` must use the same selection and current evidence. The next `command` prompt includes the last result. Close explicitly with `close`.
6. With independently admitted job inputs, `prepare` returns the plans and the signing bytes for missing approvals. `approve` needs two separate exact signatures. Review `status` before `run`. Use `cancel` or `reconcile` after interruption as appropriate. A known failure can lead to a bounded reviewed correction with the original checks. An uncertain dispatch cannot be repeated. A report supplied by a user is never proof that the worker ran it.

### Checkout and publication

The [effect handler](../src/operator/effects.ts) supports a separately packaged Linux broker for an exclusively controlled checkout. The [offline packaging tool](../scripts/build-checkout-operator.ts) does not install trust. A protected original, independent witness, confirmed tests and a fresh decision on the exact paths, tree, modes and index are required.

For actions that support `describe`, first request `describe=true`. A `requires_witness` reply specifies the role and pin for `exchange.sha256` or `publication.sha256` in the witness directory. After independent review and placement of that witness, submit the identical request without `describe` before its expiry. Never substitute a witness from another activation or modify the payload after the decision.

- `checkout.create` asks for `checkout-retain`. Protect the exact original **outside** the project before returning the retained pin. Decline with a null retention response if storage fails. Keep the journal identity and approval key with the recovery record.
- After a lost creation response, `checkout.created` checks the original, journal ID, approval key and matching witness before returning an untouched initial receipt. After use, inspect `checkout.position` and `checkout.history`. Never create a replacement journal to get past a mismatch.
- `checkout.review` binds the operation to the current position. `checkout.permit` and `checkout.recover` require a new decision for an interrupted effect. A previous proof can support historical inspection or safe cleanup after an edit. It cannot authorize finishing a changed proposal. Preserve unrelated edits and stop on disagreement.
- For an approved repository use `publication.compare`, inspect the precise branch, commit, proposed text and required checks, then `publication.review`. Provider access and submission confirmation are separate, short-lived steps. On a lost reply read `publication.history` and compare the actual provider record. Never automatically repeat a submission or merge a pull request.

### Service recovery

The [failover operator](../server/failover-operator.ts) is separate from the client and ordinary service startup. It uses a stopped service volume, trusted target identities and a separate witness. Check the current position and any interruption before continuing. Fence the old writer and check the restored authorization state before admitting a replacement. A disposable database exercise cannot determine a company's downtime or data loss limits. Record those and the approved staging destination separately before any real exercise.

Check `lossMeasurement.version`, `basis`, `snapshotAt` and `measuredAt` in the recovery receipt. Version 1 labels a transaction measurement `before_commit`. If recovery discovers the image was installed after a lost reply, `staged_image` refers to the staged snapshot only. Obtain independent records for the actual interruption and loss. Never infer either from a staged measurement.

For a local disposable rehearsal, the following commands require a local Docker engine with Compose, cached `node:24-bookworm-slim` and `postgres:17-alpine` images and npm cache entries matching the server lock. Choose only the affected mode. A cache miss stops the offline build. Investigation and failover use an internal network. Readiness also probes the loopback client.

```sh
RIG_FIXTURE_OFFLINE=1 node scripts/verify-service.ts --readiness
RIG_FIXTURE_OFFLINE=1 node scripts/verify-service.ts --investigation
RIG_FIXTURE_OFFLINE=1 node scripts/verify-service.ts --failover
```

Each invocation uses a separate project and removes its own fixture resources. Do not clean unrelated Docker projects. For a Linux reinstall, keep the private profile outside the install directory. Stop the daemon, retain the profile and its independent recovery data, then reopen with the original connection mode. Use the new session link.

## Decide what remains

Run `node scripts/tasks.mjs --scope` to split open technical work from decisions and required human observations. See [isolated results](ACCEPTANCE.md#isolated-local-qualification) for the evidence still needed from the owner.

Use `node scripts/tasks.mjs --coding` for source work, `--guarded` for what each restricted path implements and still requires, and `--needs` for the first unmet dependencies. Check `F18.6` and `F25.1` separately for the held-out model comparison and integrated build. The [acceptance record](ACCEPTANCE.md#handoff-verification) distinguishes fixture results, independent evidence and attended observations.
