# Running Rig locally

**Current scope.** Rig runs on one device without a server. The optional [Compose stack](../compose.yaml) is a disposable loopback fixture for metadata sync and task leases. It has no production authentication, TLS, worker or recovery service. Use fictional data, separate directories and a local Docker engine. Keep the service off the LAN and never forward its port.

## Local registry

From the repository root with Node.js 24 or newer, run `npm ci`, then `./rig daemon`. In another terminal use `./rig list` or `./rig studio` for tasks or `./rig projects` for the picker. Both terminals must use the same private `HARNESS_HOME` if set. Use a short absolute path owned by the current account with mode `0700`. Stop the daemon with Ctrl+C. The daemon takes an exclusive SQLite lock before reclaiming a stale socket. Preserve the entire profile, including WAL files, the local recovery markers, the team journal if present and the independent receipt seal. Never delete a marker to bypass recovery. Use `/pending` in Studio after a lost response. `/fence REQUEST_ID` may cancel an unresolved eligible private edit after lookup. A mismatch or missing history requires offline reconciliation. Never reissue a consequential action because of a timeout.

### Local storage and profiles

Every profile owns one device and principal. The first upgrade verifies the legacy tables, saves a consistent `before-v2.sqlite` copy and installs the ordered migrations. Private text and historical evidence remain on the device. Restore procedures must reconcile deletions, revocations and newer receipts independently. A rollback to an older registry with a surviving newer seal is refused. The [synthetic recovery test](../test/restore.test.ts) opens a separate offline copy after stopping the writer. It checks the chain of receipts and cancellation fences against an independently retained seal. [Generation rotation](../src/storage.ts) clears the checkout evidence policy and invalidates earlier confirmations. Losing the seal, rolling back both files or losing a whole device requires separate reconciliation. No command here authorizes restoration into a production system.

[Service recovery](../test/team-recovery.test.ts) exercises a frozen in-memory organization with independent lifecycle, authority and action records. It rejects an incomplete history, changes the service incarnation and holds uncertain actions for an authorized resolver. This rehearsal cannot certify PostgreSQL failover or replace a deployment recovery plan.

To exercise the team protocol, use the generated test setup in [the Docker suite](../test/docker-sync.test.ts). A separate clean profile can use `HARNESS_TEAM_URL` and `HARNESS_TEAM_TOKEN` for a v2 synthetic identity with a loopback origin. The [device client](../src/teams/device.ts) provides preview, explicit confirmation, recovery, snapshots and lifecycle checks. Keep this separate from the legacy variables used below. Never place credentials in client requests.

The [profile-loss rehearsal](../test/restore.test.ts) discards only the test's private working directory. A known-current external seal and matching offline copy recover local history with a new generation. A stale pair of files can agree with each other. Without independent evidence of currency, keep recovery offline.

### Team fixture checkout lifecycle

The [two-device exercise](../test/docker-sync.test.ts) demonstrates the local RPCs below. A project name and folder chosen for this device remain private. Only the fixture service can authorize the shared lifecycle.

1. Refresh the permitted directory with `sync.start`. Use a current project ID and revision. For a new link, `sync.link` takes `root`, a private `name`, `expectedRevision` and `checkoutGeneration` both set to the string `0`, and the observed `sharedRevision`. The daemon checks the remote lifecycle again before attaching.
2. Read `project.get`, then send `sync.unlink` with the current local revision and checkout generation. This clears the folder and grants on the device. Private drafts and shared authority survive. It never removes a checkout from disk.
3. To reattach, supply the updated local revision and generation, an explicit root and a fresh shared revision. Omit the original private name. An archived or unavailable remote project cannot be linked. `sync.lifecycle` reconciles known links against the fixture. Preserve the team journal and use `sync.status` to review pending outcomes.

### Local packaging exercise

Run `npm run verify:package` after installing the locked dependencies. To include Mac artifacts, first run `swift build --package-path mac`. The [script](../scripts/verify-package.mjs) stages the local runtime under a disposable directory, restricts module resolution, starts an isolated profile and runs a terminal workflow from another folder. It validates local Mac binary format and editor resource digests when available. It creates no installer or distributed build.

### Disposable service checks

