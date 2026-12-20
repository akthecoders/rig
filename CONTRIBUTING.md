# Working on Rig

The owner approved the [v1.2 synthetic build](docs/ROADMAP.md). See [governance](GOVERNANCE.md) for approval state and [licensing](COMMERCIAL.md) for unresolved external contribution terms. Stay within the recorded scope.

1. Read the [working rules](AGENTS.md), [handoff](docs/HANDOFF.md), [design index](docs/DESIGN.md) and [acceptance log](docs/ACCEPTANCE.md). Inspect the current diff before changing anything.
2. Select a scoped [plan item](docs/PLAN.md). Identify the user-visible behavior, versioned contracts, risks and fixture checks. Use invented records from the [fixture specification](docs/FIXTURES.md).
3. Exercise the affected client entry point and relevant tests. Preserve failure evidence and avoid recording private paths or secrets. Document any skipped checks and why they were skipped.
4. Update the handoff, linked specifications and acceptance evidence. Request independent review of the diff, tests, scope and failure handling.

## Public source checks

Use a public GitHub handle and its GitHub noreply address for both Git identities. Keep test projects, provider exports, walkthrough results and credentials outside this tree.

1. Review `git status --short`, `git diff --cached --stat` and the actual staged content. Check binary assets visually and listen to audio before including them.
2. Run `node scripts/check-publication.mjs --staged`. Review any flagged entry locally in `git ls-tree -r "$(git write-tree)"` order. This guard examines filenames, selected privacy patterns, media chunks and Git identities. Run a dedicated secret scanner as well.
3. After committing, run `node scripts/check-publication.mjs --commit "$(git rev-parse HEAD)"`. Compare the printed tree IDs. Inspect every outgoing commit, its message, signatures, ancestry and destination before any separately authorized push. Each invocation checks only one snapshot. Never push private historical refs or mirror this checkout.

The initial public snapshot has independent history. The optional historical upgrade check requires an existing private archive of the pinned source. Leave `RIG_UPGRADE_TEST` unset on public clones.

## Verification commands

