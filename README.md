# Rig

Rig is a local-first engineering workspace. Connect related repositories, turn requirements into a plan, investigate a page, review proposed changes and pick up interrupted work with its evidence intact. The Assistant, project workspace and Focus view share the same task context.

**Public source preview.** This snapshot supports local development and controlled trials. The [production release](docs/ACCEPTANCE.md#production-release-decision) is on hold pending independent evidence and [distribution terms](COMMERCIAL.md). Use fictional data and keep credentials, personal profiles and private evidence outside the checkout.

**Start with the [operating guide](docs/CONTROLLED_OPERATION.md).** It covers the private library, tool discovery, explicit model routes, central workspaces and operator controls. The normal daemon does not execute project commands or apply changes to a checkout. A separately qualified worker, checkout broker and scoped grants are required.

**Track development.** Open [the task plan](Rig-tasks.html#plan) locally or read [the handoff](docs/HANDOFF.md#start-here) on GitHub. Run `node scripts/tasks.mjs --coding` for missing source work, `--guarded` for restricted implementations, `--needs` for the earliest unmet requirements and `--scope` for the split between technical work, decisions and human observations. See [local results and remaining evidence](docs/ACCEPTANCE.md#isolated-local-qualification) before using a guarded feature. The [completion board](Rig.html#completion) tracks the separate [controlled verification cycle](docs/COMPLETION.md).

[Working features and limitations](docs/FEATURE_STATUS.md) · [Test results](docs/ACCEPTANCE.md) · [Mac tester guide](docs/UI_TESTING.md) · [Compare design and build](docs/previews/compare.html) · [Offline prototypes](Rig.html)

**Private commands.** Open **Rig → Private commands** on the web or enter `/do help` in Studio. Try `list projects` or `describe this screen`. On Mac, press **⇧⌘L** for Work by voice. The microphone starts only after consent. [Commands and boundaries](docs/ENGINEERING_LOOP.md#private-commands-and-evidence) · [Latest controlled results](docs/ACCEPTANCE.md#handoff-verification)

**Using a shared project.** When connected to a central profile in the browser, open **Shared projects**, choose the project and select **Research across scopes**. Start with private work and decide when to widen to team publications, approved organization patterns or fictional services. [Research and privacy](docs/ENGINEERING_LOOP.md#research-across-scopes)

**Local engineering build.** [Try a new goal](docs/ENGINEERING_LOOP.md#try-an-unfamiliar-goal), inspect [a cited result](docs/previews/adaptive-goal.png) or [explore the project map](docs/previews/adaptive-map.png). These captures use fictional inputs in the installed web client. You can start with an empty private project and no model. [See what was tested](docs/ACCEPTANCE.md#adaptive-build-verification).

**Working on a change?** Use the [project map](docs/ENGINEERING_LOOP.md#map-project-sources-and-search) to trace callers. In Files, [review a model draft](docs/ENGINEERING_LOOP.md#review-a-private-code-change), optionally request independent test suggestions and compare a changed base. For edits across TypeScript files, [check the proposed change and its callers](docs/ENGINEERING_LOOP.md#check-types-across-files) before saving a private draft. You can also [attach test reports and export a reviewed Git patch](docs/ENGINEERING_LOOP.md#keep-test-results-with-a-review). A [local incident bridge](docs/ENGINEERING_LOOP.md#follow-provider-reports) can attach follow-up reports while you work. [See the checks and limits](docs/ACCEPTANCE.md#private-engineering-workflows).

**Current engineering workflows.** [Walk through a fictional PRD and page](docs/ENGINEERING_LOOP.md#try-a-new-assignment-and-an-interrupting-page), [configure models and tools](docs/ENGINEERING_LOOP.md#models-and-tools) or [review how an individual pattern reaches a team](docs/ENGINEERING_LOOP.md#who-learns-what). The [new checks](docs/ACCEPTANCE.md#engineering-work-and-private-learning) cover local and synthetic use.

**Adaptive work.** In a private task, open **Work plan → Goals** to review proposed reads, check evidence and save an editable report. Add permitted sources in **Project knowledge**, then follow relationships up to three service hops. **Research across projects** works without selecting a task. [Private skills and delivery review](docs/ENGINEERING_LOOP.md#teach-a-procedure-and-review-a-change) stop before a checkout write, PR or deployment. See the [delivery board](docs/ADAPTIVE_EXECUTION.md#delivery-board) for limits. The [offline map](docs/previews/knowledge-map.html) and [planning diagram](Rig.html#architecture/adapt) remain design examples.

## Try the Waymark organization

[Open the recorded run](docs/previews/waymark.html) or [prepare the local drill](docs/ENGINEERING_LOOP.md#waymark-organization-drill). Waymark uses three teams, eight engineers and four Git repositories. Follow a failed change through repair, a release warning, an incident and a handoff.

- `make waymark-open` runs the drill and opens a private workspace and a team view for up to one hour. Docker Desktop shows `rig-waymark-…` with the organization API and PostgreSQL. The web clients and private daemons run on the host.
- `make waymark` runs once and cleans up. `make voice-check` opens browser voice practice. `make voice-mac` opens a disposable Mac app with Relay plus two Waymark tasks and local source, CI and metrics snapshots.

Use fictional data only. Closing the browser leaves the exercise running. Choose **Rig menu → Stop Rig** in either Waymark tab or press Ctrl+C in its terminal to discard this run.

## Start Rig

Use `./rig --help` for commands and `./rig --version` for the source version. Neither opens a profile. Run `./install --local --no-voice --check` to check local startup and stop the temporary processes. See [remaining engineering work](docs/FEATURE_STATUS.md#remaining-engineering-work) for what still requires development or live verification.

From this checkout run one command, or double-click **Install.command** on a Mac.

```sh
./install
```

Choose **1** for a private local server or **2** to connect to an existing Rig v2 server. A hostname or IP with optional port defaults to HTTPS. Use a trusted certificate matching the address. Enter the device token at the hidden prompt. For a private CA, set `NODE_EXTRA_CA_CERTS` to its PEM file before starting. The only HTTP exception is a test server on `127.0.0.1` with an explicit port. A failed interactive sign-in offers a separate local session. A failed noninteractive sign-in exits. Tokens are never accepted as command-line options.

The browser opens a private link. Keep this link on your machine. If automatic opening fails, use the link printed in the terminal. Keep that terminal open. **Stop Rig** in the browser or **Ctrl+C** in the terminal shuts down the server. Run the same command to return to saved work. Local mode defaults to `~/.local-ai-harness`. Central profiles use a separate directory under `~/.rig` for each server and device identity. `HARNESS_HOME` overrides the local folder or the parent of central profiles. Stop a previously running daemon on that profile before installing.

| Command | Use |
| --- | --- |
| `make install` or `./rig start` | Same interactive launcher |
| `./install --local --no-voice` | Skip all built-in inference. Use Rig without a model or assign provider routes in Settings |
| `./install --local --audio-only --mac` | Keep speech on a supported Mac and choose a connected Chat model. Omit `--mac` for the browser |
| `./install --local --voice` | Enable local inference and browser voice on the supported Mac build |
| `./install --local --voice --mac` | Build and launch the native Mac client with voice and a private browser link. Requires the Swift toolchain |
| `./install --local --no-voice --mcp-manifest "$PWD/fixtures/lab/mcp.json"` | Start the browser with two local MCP test sources |
| `./install --central rig.example.org:8443` | Ask for a device token and open permitted projects. The browser can show an authorized team board. Local drafts stay private |
| `./install --local --check` | Start and check the selected profile, then close it |
| `./install --local --port 4317 --no-open` | Use a fixed loopback port and print the private link |

**Upgrading a profile.** Keep a complete offline copy of your profile and its independent journals. Before migrating an older registry, Rig verifies a pre-upgrade copy. If a copy conflicts with existing history, preserve both and follow the installer message. Restoring only the registry can lose newer work or break receipt continuity. [Upgrade evidence](docs/ACCEPTANCE.md#f25)

The installer needs a POSIX shell, a writable checkout, curl and tar when fetching Node, and a SHA-256 utility. It can bootstrap a verified Node 24.24.0 archive into `~/.cache/rig` on Mac or Linux x64 and arm64 if Node 24.12+ and npm are missing. First use may download the locked npm dependencies. There is no sudo, background login job or cloud deployment. The clean-install test covered macOS arm64. The Linux arm64 rehearsal used an existing Node runtime and staged packages.

### Configure Rig

Start with `./install --local --no-voice` to skip built-in models. Open **Rig menu → Settings** to assign text, code, control, transcription, speech, image, video and optional embedding routes, configure MCP discovery or monitor a local assignment and incident bridge. A single compatible gateway can serve all roles. Review the destination and inputs before enabling a provider. Credentials and activation last only for this daemon session. Use fictional data for integration testing. Studio offers `/settings` and `/models`.

**From design to code.** In Delivery review, choose **Coordinate file changes** to [select saved passages and discussions](docs/ENGINEERING_LOOP.md#use-a-saved-design-in-a-change) alongside source snapshots. On a Mac with local audio, [Work by voice](docs/ENGINEERING_LOOP.md#review-a-code-request-by-voice) can send a separately reviewed TypeScript request to a configured Code provider. Chat permission alone never sends these files.

### Which model answers my questions?

In **Settings**, enable your provider and select its model for **Chat**. **Ask Rig** uses that assignment. A model available to the coding assistant is separate from a provider enabled inside Rig. For a supported Apple Silicon Mac, `./install --local --audio-only --mac` starts Rig with Whisper and local playback. A fresh profile leaves **Chat**, **Code** and **Control** unassigned. Choose **Chat** for questions. Control requires its own choice. Existing assignments are preserved, so check **Settings** when changing modes. [Connected setup and limits](docs/ENGINEERING_LOOP.md#connected-questions)

Use the optional embedding role for a [known-section comparison](docs/CONTROLLED_OPERATION.md#choose-models-and-compare-retrieval). Only the reviewed passages and question are eligible for that request. The comparison leaves normal search unchanged.

Each provider role can have one optional **Fallback provider** and **Fallback model**. Leave it at **No fallback** to stop when the primary is unavailable. Enabling another provider alone never selects it as a backup. Rig can still show saved work and drafts. [When a backup can receive a request](docs/ENGINEERING_LOOP.md#model-fallback)

In a private project, **Research → Answer with Chat** lets you review the exact question, excerpts and destinations before sending them once. Studio offers `/research answer` followed by `/research answer confirm`. Check the cited excerpts before relying on the result.

With **Speak replies** enabled and on-device playback selected, try “List tasks” or “What am I working on?” Rig can read the local answer even when you use a provider for Chat. A connected chat service receives general questions. Rig keeps this private task narration away from external speech services. [See the checks](docs/evidence/interactive-checks.json).

We used Codex models to compare responses on [fictional research and engineering cases](docs/ACCEPTANCE.md#f18). The evaluation runs separately from Rig. It does not configure a model for your workspace.

On Mac, **Work by voice** can send otherwise unanswered questions to the connected chat model while keeping transcription and playback on the device. Check the model and address in the panel and select **Allow this model to answer those questions**. The words you speak can contain sensitive information. Use fictional questions during trials. [See the routing and consent rules](docs/ENGINEERING_LOOP.md#connected-questions).

### Talk to Rig

[Compare Heart and Michael](docs/previews/voices.html) · [See the new control](docs/previews/talk-to-rig.png) · [Practice and check voice](docs/ENGINEERING_LOOP.md#check-physical-voice)

On a Mac with the [verified optional runtime](docs/DEPENDENCIES.md#optional-local-inference), `make voice-natural` installs the additional 93 MB Kokoro voice pack. Run `make voice-check` to try it in a disposable browser profile. New local voice profiles select Heart when the pack is available. In **Rig menu → Settings → Speech output** choose Heart, Michael or macOS Samantha and confirm the change. Saved routes take precedence.

Voice is optional. `--audio-only` verifies the pinned Whisper runtime and downloads about 148 MB of speech weights if missing. It requires neither llama.cpp nor Qwen. `--check` skips model downloads but can still prepare Node and npm dependencies and open the selected profile. For the full `--voice` route, this build checks the exact Apple Silicon Homebrew binaries and libraries for llama.cpp 1.0.0 and whisper.cpp 1.9.6 against [the recorded hashes](scripts/voice.ts). It downloads and verifies about 787 MB of [model files](scripts/voice-models.sh) when needed under `~/.cache/rig/voice-v1`. Other runtime builds require verification. Use `--no-voice` if the runtime check fails. [Dependency details](docs/DEPENDENCIES.md#optional-local-inference).

Select **Assistant → Talk to Rig** for a spoken conversation. After microphone permission, pause to send. Rig speaks its answer and listens again, up to five turns. The three built-in routes start with one click. A configured provider requires an extra confirmation, including providers on localhost. Escape, **End conversation** or loss of focus stops the session. Save a checkpoint first, then choose **Discuss with AI** in the browser or **Include checkpoint** on the Mac. The model can make mistakes. Review proposed wording before saving it.

For [Work by voice](docs/ENGINEERING_LOOP.md#work-by-voice-on-mac), use `make voice-mac` and select **Work by voice** or **⇧⌘L**. Enable voice navigation and reviewed private changes, then start the conversation. For connected chat, also review the question destination. Try “Open Worker backlog”, “Show metrics”, “Show test evidence” and “Investigate this incident”. This mode uses the foreground Rig window, with a limit of 25 turns before continuing. Anyone within microphone range can say the confirmation phrase. Use it in private. No checkout changes, external approvals or live monitoring are enabled.

For [interruptions and workspace questions](docs/ENGINEERING_LOOP.md#check-physical-voice), try `make voice-mac`. Open **DEV-284**, press **⇧⌘J**, turn on **Allow interruptions while Rig speaks** and choose **Talk to Rig**. Ask “Where did we leave off?” and interrupt with “What’s blocking me?” The microphone can stay on during replies only with your opt-in and supported built-in routes. A nearby speaker can also interrupt.

In ordinary chat, say “End conversation” while Rig listens to stop locally. In the Mac companion, “Go to another project” opens the project picker and “Go to another tab” offers available tabs. Say “Show me documents” to review one visible target. Choose **Guide · Highlight once** or **Act · Open once**. The **Open offline browser** button opens the enclosed practice pages. Rig has no access to other apps or live sites through this control. [Implementation and measured latency](docs/ENGINEERING_LOOP.md#voice-interaction-design-and-measurements).

Choose **Dictate** for an editable transcript. **Speak replies** and **Send after recording** are optional in this mode. Each recording lasts up to 29 seconds. In a browser document, select a saved passage, comment and use **Draft with AI** to propose an edit.

To add a Mac window to an existing voice-enabled local daemon, run `./rig mac --voice` with the same `HARNESS_HOME`. Use the launcher so the locally signed bundle receives the correct runtime and profile.

### What opens

**Rig Assistant** opens first. Rig starts in dark mode even on a light desktop. In the browser, open the Rig menu and choose **Search saved work** to find a current private checkpoint or document in a single project. Create a private project or search your own tasks by title, reference or project. **Catch me up** lists work in scope. **Triage my page** narrows it to incidents. Use **Workspace** to write a checkpoint, review a document or plot your own minute-by-minute latency readings. Command-K or Ctrl-K opens task search. Command-S or Ctrl-S saves the active editor.

For a self-contained tour in local mode, choose **Explore Relay → Open fictional lab**. With existing work use **Settings → Open Relay**. In **On call**, scrub the chart and choose **Update → Preview from evidence** to prepare an unsent draft. Switch to **Feature**, change the delay, run the simulated checks and prepare a design. Select a passage to start a review. Reopen the incident to check that your draft survived.

[Compare the running clients with the approved study](docs/previews/compare.html) or inspect the [first launch](docs/previews/live-start.png), [Mac workspace](docs/previews/native-desktop.png) and [terminal](docs/previews/live-terminal.png). **Harbor rehearsal** and **System checks** display recorded results. Company integrations, external writes and unrestricted worker execution remain disabled.

### Work on a ticket

1. Open **Workspace** and choose or create a private project and a task. You can return directly to that project. In the Mac sidebar, right-click a task and choose **Open in New Window**. Shift-Command-F toggles Focus. Shift-Command-J opens Ask Rig beside the task.
2. In **Files**, use **Browse project folder** when supported or import text snapshots of the ticket, current contract, caller and tests. Use relative names like `tests/limit.ts`. Save your private draft and inspect its diff. Rig never applies these edits to the checkout.
3. Open **Work plan → Engineering journey** for a staged review of the requirement, evidence, design, diff, recorded checks, critique and handover. In the browser choose **Work plan → Prepare read plan**. On Mac use **Files → Plan investigation**. Review the selected sources, confirm the reads and inspect the proposal. Verify any limits, caller matches and missing evidence. A test plan describes checks you still need to run.
4. Create an editable document, select a passage for discussion and review changes in the same task. Switching to an incident keeps the file draft separate. Resume the original session before editing. If another client updates a source, compare the change and prepare a new proposal.
5. In Studio, use `/work`, `/work N` and `/resume N` to return to a task and session. Use `/files`, `/file N`, `/file-diff`, `/prepare design`, `/start`, `/progress`, `/proposal` and `/save-proposal`. See `/help` for import, editing and preference commands.

**Personalization** starts off. You can choose compact or expanded evidence for one review, keep the preference for the project, or enable learning from those choices. Use personal preferences to pause, dismiss, forget, or set quiet hours. Reminders are evaluated while using Rig. For [next-step suggestions](docs/ENGINEERING_LOOP.md#learn-from-action-order), enable the separate option in Personal preferences or enter `/preferences next on` in Studio. In an open task ask “What do I usually do next?” Rig can suggest an action you often took in this project and explain the pattern. You choose whether to act. A shared board contribution requires a separate decision. Team and project-wide recommendations never change personal settings.

**Mac Guide** works inside the selected task window. Choose **Open Guide and Act**, then **Enable Guide** to highlight a listed control or **Enable Act** to navigate once. Confirm the text of a dictated request first. Stop or Escape ends the grant. The attached training tab has three offline pages. [Teach a parameterized log lookup](docs/ENGINEERING_LOOP.md#teach-a-log-lookup), approve each replay step and inspect differences before saving any revision.

**Shared projects** in the central browser and Mac app expose assignments, handoffs, shared patterns and reviewed knowledge when your device has permission. Review the destination and audience before confirming. If the result is uncertain, reload and reconcile the board before making another change. The current service uses synthetic accounts.

### Try MCP discovery and parallel reads

Add a fixture source in Settings or start the browser with the manifest option above. Open Relay and select a task. Choose **Rig menu → MCP capabilities**, enter `Argus p95 latency`, then select **Rank capabilities**. Mark a result **Useful** or **Less useful** and refresh. Browser and Studio feedback is temporary. In Studio, use `/mcp help` and `/mcp discover` with the absolute path to the [sample manifest](fixtures/lab/mcp.json).

The fixture exercise reads metadata from the selected local sources. In a private workspace, use **Review tools** in Settings or `/tools scan rig codex` in Studio to inspect [chosen configuration locations](docs/CONTROLLED_OPERATION.md#discover-tools-privately). Rig previews candidate tools without adopting their credentials or launching listed programs. For approved live connections, review [the scoped pairing process](docs/CONTROLLED_OPERATION.md#pair-scoped-services). **Parallel investigation** lets you approve a set of reads from fictional Relay services and inspect the results.

### Offline design studies

[Vision](docs/VISION.md) · [Architecture](docs/ARCHITECTURE.md) · [Low-level design](docs/LOW_LEVEL_DESIGN.md) · [Roadmap](docs/ROADMAP.md) · [Acceptance evidence](docs/ACCEPTANCE.md) · [Agent handoff](docs/HANDOFF.md)

**[Open the assistant prototype](Rig.html#lab/home)** · [Desktop](Rig.html#lab/desk) · [Terminal](Rig.html#lab/term) · [Web](Rig.html#lab/web). Ask for a briefing, try an editable voice sample, change a webhook retry policy, triage a fictional page and draft a design. These examples run in memory. Reloading clears prototype edits.

**[Review an interactive document](Rig.html#lab/review)** · [Walkthrough](docs/UI_DESIGN.md#review-an-interactive-document) · [Framework research and design](docs/DOCUMENT_REVIEW.md). Try the retry simulator and choose **Ask Rig** on a highlighted passage. Inspect, edit and accept or reject a scripted suggestion. The in-app demo uses fictional data and no third-party services.

**[Review the build scope](Rig.html#review)** · [Interactive review sequence](Rig.html#architecture/relay) · [Backlog](Rig.html#tracker) · [Verification](Rig.html#tests)

**[Open the offline product tracker](Rig.html)** to try the [interface prototypes](docs/UI_DESIGN.md), step through the architecture and track the roadmap. Open the file in a browser from this checkout. No daemon, server or install is required. Export progress before moving the file.

**Build status · 20 December 2026.** [27 of 31 synthetic items](docs/ACCEPTANCE.md) have passing evidence. Four require further review. Local voice, setup and Docker experiments have their own [verification record](docs/ACCEPTANCE.md#local-product-checks). This is a development checkout.

## Try Relay

Use Node 24.12+ or a recent Node 26 release. Run from this checkout in two terminals. Keep sync variables unset. Both processes must use the same private state directory. For a clean trial, set `HARNESS_HOME` in both terminals to the same short absolute path in a directory you own with mode 0700.

In the first terminal, install the locked packages and start the local daemon.

```sh
npm ci --ignore-scripts
./rig daemon
```

In the second, start `./rig studio` or `./rig mac`. On the Mac choose the Relay lab. On an interactive terminal type `/` to see commands, use the arrow keys and press Tab to complete a choice. Use `RIG_PLAIN=1 ./rig studio` for plain line input. In the terminal try this sequence on a fresh profile. Each line is a studio command.

```text
/lab
open DEV-284
/open 1
/read
/try exponential 2
/try exponential 4
/try fixed 4
/try exponential 2
/design
/confirm
/comment 4 How much time do we spend waiting?
/suggest
/note Check the delivery budget
triage the page
/open 1
/read
/update
/confirm
/quit
```

The waits should total 6, 12 and 8 seconds against a 10-second budget. The incident update remains an unsent draft. Reopen the feature, use `/drafts` and `/resume N` to pick the saved session, then `/docs`, `/doc 1` and `/thread 1`. Use `/inspect` to review the exact wording. Reply from the other client to invalidate that suggestion, then request a fresh one with `/suggest`. Only `/accept` changes the passage. The discussion stays open. `/help` lists the remaining controls.

Try `/who sam@north.example`, `/sources work ci` and `/sources media impact` inside the lab. `/catalog` refreshes the approved synthetic capabilities. `/rank argus` shows relevance and observed support. `/rate monitoring.read yes` records a replaceable local preference for that version of the catalog. Rank again if another client changes it. `/plan` previews parallel reads. `/start`, `/progress` and `/cancel` control them. No discovery scans your machine. On Mac, **Explore services** searches fictional work, people, and approved capabilities. In INC-42 the optional queue delay is visible only in the active Mac view for up to 1.2 seconds per request.

In a Relay task, try `/sources work ci`, then `/refresh`. The checkpoint shows the consulted PR, revision and missing integration check. `/sources work handover` adds an unsent preview. After reviewing the details, use `/reviewed` to mark that version seen. A new checkpoint or changed reference requires another look. Blockers and unresolved discussions stay visible.

Use `/attention` to see conflicts, reviews and blocked work by priority. Use `/unseen` for changes you have yet to acknowledge. Return to the full numbered list with `/home`. On Mac the sidebar offers the same filters. The [guided exercise](docs/ACCEPTANCE.md#mac-latency-and-remaining-manual-checks) starts with a saved blocker, a fictional CI reference and a document discussion.

On a synthetic team profile, **Review holds** opens a private Mac view. Select **Show references**, inspect the exact action and check the independent receipt. Only an authorized resolver can confirm an outcome. Closing a hold never repeats the original action. If the reply is lost, check the current list before deciding again. The [local fixture instructions](CONTRIBUTING.md#try-an-archived-hold) use no employer services.

Use `/objective`, `/tried`, `/blocker`, `/unresolved` and `/note` to draft a private checkpoint. Run `/save` to commit it locally. If another session saved first, use `/compare`. Then `/rebase draft` or `/rebase latest` selects which version to keep for fields changed on both sides. Rig keeps the remaining edits. Review the new draft before saving.

## Try a local project

Use a checkout of Rig on a Mac with Node.js 24+. The optional native app also requires macOS 14+ and Swift 6 with Xcode. Use fictional data and a disposable folder.

**Terminal 1** — From the Rig checkout, start the daemon. Keep this terminal open.

```sh
npm ci
./rig daemon
```

**Terminal 2** — From the same checkout, register an empty folder and open the picker.

```sh
demo=$(mktemp -d /tmp/rig-demo.XXXXXXXX)
./rig add "$demo" "Demo"
./rig list
./rig projects
```

In the project picker, select Demo by number and press `n` to save a next step. Exit with `q` and reopen the picker to check it. Try `./rig mac` from the checkout to view the same registry. From another directory, use the absolute path to the `rig` launcher. Launch location only suggests a project. Tabs are session state.

In Studio use `/projects` and `/new 1 feature Investigate retry limits` with the displayed project number. Use `/note` and `/save` for task checkpoints. The older project-wide resume fields are separate. To compare the current branch with a saved checkpoint in a disposable Git checkout, explicitly enable `read_git_revision` with `./rig evidence-policy PROJECT_ID REVISION read_git_revision on`. Use `./rig observe PROJECT_ID read_git_revision` before saving a checkpoint and after switching branches. `/refresh` shows the latest authorized observation. Restarting, relinking or withdrawing permission invalidates the live observation.

Both clients connect over a private Unix socket. The default state directory is `~/.local-ai-harness`. To isolate a session, set `HARNESS_HOME` in both terminals to the same short, private absolute path **before** starting the daemon. Leave sync variables unset for local use. Stop the daemon with Ctrl+C. See [local operation and recovery](docs/SELF_HOSTING.md) for socket recovery, fixture setup and cleanup.

## Commands

| Command | Purpose |
| --- | --- |
| `./rig studio`, `./rig mac`, `./rig projects` | Open Studio, the native app or the legacy project picker. Use `npm run bundle` after changing the editor before building on Mac. |
| `./rig lab cases`, `./rig lab media impact mixed` | Inspect the fictional service matrix or read a standalone case. |
| `./rig compare`, `npm run measure`, `npm run inventory` | Compare the scripted adapter with the loopback SDK stub, benchmark the local index or verify the package inventory. |
| `./rig incident-envelope < fixtures/monitoring/relay.json` | Convert a [fictional monitoring export](docs/ENGINEERING_LOOP.md#monitoring-exports) into a single CloudEvent on standard output. |
| `make access-review` | Prepare a private Mac build for an [independent managed-access review](docs/UI_TESTING.md#independent-access-review). |
| `npm run verify:package` | Stage a private copy, verify its production dependencies and exercise Studio from an unrelated folder. Checks Mac artifacts when a local build exists. |
| `npm run tracker:check` | Compare the offline tracker with the local design files and acceptance record. |
| `./rig share <id> <revision> <public-label>` | Explicitly queue a public alias for the legacy loopback sync fixture. |
| `./rig add <folder> [name]`, `./rig list`, `./rig get <id>` | Register and inspect a local project. Use its stable ID and current revision for edits. |
| `./rig resume <id> <revision> <next-step>` | Save a local next step. Refresh on a revision conflict. |
| `./rig relink <id> <revision> <folder>` | Link a moved checkout. Existing evidence grants are cleared. |
| `./rig archive <id> <revision>` | Hide a project without removing its source files. |
| `./rig isolation` | Read recorded probe status. A recorded pass does not enable agents. |
| `./rig sync`, `./rig synced`, `./rig link <id> <folder>` | With the Docker fixture, manually sync project metadata and choose an existing checkout on a receiving device. |

### Observe a fictional upload contract

Replace the ID and revision placeholders with values from `./rig list`. Use the dedicated demo project. This read contacts only the bundled synthetic MCP program.

```sh
./rig evidence-policy PROJECT_ID REVISION read_upload_contract on
./rig observe PROJECT_ID read_upload_contract
./rig knowledge PROJECT_ID
```

Look for `fixture://media/upload-contract/v1`. The fixture describes PNG and JPEG uploads up to 1 MiB. For an ordinary disposable Git checkout, the separate `read_git_revision` grant permits a local HEAD observation. Each action requires an explicit grant per project. Use `off` with the latest revision to disable it. Observations stay local.

## Development and distribution

- Start with [contributing](CONTRIBUTING.md), [AGENTS.md](AGENTS.md) and the [design index](docs/DESIGN.md). The [research](docs/RESEARCH.md) explains which problems to test.
- Review [accepted architecture decisions](docs/DESIGN_REVIEW.md), [people and account identity](docs/IDENTITY.md), [retrieval](docs/RETRIEVAL.md), [AI research](docs/AI_RESEARCH.md) and [third-party licensing](docs/DEPENDENCIES.md).
- The [fictional organization design](docs/FIXTURES.md) includes [directory, review, CI and incident examples](docs/examples/work-scenario.json) and [API and rollout examples](docs/examples/media-scenario.json). The local broker supports two MCP protocol versions, direct and mixed routes. Its ranking is deterministic.
- The [Docker fixture](docs/SELF_HOSTING.md#disposable-docker-sync) runs on loopback with fake identities. Sharing requires a specific project and explicit public alias. Use a separate test registry. Company systems and production deployment are outside its scope.
- The project upstream is [akthecoders/rig](https://github.com/akthecoders/rig). The intended distribution is source-available with separate commercial terms for company use. [Licensing decisions](COMMERCIAL.md) remain open. This README grants no license.