Run `npm run verify:service` with a local Docker engine to exercise the [schema migration](../server/migrations.ts), [recovery](../server/check-recovery.ts) and service isolation on generated data. The command owns a new Compose namespace, a loopback port, isolated volumes and synthetic identities. It never uses an existing deployment. The migration rehearsal creates and removes its own randomly named test database. The recovery rehearsal restores one randomly allocated organization from a controlled snapshot. See the [measurements and limitations](ACCEPTANCE.md#postgresql-and-service-rehearsal).

The server checks a transactional baseline and refuses incompatible writers or an unexpected database shape. Preserve the original SQL for each recorded version. Adding a schema version requires an explicit forward migration and a rollback rehearsal. Keep the legacy device field unknown when registration authority cannot be established.

## Disposable Docker sync

With Docker and Compose running locally, `npm run test:docker` exercises the fixture using generated credentials and a unique Compose project. Its cleanup targets that project. For manual inspection, use the separate procedure below.

### 1. Check the manual project name

The [helper](../scripts/dev-docker.sh) always targets `local-ai-harness-dev`. Confirm the selected Docker context is local and that this project name is unused, including stopped containers and retained volumes. If any resources already exist, leave them untouched and use the automated suite instead.

```sh
docker context show
docker ps --all --filter label=com.docker.compose.project=local-ai-harness-dev
docker volume ls --filter label=com.docker.compose.project=local-ai-harness-dev
docker network ls --filter label=com.docker.compose.project=local-ai-harness-dev
```

### 2. Start the stack in terminal A

Use a fresh shell at the repository root. Generate a throwaway database password and two independent device tokens for one fictional owner. Keep the shell open for cleanup. Stop if any setup command fails.

```sh
umask 077
fixture_base=$(mktemp -d /tmp/rig-sync.XXXXXXXX)
mkdir "$fixture_base/a" "$fixture_base/b" "$fixture_base/source" "$fixture_base/receiver"
printf '%s\n' "$fixture_base"

fixture_secret() {
  node -p "require('node:crypto').randomBytes(32).toString('hex')"
}
token_a=$(fixture_secret)
token_b=$(fixture_secret)
export HARNESS_DB_PASSWORD=$(fixture_secret)
export HARNESS_FIXTURE_IDENTITIES="{\"$token_a\":\"demo\",\"$token_b\":\"demo\"}"
export HARNESS_PORT=0
scripts/dev-docker.sh up --build --wait
fixture_address=$(scripts/dev-docker.sh port control 8080)
printf '%s\n' "$fixture_address"
```

Check that the address is `127.0.0.1` with an allocated port. The control service is the only published port. Postgres stays on the Compose network. Never use a real registry for this demonstration. The database binds to the endpoint and token. Sharing requires explicit selection and a public alias.

### 3. Simulate two devices on this machine

In terminal A, start the first daemon. The subshell keeps the database password and token map out of the daemon environment.

```sh
fixture_daemon() (
  unset HARNESS_DB_PASSWORD HARNESS_FIXTURE_IDENTITIES
  export HARNESS_HOME="$fixture_base/$1"
  export HARNESS_SYNC_URL="http://$fixture_address"
  export HARNESS_SYNC_TOKEN="$2"
  ./rig daemon
)
fixture_daemon a "$token_a"
```

In terminal B at the repository root, substitute the temporary directory printed in terminal A. Use an explicit fictional name because an omitted name can expose the folder name.

```sh
fixture_base='/tmp/rig-sync.REPLACE_ME'
export HARNESS_HOME="$fixture_base/a"
./rig add "$fixture_base/source" "Demo"
./rig share REPLACE_WITH_PROJECT_ID 1 "Demo public"
./rig sync
./rig synced
```

Stop the first daemon with Ctrl+C in terminal A. Start the receiving daemon there with `fixture_daemon b "$token_b"`. In terminal B, switch to the matching private directory and copy the ID from the receiving device's `synced` result into the link command.

```sh
export HARNESS_HOME="$fixture_base/b"
./rig sync
./rig synced
./rig link REPLACE_WITH_PROJECT_ID "$fixture_base/receiver"
./rig list
```

The receiving folder must already exist. Linking maps it to the same project ID. No checkout files or resume details transfer. The picker and Mac client also offer Sync and Link. Sync is manual and bounded. A changed endpoint or token needs a fresh fixture directory.

### 4. Clean up this fixture

Stop the receiving daemon in terminal A. Confirm the Docker context and project are still the ones created above. The following removes this manual fixture's database volume along with its containers and network. Use it only for a stack you created as disposable.

```sh
scripts/dev-docker.sh ps --all
scripts/dev-docker.sh down --volumes
unset HARNESS_DB_PASSWORD HARNESS_FIXTURE_IDENTITIES HARNESS_PORT token_a token_b
```

Unset `HARNESS_HOME` in terminal B. After checking the printed path and contents, discard only that temporary directory. Compose does not remove host registries. Never prune Docker globally or delete another run's resources.

## Worker isolation commands

This is separate from the sync stack. **Read the [host probe warning](SECURITY.md#host-probe-warning) before running any probe tests.** Use a disposable, unprivileged test environment. The gate requires Docker Engine 24+, a local Unix socket, a Linux daemon with cgroup v2 and seccomp, and the pinned image already available. It invokes Docker with only `PATH` and `HOME` from the parent environment. Check the local default context. The gate never pulls the image itself.

```sh
docker pull node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
npm run gate:isolation
```

- `npm run gate:isolation` prints the verdict and exits successfully only for a pass. Missing prerequisites prevent the guest run.
- `npm run test:guest` runs the isolation test file including the full gate. `npm test` exercises the evaluators and host probe without requiring Docker by default.
- `npm run gate:record` reruns the gate and **replaces** [the evidence file](evidence/worker-isolation-gate.json), including on failure or an unverified result. Review changes before sharing.
- `./rig isolation` queries a running daemon for recorded status. It does not retest the guest or enable workers.

See the [acceptance log](ACCEPTANCE.md) for recorded results and [security design](SECURITY.md) for open review requirements.

## What a private service would still need

The following are proposed operating requirements. Changing the bind address of this fixture cannot satisfy them.

- Restrict ingress, authenticate users and registered devices, encrypt transport and storage, rotate credentials, isolate tenants and enforce source access and revocation on every read and write.
- Version migrations and event contracts. Rehearse upgrades and rollback on synthetic snapshots. Monitor sync lag, denied operations, stale leases and failed backups with redacted logs.
- Assign retention periods and deletion procedures to each data class, including derived indexes, audit records and backups. Keep device-local data outside shared backups by default.
- Define acceptable data loss and recovery time with the service owner. Rehearse an encrypted off-host restore into an isolated environment. Verify project scopes, revocations, event order, duplicate handling and unresolved work before allowing clients to reconnect. Record actual recovery time and data loss. Keep ambiguous writes fenced for human reconciliation.