Read the [host probe warning](docs/SECURITY.md#host-probe-warning). The historical probe at `76a7fa3` is unsafe. The current host control uses a private scratch directory. Leave the guest trial flag unset.

| Purpose | Command and scope |
| --- | --- |
| Local registry, CLI, synthetic MCP and Git | `node --test test/registry.test.ts test/fixtures.test.ts` excludes the isolation suite. Use a private disposable environment and leave sync variables unset. |
| Terminal and daemon | Try the [quickstart](README.md#try-a-local-project) with a fresh private `HARNESS_HOME` and unrelated launch folder. |
| Native Mac client | `swift build --package-path mac` checks compilation. Separately walk through `./rig mac` and record what actually worked. |
| Metadata and leases | `npm run test:docker` with a local Docker engine. The suite owns its unique stack. See [local operations](docs/SELF_HOSTING.md). |
| PostgreSQL and service operation | `npm run verify:service` exercises migration rollback, recovery of one synthetic organization and 20 clients on a dedicated local Compose stack. |
| Sustained service load | `npm run verify:service -- --load` uses a previously built matching local rehearsal image, two streams per device and three seeds. Rebuild with `npm run verify:service` after changing server sources. Same-day reruns print results without replacing prior evidence. |
| Individual model receipts | `node --test test/interactive.test.ts` exercises the local receiving ledger. [Individual model checks](docs/ENGINEERING_LOOP.md#individual-model-checks) explains the separate operator path. |
| Full local suite | `npm run typecheck` and `npm test` once per integrated change. Keep actual guest trials disabled. |
| Native flows and bundle | `npm run bundle`, `npm run inventory` and `RIG_MAC_TEST=1 RIG_WEBKIT_TEST=1 HARNESS_NODE="$(command -v node)" swift test --package-path mac` test the installed resources and a private fixture. |
| Mac draft field | Run `RIG_FIELD_TEST=1 HARNESS_NODE="$(command -v node)" swift test --package-path mac --filter nativeDraftFieldRoundTrip` separately. It binds AppKit callbacks to its temporary daemon and edits the native next-step field in a hidden window. |
| Mac review keyboard | Run `RIG_NAV_TEST=1 HARNESS_NODE="$(command -v node)" swift test --package-path mac --filter reviewKeyboardNavigation` separately on a Mac with Keyboard Navigation off. The test checks the default focus order in a hidden panel with its own disposable Relay daemon. It leaves system settings alone. Use `--scratch-path` with a fresh directory for a separate build while practice is running. |
| Three-client draft | In a dedicated process with Chrome and Playwright installed, run `RIG_CONTINUITY_TEST=1 RIG_PLAYWRIGHT="$(command -v playwright)" HARNESS_NODE="$(command -v node)" swift test --package-path mac --filter privateThreeClientInterrupt`. This delivers a duplicate monitoring alert during a private draft, resumes the original session and verifies the edited diff through Chrome and Studio. |
| Mac Guide | `node scripts/verify-guide.mjs` builds a separate AppKit host, shows two temporary panels and uses a private daemon. Run on an available desktop. The WebKit loopback denial check is included in the WebKit tests. |
| Native captures | Run separately with `RIG_CAPTURE_STUDY=1 RIG_MAC_TEST=1 HARNESS_NODE="$(command -v node)" swift test --package-path mac --filter studyWorkspaceWithPrivateDaemon` so AppKit callbacks bind only to the disposable profile. |
| Offline package | `npm run verify:package` uses a temporary copy of the installed runtime. On macOS it requires the Swift toolchain, builds Rig.app in that copy and checks the signed executable and embedded editor without opening a window. |
| Mac diagnostics | `RIG_LATENCY_TEST=1 HARNESS_NODE="$(command -v node)" swift test --package-path mac --filter InteractiveLatencyTests` exercises idle switching and the offscreen editor. See [measurement limits](docs/ACCEPTANCE.md#mac-latency-and-remaining-manual-checks). |
| Visible Mac test | Run `RIG_NATIVE_WINDOW_TEST=1 HARNESS_NODE="$(command -v node)" swift test --package-path mac --filter nativeRigWindow` separately on an interactive desktop. It opens only its own synthetic panel. Do not mix timing diagnostics with parallel suites. |
| Unscored Mac practice | `make ui-practice` opens the fictional profile with no timer or report. Press Return in that terminal to close it. See the [tester guide](docs/UI_TESTING.md). |
| Human walkthrough | Use `make walkthrough` in a Mac terminal to build Rig.app and record private participant observations in a disposable Relay profile. Review with `node scripts/walkthrough.ts --verify /absolute/path/to/results.json`. `node scripts/walkthrough.ts --check` verifies preparation only. See the [manual checks](docs/ACCEPTANCE.md#mac-latency-and-remaining-manual-checks). |
| Documentation | Run `npm run tracker:sync` after editing bundled material and `npm run tracker:check` to verify the result. Check relative links, anchors, examples, JSON syntax, command availability and `git diff --check`. Keep new documents reachable from the index. |

No production service, company repository, model key or external coding client is required. Keep architecture decisions and their rationale in [the repository](docs/decisions/README.md) so the next review can be reproduced.

## Try an archived hold

The [resolver fixture](fixtures/lab/resolver-daemon.ts) offers one recovered action and a final negative receipt. On a Mac with the sync variables unset, use a new directory for each run.

```sh
export HARNESS_HOME="$(mktemp -d /private/tmp/rig-resolver-XXXXXXXX)"
printf '%s\n' "$HARNESS_HOME"
node fixtures/lab/resolver-daemon.ts
```

In a second terminal, set `HARNESS_HOME` to the printed path and start `./rig mac`. Choose **Review holds**, **Show references** and **Inspect**. Confirm the independent receipt only if the details match. Check that a fresh read is empty. The fake identity expires after 15 minutes. Quit the client, stop the daemon and discard only this test directory. The team service and proof ledger live in memory. Nothing is sent to external systems.
