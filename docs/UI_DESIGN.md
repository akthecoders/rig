# Rig interface design

**Interface study 04 · UI approved on 19 December 2026.** Start at [Assistant home](../Rig.html#lab/home) or open [Desktop](../Rig.html#lab/desk), [Terminal](../Rig.html#lab/term) or [Web](../Rig.html#lab/web) from this checkout. To start from the [tracker](../Rig.html), choose **Open assistant**. The owner asked to replace the first study with a workspace for developing features, responding to pages and writing technical proposals. The [document review](../Rig.html#lab/review) is part of the approved interface. The [framework comparison](DOCUMENT_REVIEW.md) and [local document contract](lld/DOCUMENTS.md) inform the proposed build.

## Completion board

The [completion board](../Rig.html#completion) reads the [plan](COMPLETION.md) embedded in the offline tracker. Filter by readiness, progress, blocked or failed state, evidence category or verified status. An unfinished build package becomes ready to work when its prerequisites pass. Its badge still reports the evidence state. Open a package to trace dependencies and see which later outcomes rely on it. The board reflects the repository record and is independent of personal browser progress on the original build tracker.

## Work by voice

**Mac, 20 December 2026.** [Work by voice](ENGINEERING_LOOP.md#work-by-voice-on-mac) is a separate, explicitly enabled panel. **⇧⌘L** opens the consent view with the microphone off. Keep the workspace visible behind the panel. Show the recognized request, response, current review and exact change together. During a review the mic opens only after the spoken page ends. The visible stop button and Escape remain available. **⇧⌘J** focuses ordinary **Ask Rig** for a question or one navigation proposal.

## Talk to Rig

[Installed browser](previews/talk-to-rig.png) · [Compare local voices](previews/voices.html). **Talk to Rig** sits under the composer with advance notice of automatic sending and the five-turn limit. **Dictate** stays in the composer for editable text. During conversation the primary control becomes **End conversation** and the status shows the current turn and listening, transcription, thinking or playback. Mac and browser both request confirmation before starting with a separate provider. The optional **Allow interruptions** control explains microphone use during replies. The Mac workspace shows **Guide & Act** and **Open offline browser** as labeled buttons. The companion can propose one visible target and hands control back for confirmation. [Practice and measurement](ENGINEERING_LOOP.md#voice-interaction-design-and-measurements).

## Adaptive plans

**Waymark · 20 December 2026.** [Compare the three captured states](previews/waymark.html), or open the [private Assistant](previews/waymark-home.png), [three-hop impact view](previews/waymark-impact.png) or [delivery warning](previews/waymark-release.png). The map groups identical warnings and keeps the number of affected sources visible. Delivery shows the test outcome and release limit separately, with long identifiers available on demand. The live shared directory and board clear when focus leaves. Only fictional private screens are recorded here.

**Installed browser, 20 December 2026.** [Cited goal](previews/adaptive-goal.png) · [Map and detail](previews/adaptive-map.png) · [Narrow map](previews/adaptive-mobile.png) · [Delivery rehearsal](previews/adaptive-delivery.png). These are Chromium captures from the [installed integration check](ACCEPTANCE.md#adaptive-build-verification) with disposable inputs. The failed candidate result in the last capture was supplied deliberately. Rig recommends inspection and reports the lack of independent execution. The following studies show the wider design.

**Planning and knowledge studies approved by the owner · 20 December 2026.** In the [plan walkthrough](../Rig.html#architecture/adapt), switch between full coverage, a late archive hit and an unavailable archive. The same goal can need fewer reads, yield a counterexample or remain unresolved. Show the current question, what changed, next permitted step, evidence and Stop. Let an engineer inspect a revision or edit criteria without navigating away from their document. Keep task windows, Focus, manual edits, discussions and Studio commands available.

In the [offline impact map](previews/knowledge-map.html), choose **Project context** to include the optional analytics repository. Choose **Advance checkout branch** to see a revised reader and the older deployment side by side. Choose callers, dependencies or both, expand to three service hops and select a node to inspect the path, source and suggested check. List view offers the same selection. **Search all knowledge** opens example questions outside a project. Choose the deployment question and try private-only search before widening one tier at a time.

The study bundles fictional data. A change of selection reveals a simulated detail view. It does not access a repository, perform retrieval, save settings or prove server-side paging. See the [product contract](PROJECT_KNOWLEDGE.md#interactive-map-and-api) for live loading, permissions, graph controls and the [proof required](PROJECT_KNOWLEDGE.md#proof-before-adoption).

## Assistant study 05

**Assistant UI approved · 20 December 2026.** The owner approved Adaptive as the Assistant baseline and requested continued access to dedicated project and task views. Open the [standalone study](previews/assistant-study.html#adaptive) from this checkout or from **Assistant study 05** on the tracker overview. It uses original HTML, CSS, JavaScript and canvas drawing. Fictional Relay and Atlas work stays in this page until reload. Voice plays out a scripted transcript without microphone access. There is no model, persistent learning, connection to Rig, OS control or real action.

### Settings, work and reviewed patterns

Use the [installed workflow](ENGINEERING_LOOP.md) from a dedicated project or a task opened through Assistant. Keep the existing task window, Files, Focus, document editor and discussion available. An incoming page has its own session. Opening **Review evidence** leads to the work plan. No notification can replace the current editor.

The dark Settings window presents role assignments, providers, MCP sources, task intake, diagnostics and an assistant for proposed changes. An unsaved suggestion is visibly separate from confirmation. Personal preferences explain the rolling window and deletion. The shared board separates the user’s contributions, team review and wider approval. A review screen names the project, audience and effect. Only the Mac training tab offers fixture recording and supervised replay.

### From Assistant to focused work

[Installed views](#installed-interface--20-december-2026) now implement the dark Assistant alongside a dedicated workspace. A card is one way to enter a task. The direct project and session routes remain available.

- **Project workspace.** Let an engineer open Relay directly, create work and switch among Feature, On call, Design and Review without going through Assistant. A card offers a quick preview and an explicit **Open in Workspace** action for the same task and session.
- **Full task view.** Keep the incident layout with the chart, time ranges, investigation, update, checkpoint, documents, activity and sources. **Focus** hides surrounding panels. The task tools stay available. **Ask Rig** can open beside the work and close without changing the selection.
- **Documents in context.** Keep **Documents → New document** inside a work item. Use the full editor with anchored comments, replies, suggested edits and human review. Returning to the incident restores the same task and draft. Keep transient private measurements subject to their [existing limits](FEATURE_STATUS.md).

Use the sidebar or the open-task toolbar to launch a separate Mac window. Focus expands the task in its own window. The browser keeps project, task, session and selected view in a local fragment. Files verifies a cited revision before highlighting its line. The [three-client observation](ACCEPTANCE.md#results-by-workflow) demonstrates an actual shared draft and conflict check.

| Concept | What to compare |
| --- | --- |
| [A · Ambient](previews/assistant-study.html#ambient) | A quiet orb, one prompt and discreet work indicators. Focus a node or open Inbox for detail. |
| [B · Command](previews/assistant-study.html#command) | Reviews, active work, service health and preferences stay visible for an on-call shift. |
| [C · Adaptive](previews/assistant-study.html#adaptive) | Recommended default. Begin with a compact briefing. Opening work gives the task most of the screen and keeps a switcher and contextual note alongside it on wider displays. Use Ambient's quiet controls when deep in a task. |

Choose a concept in the top bar to compare the same work. Escape closes a card. **AK** opens the guide. Use the motion button to pause animation. The design takes inspiration from the reference video's [decision inbox](https://www.youtube.com/watch?v=qAfbI1Y8hzk&t=1879s), [custom panels](https://www.youtube.com/watch?v=qAfbI1Y8hzk&t=3062s) and [personal memory](https://www.youtube.com/watch?v=qAfbI1Y8hzk&t=3495s). The review question is whether each interaction helps an engineer finish their work.

1. **Resume work.** On the [home screen](previews/assistant-home.png), open RFC-12 and change the first wait to four seconds. Exponential exceeds the limit. Fixed fits. Edit the [design note](previews/assistant-decision.png), switch to INC-42, draft an unsent update, then return to the note.
2. **Try a preference.** In [Memory](previews/assistant-study.html#memory), inspect a fictional pattern and choose **Use for Relay**. INC-42 opens with evidence expanded. Use **Manage → Forget rule** to restore the default. Switch to Atlas to see the separate scope. [Research and controls](ADAPTIVE_RESEARCH.md) explain how this could work with consent.
3. **Edit a file.** From DEV-284 choose **Open files** or open [Files](previews/assistant-study.html#files). Change a line, select **Diff** and compare the [draft with its sample base](previews/assistant-changes.png). The plain text demo shows one contiguous changed region per file. It never reads or saves a checkout. [Production editor options](FILE_WORKSPACE_RESEARCH.md) remain under review.
4. **Try parallel work.** Run the sample reads on DEV-284, continue in the background and open a different task. Check progress from the task list. Try **Panels** or **Companion**. Companion is an in-page preview. [Mac guidance and browser control](APP_CONTROL_RESEARCH.md) are research proposals.

## Installed interface · 20 December 2026

[Compare the approved study and current build](previews/compare.html). Open it from **Compare with current build** on the tracker overview. Choose a screen and select **Compare**, **Study 04** or **Current build**. Keep the adjacent PNG files with the comparison page. It runs offline.

**Default appearance.** The owner chose dark mode on 20 December. Assistant, desktop, report views, browser, document review and tracker start dark regardless of the system theme. A user can switch the work area to light for the current session. Interactive Studio uses a dark alternate screen and restores the terminal on exit. Plain mode respects the host. Historical study images retain the original colors.

| Surface | Working behavior and differences |
| --- | --- |
| [Browser home](previews/live-assistant.png) · [First launch](previews/live-start.png) | The animated orb, motion control, project scope and shortcuts open real work. Empty profiles offer project creation and an optional local Relay lab. Voice-enabled sessions show Record, Speak replies, Send after recording and a confirmed Hands-free mode. The microphone closes for each spoken reply. The prototype switcher stays in the study. |
| [Incident](previews/live-incident.png) · [Phone](previews/live-incident-mobile.png) | A Relay incident supplies fictional p95 observations. Use the pointer or arrow keys to inspect readings. Ordinary private incidents accept user-entered measurements. Updates remain unsent. The Rig menu offers Search saved work, MCP capabilities with a selected manifest and Parallel investigation with Relay. |
| [Document review](previews/live-review.png) · [Phone](previews/live-review-mobile.png) | An outline, anchored comments, editable blocks and an interactive retry diagram share one document. The 12-second example exceeds a 10-second budget. The figure can change independently of previously recorded results. Use the editor to save a new revision. |
| [Native Assistant](previews/native-assistant.png) · [Mac desktop](previews/native-desktop.png) | SwiftUI hosts the scoped landing screen, project and activity panels, task tabs, retry diagram and checkpoint composer. Use Command-K for Assistant, Shift-Command-2 for Workspace and Shift-Command-F for focus. The picture uses a voice-disabled profile. Use Shift-Command-J for the companion and the task menu for Guide. With `--voice`, Record, Speak replies, Send after recording and the saved checkpoint control use the same daemon as the browser. |
| [Studio](previews/live-terminal.png) | Type `/` for contextual commands. A compact layout and plain line mode preserve access in small terminals and redirected sessions. The image renders actual ANSI output, colors and cursor from a 94 × 24 pseudo-terminal. |

Browser captures use Chromium on a Mac, including the [390 px view](previews/live-assistant-mobile.png). The native captures use an offscreen window hosting the application root. All populated screens use fictional work. These captures support visual review. [Acceptance evidence](ACCEPTANCE.md#local-product-checks) covers behavior and the outstanding physical checks.

## Original prototype captures

[Assistant home](previews/assistant.png) · [Incident answer](previews/assistant-triage.png) · [Assistant on mobile](previews/assistant-mobile.png)

[Document review](previews/document-review.png) · [Suggested edit](previews/document-suggestion.png) · [Reading on mobile](previews/document-mobile.png)

[Desktop preview](previews/desktop.png) · [Web triage](previews/web.png) · [Design editor](previews/design.png) · [Terminal preview](previews/terminal.png) · [Mobile layout](previews/mobile.png) · [Tracker overview](previews/overview.png) · [Architecture](previews/architecture.png) · [Build decision](previews/build-review.png) · [Review sequence](../Rig.html#architecture/relay)

## Design direction

Give the engineer one active piece of work. Show other work at the edge of the screen, alongside the evidence needed for the next decision. A page may demand attention. It must never change the target of an open editor or redirect a running task. The practical test is whether the engineer can interrupt a change, respond to a page, and return to the exact draft and selection.

The [Infinitary interface](https://github.com/infinitary-labs/infinitary-apps) was a visual reference. Its [light](https://github.com/infinitary-labs/infinitary-apps/blob/main/resources/readme/studio-light.webp) and [dark](https://github.com/infinitary-labs/infinitary-apps/blob/main/resources/readme/studio-dark.webp) examples keep a decision in focus with related tasks and activity nearby. Rig uses that spatial idea with an interactive policy preview, incident telemetry and an editable design. All code, icons and example work in the study are original to this project. No Infinitary source, assets, dependencies or runtime were incorporated.

| Surface | Primary interaction | Product constraint |
| --- | --- | --- |
| Desktop | Switch work, adjust behavior, inspect code, draft a proposal and keep a checkpoint. Focus mode hides side panels. | [SwiftUI and Foundation](../mac/Sources/HarnessMac/Workbench.swift) remain the target. Use system controls, shapes, text editing and keyboard actions with the [shared client contract](lld/CLIENTS.md). |
| Terminal | Move between work items with slash commands, inspect a change and edit text without a mouse. | [Node readline](../src/cli.ts) and standard streams remain the target. Preserve a plain line-oriented fallback, explicit selection, narrow layout and no history of private input. |
| Web | Open on call by default, scrub metrics and draft an update. Try feature and design work in a separate sample session. | Offline HTML, CSS, inline SVG and browser JavaScript only. A connected web client requires a separate architecture and access decision. |

The thin strip at the top switches prototypes, opens the tracker and guide, and exposes simulation controls. It is outside the proposed application. The examples use fictional data. Desktop and Terminal share one in-memory state. Web has independent sample data and cannot read either client's notes. The lab never contacts a daemon, provider or organization. Reloading clears lab edits. Only tracker progress has browser persistence and JSON backups.

## Assistant home

The owner requested a conversational entry point alongside the existing work views. The animated orb is an original canvas drawing. Its motion responds to prompt focus and the voice sample. Use the motion control to pause it. A reduced-motion preference starts with a still image. The page uses no remote artwork, speech service or new dependency.

Choose **Assistant** in the lab toolbar. Desktop and Terminal share this entry point. Type `/home` in Terminal to open it. The [web assistant](../Rig.html#lab/web-home) has independent demo state. The project menu limits search results. The plus button inserts a task ID. The recent requests menu recalls a prompt for editing. Requests stay in memory and are excluded from tracker backups. The scope filter controls presentation only. Actual product permissions must be checked by the daemon.

1. Try “Catch me up” and select an item for a briefing. “Open webhooks” offers two possible tasks. Check the project and ID before opening a workspace.
2. Try “Triage my page” for the fictional Relay incident. Follow with “Draft an update”. Review the proposed action, then choose **Prepare unsent draft**. Reopening it preserves edits.
3. Try “Draft a design document for request deduplication”. Review the proposed work type, project, title and goal before creating the document.
4. **Voice demo** inserts a sample transcript. Change the text before submitting or press Escape to restore the previous input. No microphone permission is requested. Simulated access loss clears the assistant's prompt, answer and history.
5. Use **Workspace** to return to the selected work item. The three open-work shortcuts and **View all** give direct access even if a request cannot be understood.

This study recognizes a limited set of scripted intents and looks up fictional tasks. It cannot reason over arbitrary requests or act on a real service. Enter no private data. The answer is a preview. A request to send or deploy has no effect outside the lab.

## Review walkthrough

### Develop a feature

Open **Retry failed webhooks** in the fictional Relay project. DEV-284 models two 503 responses followed by success. Change the exponential base delay from 2 to 4 seconds. The waits become 4 and 8 seconds. **Run checks** now fails the 10-second wait budget. With a fixed 4-second delay the same example recovers after 8 seconds. The other two cases cover client errors and stopping after three attempts. Changing a setting invalidates that run.

Choose **Sources** in the side panel or through the sliders beside the checkpoint. Read the fictional GUS criteria and Git baseline, then jump to the relevant view. The incident links to sample Argus, Falcon and PagerDuty records. The MCP and direct labels are illustrative routes. They make no claim about a real provider’s integration.

Open **Code change** to see the corresponding TypeScript suggestion. **Draft alternative** opens a private scratchpad. **Create design from change** starts a proposal with the current retry settings and check summary. The timing model ignores network duration, exceptions, persistence and duplicate deliveries. It executes no TypeScript and writes no files. Simulation outcomes confer no authority or product evidence.

### Investigate a page

Leave a next step unfinished. Choose **Delivery latency spike**. The synthetic INC-42 shows a release at 10:31 UTC, a PagerDuty page at 10:36 and p95 of 2.4 seconds at 10:42. Change the time range or use arrow keys on the graph. In **Investigate**, inspect the release, timeout sample and on-call assignment. Draft an update, edit it and return to the feature. The status stays unsent. The impact and cause remain unverified.

### Create and revise a design

Choose **New work** to start a feature, incident or design for an explicit project. Or open RFC-12, **Webhook delivery guarantees**. Use **Write**, insert a snapshot of the retry policy, save a revision and inspect the changed lines. **Restore as draft** leaves prior revisions intact. The outline follows second-level headings. The preview supports headings and paragraphs, with a diagram for the example. Revision comparison shows the old and new passage from the first changed line to the last. This preserves repeated lines and reordering. Unchanged lines between distant edits appear on both sides. Full Markdown rendering and merging are open product work.

### Review an interactive document

Choose **Review a document** in the [tracker](../Rig.html) or type “Review comments on RFC-12” in Assistant and choose **Review comments**. From a saved design choose **Review HTML** in preview or **Review** in the editor. In Terminal try `/doc` followed by `/review`. The prototype opens a visual surface. A native terminal would need a plain text equivalent.

1. Open [Webhook delivery guarantees](../Rig.html#lab/review). Change the retry delay to four seconds. Exponential waits now total 12 seconds. Switch to fixed to bring the wait below ten. This is a local experiment. The saved proposal keeps its original assumptions. **Reset** returns to the example schedule.
2. In Mira’s thread choose **Ask Rig**. Review the removed text and editable replacement. **Accept edit** saves a new private sample revision. **Reject** discards the suggestion. Replying or changing the underlying revision invalidates a pending suggestion. Resolve the discussion separately or reopen it from **Resolved**.
3. Select words within a paragraph and choose **Comment** or press Control/Command-Alt-M. Use the paragraph control for the whole paragraph or the toolbar without a selection for the document. Try a comment like “Replace with: temporary HTTP 503”. This gives the scripted example an exact replacement. No request leaves the page.
4. Go back to **Editor**, use **Write** and insert an **Interactive block**. Pick a retry simulator, incident timeline or delivery architecture. Save a revision before reviewing it. After editing a commented passage, check for **Needs reattachment**. Select a new range and confirm the target.
5. On a narrow screen use **Threads** to reach the comments. The [web example](../Rig.html#lab/web-review) has independent state. Refresh to reset all sample content and discussions. They are excluded from tracker backups. There is no HTML document export.

### Use the terminal and review recovery

- Type `/` and use arrow keys, Tab and Enter. Try `/build`, `/delay 4`, `/strategy exponential`, `/check`, `/page`, `/update`, `/doc` and `/append`. Use `/work` for the numbered list and `/new doc` for a new proposal. Escape cancels an edit. A submitted next step is a private draft until `/save`. There is no shell.
- In Desktop use the sliders beside the checkpoint for a simulated concurrent change. Compare the base, current and draft. Keeping the draft requires a separate save. Switch tasks or clients mid-edit to check retention. Use the lock control to hide shared work, then restore access.
- Command-K or Control-K opens work search in the lab. **People** supports email and username lookup. The two Sam Lee records and PR-71 from North still demonstrate scoped review and handover. No assignment can switch the active principal. The [Relay fixture specification](lld/RELAY.md) maps these interface examples to a planned test independent of the original [18 cases](FIXTURES.md).

## Open contracts before product implementation

The browser prototype is a disconnected simulation with fictional data. Its controls cannot save work to Rig, call a provider, contact an engineer, change a repository or approve execution. The [v1.2 proposal](LOW_LEVEL_DESIGN.md) defines the scope of the first build. The following broader product decisions remain separate. No build is approved.

**Assistant and speech.** Keep text, work selection and explicit task IDs available without a model. For an optional voice client, propose push-to-talk with a visible capture state, local transcription where available, editable text and immediate cancellation. Discard raw audio by default. No background listening or remote fallback. Voice and typed text would enter the same permission checks, with fresh scope validation before displaying an answer or opening work. A spoken command must never act as an approval. Review native support, privacy, accessibility and offline behavior before selecting a speech engine or changing the build scope.

**Editing an engineering proposal.** The [document proposal](DOCUMENT_REVIEW.md) defines separate revisions, anchors, discussions and approval checks beyond the [checkpoint contract](lld/WORKSPACE.md#work-operations-and-conflict-behavior). Free open-source editor and component libraries are candidates for a future build. The offline study uses native browser features only. Verify the proposed local rendering boundary, durable conflict recovery, access expiry and [artifact review](lld/KNOWLEDGE.md#from-an-observation-to-a-claim) before product use.

**Investigating an incident.** Treat PagerDuty as a synthetic source. Define a [read-only mapping](lld/CONNECTORS.md#wire-example-and-evidence-semantics) for incident IDs, severity, status transitions, service ownership and on-call intervals. Order timeline entries by source time, preserve observation time and flag gaps, duplicate deliveries and corrections. Keep the assigned responder distinct from the service owner. A deployment near a latency spike supports correlation only. Acknowledge, escalate and resolve remain unavailable.

**Inspecting a change.** The study computes example timings and a proposed diff locally. A real model request needs an approved destination, permitted inputs and cancellation behavior under the [inference contract](lld/KNOWLEDGE.md#learning-and-inference-boundary). A product review must bind the complete diff, base, checks and grants to the [exact manifest](lld/RUNS.md#exact-review-and-dispatch). A changed input invalidates review. Selecting a suggestion, inspecting a diff or accepting RFC wording grants no execution rights.

For native clients verify keyboard navigation, accessibility, protected display expiry, conflict recovery and terminal privacy at the [real entry points](lld/VERIFICATION.md). A browser screenshot cannot establish those properties.

## Using the development tracker

- **Build tracker** groups the 33 [backlog IDs](PLAN.md) by [roadmap](ROADMAP.md). It counts 31 items in the approved synthetic build. AGENT-1 and MODEL-1 remain separate decisions. DATA-1 spans A and B and is counted once under B. Bundled evidence populates the initial status. Saved browser judgments take precedence for that browser and can differ from the repository record.
- **Verification** contains the original 18 [fictional cases](FIXTURES.md) and one [Relay journey](lld/RELAY.md) across four routes. Track 76 route comparisons and 12 [workflow checks](lld/VERIFICATION.md#workflow-acceptance) separately. Pass and Done require a short evidence note. No case runs inside the tracker. Record accepted proof separately in [acceptance](ACCEPTANCE.md).
- **Documents** contains an offline snapshot. Search with Command-K or Control-K. Source file links work from the repository. Use the repository files as the current authority. The overview and LLD review represent this dated design decision.
- **Backup** uses the browser's local storage when available. File locations and browsers may have separate storage or restrict it. Keep a single editing tab. Export progress as JSON before moving the file, changing browser or clearing storage. Import validates the format and asks before replacement. Earlier v1 tracker keys remain valid. Newly introduced entries start untested or planned. An older reader may reject backups containing the new keys. Backups contain notes in plain text. Do not store credentials, company records or private details. No network synchronization occurs.
- **Maintenance** keeps Markdown and the two fictional datasets as source material. Run `npm run tracker:sync` to refresh the offline files and workflow verdicts, then `npm run tracker:check` to detect drift. When updating a design decision, refresh the bundled snapshot in the same documentation change, review the stable ID and group mappings, rerun the browser checks and update the recorded phase. Refreshing text never grants approval or imports user progress.

### Refresh the document snapshot

From the repository root, use Node to refresh the files already listed in the offline reader. Review the list before adding new documents. Bundle only material suitable for distribution. Review the HTML diff and open the file offline to check the new text, search, tracker and links.

```sh
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs'
const path = 'Rig.html'
const html = readFileSync(path, 'utf8')
const marker = /(<script type="application\/json" id="sources">)([\s\S]*?)(<\/script>)/
const [, start, raw, end] = html.match(marker)
const docs = JSON.parse(raw)
for (const name of Object.keys(docs)) {
  if (!/^(?:(?:docs\/(?:[\w-]+\/)*)?[\w.-]+\.md|docs\/examples\/(?:media|work)-scenario\.json)$/.test(name)) {
    throw Error('Review source path ' + name)
  }
  docs[name] = readFileSync(name, 'utf8')
}
const payload = JSON.stringify(docs).replaceAll('<', '\\u003c')
writeFileSync(path, html.replace(marker, () => start + payload + end))
NODE
```

## Design decision

The owner approved the Assistant, desktop, terminal, web and document review interfaces. The [approved synthetic build](ROADMAP.md#current-review-scope) now includes [SwiftUI](../mac/Sources/HarnessMac/RigWorkspace.swift), [terminal Studio](../src/studio.ts) and a local [WebKit editor](../ui/documents/review.js). The original prototype captures preserve the design baseline. See [actual results](ACCEPTANCE.md) for the installed loopback browser, optional on-device voice and local clients. Hosted web access, real company providers, worker authority and publication remain outside the build.
