# Engineering work and private learning

**22 December 2026 · Local engineering guide.** Start with the [controlled operating guide](CONTROLLED_OPERATION.md) for private setup, task briefs, model selection, tool discovery, site grants and operator recovery. A new task or page can arrive while an engineer is working on another project. Rig prepares the first reading in its own session. The engineer can inspect the sources, change the plan, draft a design and review a patch. The separate team board can recommend a procedure without receiving the engineer’s work history. See [verification and known limits](ACCEPTANCE.md#adaptive-build-verification).

## Private commands and evidence

In the web workspace open **Rig → Private commands**, or press **Ctrl+Shift+L** or **⌘⇧L** while no other dialog is active. In Studio prefix each command with `/do `. On Mac **⇧⌘L** opens the foreground Work by voice panel. The panel opens with recording off. Browser and Studio commands work without inference. Mac voice work requires local audio and allows a separate [connected chat model](#connected-questions).

**Pending edits.** While a private proposal is open, a refused switch keeps the text with the original target. Use `resume my document draft` to inspect it. Save or explicitly discard it before switching tasks. An older challenge or numbered list cannot be reused after the view changes. In Studio, `/stop` ends private commands and discards the unsaved command proposal. In the browser, leaving the window also clears the unsaved command session. A saved draft remains with its original task and session.

In Studio, use `/checkpoint-drafts` or `/document-drafts` to list competing drafts. Append a number to choose a specific draft. A new list or history view replaces the prior comparison. Inspect the change again before deciding. In Mac Work by voice, say “Repeat that” to reread a current review, “Cancel review” to decline or “End conversation” to stop. Switching windows ends the session.

1. Use `list projects`, `open project NAME` and `resume REFERENCE`. Confirm the project and task in the active view. When there is more than one session, select the one containing your private work.
2. Try `plan how to check the payload limit then check downstream retries`. Review the actual checks, use `preview goal reads`, then `run goal investigation`. Each change has its own challenge. Use `pause the goal` or `resume the goal`. A revised outcome inherits a common source restriction. Distinct restrictions require individual editing.
3. In a task with a snapshot, try `open file NAME` and `show diff`. On a supported editor selection try `read selection`. To preserve the evidence use `save goal report`. To review a document use `list threads`, `read thread one` and `inspect suggestion`. Paragraph feedback binds the exact current wording. Accepting or rejecting a suggestion requires a current comparison in a supported view.
4. Use `list model routes`. To review an existing assignment use `set the chat route to MODEL on PROVIDER` with the exact model ID and configured label. A saved provider can be inactive. Direct tokens belong only in Settings. A provider-only configuration can use a supported gateway without local inference.
5. Read every part of a review. Repeat only the current challenge if the change is intended. Use `dismiss review` to cancel. A bare yes cannot approve. If the result is unclear, inspect the current revision and request receipt before another attempt. A private file draft or a reported test never changes a checkout.

**Event intake.** In Settings choose a private project and a loopback bridge, then choose the optional exact source and type, purpose, lease duration and event count. Check the preview before starting. A canceled review cannot be reused. The bridge token stays out of the review and saved configuration. Stopping or restarting requires a new grant. Central service intake is separate. Waymark provisions a delivery identity, an independently scoped reader and a human reader. Event notices identify a pinned record. They cannot choose a destination or supply their own investigation findings.

[Observed behavior and open limits](ACCEPTANCE.md#completion-cycle-evidence) · [Operation inventory](evidence/operation-inventory.json)

### Return to an assignment

Incoming work appears in **Unreviewed** even before the first checkpoint. **Mark seen** applies to the visible revision on this device. A new authorized observation, including a late one, reopens the task. A duplicate does not. This never acknowledges a provider alert. Resume the original intake session even if a later journey revision requested changes. When an input has been withdrawn, inspect the available files before continuing.

In private commands or Work by voice, use “List assignments”, “Read more assignments”, “Next assignments”, “Previous assignments” and “Open assignment two”. Lists use the numbers on the current page. Project and task lists also support “Read project eleven” or “Read task five”. Ask for a new list after scope or order changes. In **Goal options**, enter a resource name or source ID to narrow the local selection, or use `/goal options FILTER` in Studio. The filter stays on the device.

Personal evidence and workflow suggestions count only current approved stages across distinct tasks. Changing another file in the stage or an earlier prerequisite can remove a suggestion. Older counts without identifiable approval records stay hidden. Coordinated saves can contribute to private next-step learning if you opted in. Repairs break the sequence.

### Link an incident to a handoff

On a managed project with an active service enrollment, an administrator with access to the event can choose **On call** and select a source event when assigning work or handing off a previously unlinked assignment. The default leaves it unlinked. Review the event, reading or investigation state and the destination before confirming. A linked event remains attached during rotation. A second assignment cannot claim it. Only viewers with their own current `brief.read` grant see the event, and the original lease must still be active. Choose a non-sensitive assignment title that all project members can see. Private notes stay in the original session.

### Compare a patch with supplied CI evidence

In Delivery review, choose **Correlate evidence** with a decision snapshot and a CI snapshot. Branch policy version 2 contains no independent branch observations. For version 3 keep the same target and required checks, and include `observedAt` and `branchTips` with `base` and `head`. Each observation has `source` set to `branch_ref`, plus `provider`, `accountId`, `repoId`, `repository`, `ref`, `commit` and `observedAt` in epoch milliseconds. Read the refs after collecting both the job inventory and policy. An earlier, future or day-old observation cannot establish the current tips.

In the version 2 pipeline provide the tested `baseCommit` alongside `headCommit` for each required attempt and any build receipt used for lineage. With the version 3 policy, missing or different tested bases leave coverage incomplete, even if the head passed. Changing evidence clears the previous browser result. Rig compares supplied observations only. It does not execute, publish or merge the patch.

## Waymark organization drill

[Explore the recorded run](previews/waymark.html) · [Results and coverage](ACCEPTANCE.md#waymark-verification) · [Launcher](../scripts/waymark.ts) · [Exercise](../fixtures/waymark/drill.ts)

Use the repository root on a development Mac with Node 24.12 or later, Git, Make, Docker Desktop and Compose. If dependencies or the native folder reader are missing, run `./install --local --no-voice --check` first. Ensure the local Docker context has a Unix socket. The fixture uses `postgres:17-alpine`, `node:24-bookworm-slim` and the exact Node image in [the build driver](../fixtures/waymark/build.ts). The exercise disables automatic image pulls. If the images are missing, provision them before starting. Building the control image may need registry access for its locked npm dependencies.

```sh
docker pull postgres:17-alpine
docker pull node:24-bookworm-slim
docker pull node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
make waymark-open
```

The launcher prints progress and two private browser links. Keep those links on this device. Use `RIG_WAYMARK_MANUAL=1 make waymark-open` to suppress automatic opening. The two profiles deliberately have different starting screens.

| Where to look | What to inspect |
| --- | --- |
| **Private** | Open WM-31, then **Work plan → Delivery review** and the reviewed entry. Look for passing CI and a degraded canary. In **Project knowledge → Map and impact**, trace the change from Retry engine to Documents, Coordinator and Console. Switch to WM-92 for the initial incident assessment. WM-93 is an unfamiliar follow-up event. |
| **Team** | An empty personal inbox is expected. Choose **Shared projects → Waymark** from home or the Rig menu. Check the eight assignments and the reviewed runbook **Compare retry cohorts**. Changing focus closes this protected view. Reopen it to verify access again. The earlier service brief is withdrawn before inspection. |
| **Docker Desktop** | Expand the unique `rig-waymark-…` Compose project. The control API is published only on a random loopback port. Its `/ready` route is a health check. PostgreSQL has no published port. Four short-lived CI containers have already exited when the browser opens. |
| **Terminal** | `docker compose ls` shows the exercise while it is running. The Web UI and both local daemons run directly on the host. Stop with **Rig menu → Stop Rig** in either exercise tab, Ctrl+C or the 60-minute timeout. This discards that exercise’s temporary data. Avoid entering real work. |

For unattended verification, `make waymark` runs the checks and removes its own stack immediately. The JSON summary appears on standard output. Browser inspection adds a separate check of the central web path. The one-hour limit begins when the views open. There is no permanent organization service or link after cleanup.

### What the exercise does

1. The [organization](../fixtures/waymark/organization.ts) rejects an unenrolled hire, assigns work to eight people in three teams, checks independent review and requires support from two teams before sharing a neutral procedure more widely.
2. A [local feed](../fixtures/waymark/workspace.ts) explicitly relays the fictional WM-31 requirement. The private daemon plans an investigation and saves a cited design after review. The four repositories use three reviewed Rig files as the engine source. Unchanged snapshots reuse the existing map.
3. A fixed [test program](../fixtures/waymark/check.mjs) runs inside separate network-disabled containers. It evaluates one JSON change. Independent builds of the baseline and control produce the same artifact. Four seconds plus eight violates the ten-second budget. Three plus six passes all five checks.
4. A [loopback review server](../fixtures/waymark/review.ts) refuses the wrong head, then commits the intended request and drops the response. An independent lookup and a read-only SQLite check find one row. The drill never resubmits the uncertain write.
5. The 9 s wait exceeds an 8 s canary limit. A synthetic monitor sends a page. The private feed carries a deliberately selected event into WM-92. It is separate from the feature draft. Restart, replay, grant rotation and departure checks retain assignments while withdrawing access and invalidating a lost quorum.

This is a scripted integration exercise. The fixed change, connector data, page and metric samples are fictional. Users cannot submit arbitrary code to the CI runner. No external PR, deployment or rollback occurs. The two profiles do not mirror private work into the organization.

### Work by voice on Mac

Run `make voice-mac` with the [optional local runtime](DEPENDENCIES.md#optional-local-inference) available. The disposable Mac window shows **Voice practice**. Use **Work by voice** or **⇧⌘L**, review the consent and select **Start local conversation** for the built-in route. Allow interruptions only if you want the mic open during ordinary replies. The microphone stays off during review playback. The session offers **Continue** after 25 turns. **Escape**, **End conversation**, loss of foreground or the spoken phrase “End conversation” while listening stops it.

| Try saying | Expected result in the disposable profile |
| --- | --- |
| “Open Worker backlog.” “What’s on my screen?” “Next tab.” | Select Waymark incident WM-31 and describe its workspace. Navigate a supported tab. Use “Go to another project” to select the only other available project, or pick a listed option when several are available. |
| “Show metrics.” “Show test evidence.” | Read a saved fictional p95 of 2,400 ms over 1,800 samples and the supplied failed retry limit check. These are snapshots. No tests are executed. |
| “Investigate this incident.” “Run prepared investigation.” | Prepare selected evidence reads. Review and confirm them. Ask “Show investigation status” for the result. |
| “Open Retry policy.” “Plan how to verify retries.” | Select WM-32 and review creation of a private goal. After confirmation use “Show my plan”, “Preview goal reads” and “Run goal investigation” where eligible reads exist. |
| “List files.” “Read file one.” “Draft code for file one saying change the retry limit to three.” | Inspect the first source snapshot in a fresh profile. The local model can propose a change. Ask “Show the diff” and check the actual output before “Save file draft”. No checkout is modified. |
| “Create document titled Recovery.” “Append paragraph saying the retry budget is limited.” “Save document draft.” | Review creation and draft save separately. A draft stays private. Use “Add a comment saying check the retry limit”, “List comments” and “Read thread one” for document-level feedback. Anchored feedback requires a saved paragraph. |
| “Set the next step to check the backlog.” “Save checkpoint.” | Review the private draft and then the complete checkpoint separately. |
| “Create project named Cedar.” “Create an incident named Slow delivery.” | Confirm a new empty local project, then a private task. Existing checkouts require explicit folder selection outside voice mode. |

A review binds a single action to its exact state. Use “Next part” to advance, “Previous part” to go back, or “Dismiss review” to cancel. Once you have heard the final page and checked the visible details, say the displayed confirmation phrase exactly. A bare “yes” cannot approve it. **Anyone nearby can speak the phrase.** Use a private room. The challenge expires quickly and cannot verify the speaker’s identity. Current limitations and [session design](APP_CONTROL_RESEARCH.md#voice-work-session) apply. Keep these synthetic exercises separate from scored acceptance.

### Check physical voice

Use `make voice-mac` for the desktop app or `make voice-check` for the browser after enabling voice with `./install --local --voice` on a [supported Mac](DEPENDENCIES.md#optional-local-inference). Each command starts a separate, disposable profile with two fictional Relay tasks and saved checkpoints. The microphone starts off. Quit the practice app, use **Rig menu → Stop Rig** in the browser or press Ctrl+C in its launcher to end practice. The profile expires after an hour. Keep any session link private. The Waymark organization drill remains voice-free.

1. [Compare the local voices](previews/voices.html). To add Heart and Michael, use `make voice-natural` before starting the session. Select a voice in **Settings → Speech output**.
2. Open **DEV-284**. On Mac select **Ask Rig** or press **⇧⌘J**. In the browser open **Ask Rig**. Leave **Include checkpoint** off. Enable **Allow interruptions** and choose **Talk to Rig**. Allow microphone access if prompted. Interruption monitoring needs all three built-in routes and echo cancellation. Ordinary conversation also supports separately confirmed providers.
3. Ask “Where did we leave off?” Expect the retry task, its blocker and the saved next step. Try interrupting with “What’s blocking me?” The first reply should stop once, the new question should retain its first words, and the answer should mention integration coverage. Ask “Why did that fail?” to check the record of the fixed-delay attempt. The saved checkpoint remains unchanged.
4. Repeat a longer answer while the room is quiet, then with ordinary typing and a steady fan. Check for self-interruption, missing opening words or an unwanted submission. Note the audio output and approximate delay after you stop talking. Nearby human speech can also trigger the detector. Compare built-in speakers and a headset separately.
5. On Mac, say “Show me documents” while the tab is visible. Expect the microphone to close and one proposed target. **Guide · Highlight once** should highlight it. Ask again and choose **Act · Open once** to navigate. Try **Open offline browser** separately with “Show me attached logs.” Only visible registered controls qualify. Changing focus or leaving the target cancels review.
6. In ordinary chat, “Go to another tab” and “Go to another project” open choosers. Confirm the destination on screen. Start **Talk to Rig** again and say “End conversation” while listening. Escape or **End conversation** also stops capture. Focus loss or the fifth turn also ends the session. Check **Dictate** separately for an editable transcript. Hearing the correct words, understanding the task, and interrupting at the right time are separate observations.

The generated-audio alternative `node scripts/waymark.ts --voice-file` needs Playwright and Chromium or Chrome. It uses a fake microphone and muted playback. Keep practice independent from the [attended acceptance record](ACCEPTANCE.md).

### Voice interaction design and measurements

The goal is to keep the engineer in control while Rig tracks the current task. [Skydive](https://openai.com/index/meet-skydive/) combines voice, visual feedback and interruption. [Freefall](https://github.com/walidboulanouar/freefall) describes a continuous screen and audio channel. For Rig, the selected window already has structured task and navigation state. The assistant uses that state directly, without capturing the desktop or sending screenshots. The offline browser still serves three fixture pages. General sites and other apps are outside this implementation.

**Grounding.** The [shared router](../src/assistant-context.ts) recognizes workspace questions, list references and direct requests for a saved field. It rechecks the selected session or ordered result against the current profile, scope and revisions. An ambiguous reference calls for a choice. A stale list requires a refresh. A saved blocker or next step can be read locally without including the entire checkpoint in a model prompt. The built-in chat route can receive limited labels for the current work and panel. Saved note text requires **Include checkpoint** for model discussion. Unsaved drafts stay out. Recent model exchanges stay in memory. This is bounded task context, with no passive screen reading or general long-term memory.

**Turn detection.** [Freefall’s pause overlap](https://github.com/walidboulanouar/freefall/blob/main/src/freefall/audio/early.py) informed an independent implementation. On built-in automatic turns up to ten seconds, a voice prefix can enter local speech recognition after about 280 ms of quiet. Only a settled 800 ms pause submits the turn. Resumed speech invalidates the preview, including quieter words below the original voice threshold. The capture path waits for any earlier job to settle before processing the changed utterance. The preview cannot invoke tools or start a chat response.

**Interruption.** The [Mac engine](../mac/Sources/HarnessMac/NativeVoice.swift) uses [Apple voice processing](https://developer.apple.com/videos/play/wwdc2019/510/). The [browser worklet](../ui/workspace/capture.js) checks for [echo cancellation](https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation) and takes an independent playback reference. Five voiced windows out of seven, each 32 ms, must show changing pitch or level after echo checks. Up to 400 ms of microphone audio in memory preserves the start of the new utterance. The detector is acoustic. [FastTurn](https://arxiv.org/abs/2604.01897) studies combining acoustic and semantic cues. [FD-Bench](https://arxiv.org/abs/2507.19040) separates interruption, delay and robustness. A useful next evaluation would compare false stops, missed interruptions, clipped speech and time to audible response across real rooms, accents and short acknowledgments. Rig cannot reliably infer whether every “mm-hm” is meant to interrupt.

**Latency on one Apple M3 Pro.** The [timing record](evidence/conversation-latency.json) uses the same generated 2.77-second question, local chat and a fixed one-word Kokoro response in both runs. Direct serial calls exclude recording, pause detection and audible playback. The first row starts with fresh workers. Each warm figure is the median of three later calls. Stage medians need not sum to the median total.

| Measurement | Earlier build | This build |
| --- | ---: | ---: |
| First serial turn | 12,284 ms | 7,657 ms |
| Warm transcription | 5,873 ms | 785 ms |
| Warm short answer | 195 ms | 238 ms |
| Warm speech synthesis | 469 ms | 169 ms |
| Warm serial turn | 6,542 ms | 1,227 ms |

The biggest gain came from keeping verified Whisper weights loaded while creating fresh recognition state per recording. Kokoro reuses its inference session. Built-in conversation also starts chat and speech-output preparation on activation. The [Chromium recording](evidence/conversation-browser.json) measured 917 and 980 ms from microphone track stop to the playback event on two automatic replies. Add the pause before the track stops. These two muted runs do not measure physical output latency, long answers or the first cold turn. Rig still waits for the final model response and synthesized waveform before playback.

## Try an unfamiliar goal

Use a new private project with a feature task. The Relay lab and managed board have their own permissions. A model is optional.

1. In **Files**, import a small text snapshot named `api/parcel.ts` with kind **Source** and content `export const parcelBudget=23`. This example uses a fictional parcel service. You can substitute a different subject and text.
2. In **Work plan → Goals**, choose **New goal**, enter “Review parcel budget” and choose **Exact text present**. Set the query to `parcelBudget`. Save the goal and review the read plan. Confirm only the displayed snapshots.
3. Expand the cited observation. With that single input the result identifies the source line after one read. **Prepare report → Create private document** saves the reviewed evidence into the task. Open the document to edit and discuss it.
4. Revise the query to an absent symbol or change the evidence. Reopen the plan. An old preview cannot authorize the revised read. Inspect what remains unknown. Use **Engineer decision** when evidence requires a person. A saved report remains a document about its original evidence.

The daemon accepts up to six criteria. A preview expires after 60 seconds and covers at most six reads. The cumulative maximum is 12 reads or 2 MiB, with a 256 KiB observation limit. Pausing or stopping prevents further batches. Limited coverage cannot prove a universal negative. The optional browser priority proposal shows the code model destination and source labels for review. It can reorder eligible reads only. Declining the proposal leaves manual planning available.

On Mac open **Investigate** within a private task. For profile-wide research choose **All projects** on Assistant home. Scope-specific actions are hidden for unavailable projects, managed projects and Relay. In Studio, open the private task and use the following commands, reviewing each result first. A free-text goal defaults to a research question, which can require a decision.

```text
/goal new Review parcel budget
/goal preview
/goal run confirm
/goal report
/goal save-report confirm
```

Use `/goals` and `/goal N` to resume a goal. Use `/goal pause` or `/goal resume` to control it. For explicit fields, `/adaptive goal.open help` lists the accepted arguments. A command displaying an operation name never supplies permission to invoke it.

### Find options for an open check

In a private project on Mac or web, open a goal and choose **Find options**. In Studio use `/goal options`. You can also say or type “What tools can help with this goal?” for local guidance. Rig checks the current goal and evidence, flags missing prerequisites and offers up to three private, reviewed skills per eligible research check. A suggestion still requires current inputs, conditions and controls. A pending correction hides the skill from suggestions. In **Private skills** you can inspect the previous approval separately from the candidate.

For an unrestricted research check in an unlinked profile, review the displayed connector IDs. **Compare MCP names** or the next Studio command `/goal connectors` requests a fresh catalog from the listed loopback or fixture sources. The one-use review lasts at most 60 seconds. A changed goal, evidence basis or configuration requires a new review. A source failing partway through cancels the comparison. No goal text goes to the servers. Rig compares names locally and can flag a changed catalog on a subsequent comparison. Names may miss synonyms or unfamiliar naming conventions. They establish neither access nor evidence. Rig calls no tools through this control.

If new, changed or expired evidence appears after a match, reopen the goal and review the newly proposed reads. Unchanged sources deferred at a prior stop ordinarily stay deferred. Rig may propose additional checks for older goals with no recorded source set. The approved preview reserves its entire budget even when a later read is skipped. An engineer can still decline the proposed reads.

## Review a private code change

1. In a private project, open a task and import a nonempty source, test or contract snapshot into **Files**. Save your edits first. Model review is limited to 5,400 UTF-16 units of saved text. Check the file for credentials and other private data. The daemon blocks common key formats, but it cannot recognize every secret.
2. In **Settings** choose a Code route and, optionally, Chat. Choose **Draft with model** on the web or **Draft with AI** on Mac. Describe one change. Request independent checks to have Chat suggest boundary cases and compatibility risks. Inspect the original file, instruction and both destinations before sending. Both roles receive that file and request. Neither receives the other role’s output. The same on-device engine handles its two roles in sequence.
3. Inspect the proposed diff and advice. Cancelling stops pending provider work where possible. A recipient may already have received the request. If a required role fails, start a new review. Moving a proposal into the graphical editor leaves a separate save step. A changed revision requires another comparison.
4. In Studio with the file selected, try `/file-model paired "Raise the batch limit to 12"`. Use `/file-model-send confirm` to send the reviewed request. Use `/file-model-keep confirm` only to save the resulting private draft. Omit `paired` for Code alone. Use `/file-model-cancel` to discard the pending review.
5. If another import moved the base, review the original, current and saved versions. A three-way preview combines independent whole-line edits and preserves terminators. Inspect the patch against the current base before choosing **Use combined draft**, then save the reviewed resolution. In Studio use `/file-compare`, `/file-rebase preview` and `/file-rebase confirm`. Ambiguous repeated lines, competing edits and oversized comparisons require manual resolution.

**Single-file checks.** Rig flags merge markers, newly introduced credential patterns and empty replacements. It checks small JSON inputs for invalid syntax and duplicate names. It uses the Node parser on bounded, erasable TypeScript syntax. An unsupported format or exceeded budget is reported. A clear result says nothing about type correctness or runtime behavior. The delivery critique includes these findings for each file in the exact bundle. No code, project build or test suite runs through this path.

**Spoken review.** In a supported private work session try “Check file one” or “Check the proposed file draft.” For a reported syntax error, “Fix syntax errors” requests one local Code revision. A failed repair retains the earlier proposal. Review the new diff and confirm the private save separately.

### Use a saved design in a change

1. Save the design as a private revision in the current task. On the web open **Work plan → Delivery review**. On Mac use **Investigate → Delivery review**. Choose **Coordinate file changes** and pick the files. Choose **Add design context** on the web or **Add saved design** on Mac.
2. Pick one saved document. Select one to eight passages. Optionally include up to four open discussions attached to those passages. Inspect the complete messages, including replies. Drafts, pending replacements, detached threads and document-wide comments stay outside the selection. The picker shows up to 25 recent eligible documents. It reports omitted content.
3. Open the files. Edit manually or review the Code request and destination. The request contains the selected source texts, the chosen passages and discussions, and any included requirement text or instruction. Rig omits document titles, filenames, authors and internal IDs from the added metadata. Check the text itself for private information. A large request may require a smaller selection or manual editing.
4. Inspect the changes and save private drafts. Rig keeps the links across restart, ordinary edits and delivery repairs. A changed document revision, edited or resolved selected thread, or stale source stops the review. Reopen the affected drafts with current passages. When only the link needs updating, preview and save the design refresh. It advances the draft revision while preserving the text. Discarding a draft clears its link.
5. If the design cited a file that this change superseded, the delivery identifies the pre-edit observation. That exception requires the original grant and an exact current successor in the same bundle. Refresh stale sources before using that design for a new model request.

In Studio, run `/delivery designs` and `/delivery design 1`. Choose numbered sections and discussions, then use the file IDs from `/proposal-files`. For example, `/delivery change-open {"fileIds":["FILE_ID"],"sections":[1],"discussions":[1]}` includes the first discussion when it belongs to the first section. Omit `discussions` to include only the passage. Review the request with `/delivery change-model`. Sending and saving require separate confirmations.

### Keep the requirement with the draft

Select a saved ticket or decision without a pending draft when you open the implementation files. Rig carries that requirement into each changed private draft. Preparing a delivery inherits the link even after a restart. A later model request includes the requirement text only when you select it for that request.

If the requirement changes, reopen the affected drafts with the current ticket or decision. Inspect the text and preview the link update. Saving advances the draft revision even when the implementation text stays the same. Rig refuses to combine different requirements or to silently replace one while preparing a delivery. When linking a different requirement, review the affected drafts together. Discarding an implementation draft removes its link. Rig cannot infer the original requirement for drafts saved before this migration.

For a coordinated proposal or a correction, check the exact Code inputs and all destinations before sending. A review is usable once, for up to three minutes. A correction also expires with its original review. Rig rechecks current inputs before the primary request, before any configured fallback and on return. Closing the view can cancel a pending request. It cannot recall text already received. If a reply is lost, inspect current work and review again. No proposal saves a draft automatically.

### Check types across files

1. In **Work plan → Delivery review → Coordinate file changes**, select the TypeScript files you want to edit and the callers you want to check. Include the original request if you want the option to ask a Code model for a repair.
2. Change one file and choose **Review changes**. For example, changing an exported number to a string can cause TS2322 in an unchanged caller. Compare errors in the original selection with those in the proposal. Rig lists up to 24 findings. Moving an error to a different location can make it appear as one resolved and one added finding.
3. If **Review type repair** appears, inspect the destination, request and selected source text. Returning to the review sends nothing. Sending asks the Code route for one correction. Inspect the new diff and compiler result. **Save private drafts** is a separate decision. You can also edit by hand.
4. In Studio, use `/delivery change-open help`, then `/delivery change-preview` with all selected files. Use `/delivery change-repair` to inspect the request, `/delivery change-send confirm` to send and `/delivery change-save confirm` to save after review.

The [local compiler](../src/delivery/typecheck-thread.ts) checks strict ES2022 types for one to six selected `.ts`, `.mts` or `.cts` implementation files. The original and proposal together can occupy up to 120,000 bytes. It uses the compiler's standard declarations. It ignores project configuration, dependencies, plugins and the rest of the checkout. Missing dependencies can make the result incomplete. Unsupported selections and compiler suppressions can make it unavailable. A clear result applies only to that selection. Rig never runs project code or tests here.

The optional repair needs a short, eligible set of source files with newly reported errors. The request includes the proposed file bodies, original instruction, any linked requirement and error codes with locations. Check the actual text for sensitive information. The review expires after three minutes and a change to the original selection requires a fresh review. The compiler works without a model.

### Review a Code request by voice

On Mac, configure **Code** in Settings. Keep transcription and playback local. A connected text model works with the audio-only install. Choose a Chat route for the conversation. Open **Work by voice** with **⇧⌘L** in a private task. Review the primary Code address and any fallback before enabling **Allow reviewed Code requests** for the session. It starts off. Chat consent is separate. Local Code remains available when selected in Settings.

1. Say “List files.” For a short TypeScript selection try “Draft code for files one and two saying raise the retry limit to three.” With connected Code, you can also say “Draft code for file one saying raise the limit.” Select up to six distinct TypeScript implementation snapshots. Long requests require manual review.
2. Review the destination, instruction and file texts. Use “Next part” until the confirmation phrase appears. “Dismiss review” cancels. The request sends the instruction and selected texts. Rig adds no file paths, other documents, task history or audio. An active, explicitly shown fallback may receive the same request after an availability failure. Ending a session cancels pending work. It cannot recall data already sent.
3. Try “Show type errors”, “Fix type errors” and “Show coordinated diff”. A correction sends the proposed texts and diagnostic codes and locations with the original instruction. It needs its own review. An expired correction requires a new request. The microphone stays closed during connected reply playback and reviews.
4. Say “Save coordinated draft” for a separate private save after clear type and syntax checks, or “Discard coordinated draft” to clear the proposal. Project tests and checkout writes remain disabled. Use the design picker for changes that need explicit document or discussion context.

For a prepared delivery, try “Show delivery order”, “Show requirement proof”, “Show pending checks” or “What is next for this delivery?” in Work by voice. The answer distinguishes supplied evidence from checks Rig ran. A changed requirement invalidates linked review information.

## Map project sources and search

- In **Project knowledge → Add source**, name a repository, folder, service or link. Review the binding before confirming. Each is a context source. The active task keeps a single target. Links and services begin as references. Adding one does not fetch it.
- Choose **Use saved snapshots** to include approved base files. Drafts and task-only inbound material stay out. On supported hosts use **Scan local files** for an explicitly selected folder or Git root. Review the file list and confirm within 60 seconds. The preview is bounded to 150 entries. Text limits are 24,000 characters per file and 384,000 bytes total. Inspect skipped and truncated coverage.
- Refresh by selecting the current files again. Local Git HEAD and selected content are separate inputs. Changed files are parsed again. Unchanged file facts are reused, including across a HEAD move. A relink fences earlier maps. There is no background polling of remote branches.
- Choose **Map and impact**. Select a node to load details. **Analyze impact** follows incoming, outgoing or both directions up to three service hops. Check the evidence and scope at each hop. The [static reader](../src/context/static.ts) recognizes a bounded set of npm, Go and Python references, declarations and service hints. An inferred edge or supplied observation cannot prove the current production topology.
- Use **Research across projects** or `/research parcelBudget` from Studio without selecting a project. One clear saved passage can end the lookup. Widen to snapshots or ask a follow-up. Research considers up to 24 eligible private projects, reports truncation and returns up to 16 hits. Turn handles expire after 15 minutes. A current deployment or policy question needs stronger evidence. Protected board search stays in its leased view.
- **Answer with Chat** offers a separate one-use review when an eligible search has complete, permitted excerpts from one private project. The model sees the question and numbered passages you review. Inspect the primary and any active fallback. In Studio use `/research answer`, then `/research answer confirm` within a minute. Cancel to retire this preview. Rig rechecks access, evidence and route before sending, before fallback and when receiving the answer. It accepts only a structured abstention or a response with valid citations and matching quotes. Read the cited source to judge the conclusion. No answer can trigger an action.
- **Fictional service comparison** is a separate action. The [comparison](../src/controlled-research.ts) reads fixture records through MCP and direct transports. No account connection or real incident is implied. Studio provides `/context-map`, `/graph`, `/graph N`, `/impact 3 both`, `/research follow QUESTION`, `/research widen` and `/research stop`.

**gRPC impact.** Refresh the selected `.proto` files alongside Node or Python callers. Select a method such as `/shop.v1.Orders/Read` to see incoming impact. The map can link imported request and response types, literal method paths and compatible streaming modes. Dynamic paths and duplicate service declarations can leave callers unresolved.

**HTTP impact.** In selected JS, TS and Python files Rig can combine literal Express and FastAPI router prefixes with their handler paths. The router and application must be in the same file. Inspect the cited route, prefix and mount lines. Rust support covers literal axum registrations and selected reqwest calls. Building an asynchronous request alone does not establish a send. Other readers include Go `net/http` and selected Spring routes. Computed paths and uncertain mounts can leave gaps. The updated readers take effect on snapshot refresh. For tracked local repositories the daemon checks the selected files and local Git HEAD. Remote refs require separate evidence.

Ask Work by voice “Who calls GET slash items on orders?” or “What does orders depend on?” Use a service name to distinguish equal route names. Incoming route paths start with a matching caller. Outgoing paths describe the owning service. A host match without a verified method and path leaves the impact unknown.

When reviewing passages for Chat, check the row and its column labels together. Rig can preserve a short Markdown table, a heading with its value or adjacent service and owner lines. Conflicting values or incomplete context can prevent a model review. Seeing an eligible passage alone does not establish the answer.

For a tracked selection, missing files withdraw the affected evidence. Restoring identical bytes creates a fresh citation. If an older tracking grant lost its saved selection, review and scan the files again. For supplied remote and deployment observations, a repeated identical observation is harmless. Clear the old slot explicitly before switching repository, ref, service or environment. Rig rejects late, conflicting and future-dated reports for the current stream.

## Research across scopes

A connected answer displays the passages it quotes. Compare the quoted spans with the answer, particularly for dates, durations, service names and incident IDs. Rig rejects unsupported numeric literals and partial words. You still need to judge whether the conclusion follows. Routing uses only configured destinations and an explicitly configured fallback.

In a selected private project, try “Research who is on call for Nimbus?” If a saved passage directly identifies the service, follow with “Who owns it?” or “What’s its timeout?” The answer cites the saved revision. A changed source requires a fresh search. Say “Stop research” to end the thread. Ambiguous versions, conflicting statements and incomplete measurements can still appear as passages to inspect. A model receives no private research automatically.

On a central profile open **Shared projects** in the browser, select the project and choose **Research across scopes**. Studio can open the protected browser with `/team`.

1. Start with private saved work across eligible projects. Include the exact incident ID, environment or time of interest. These qualifiers carry through follow-ups. A missing excerpt or uncertain answer is a reason to check the source.
2. Choose **Search Team publications** when you want published evidence for this project. Choose **Search Approved organization patterns** separately to consult procedures that cleared cross-team review. Widening replaces the prior view.
3. For a local comparison, choose Relay, Work or Media and then **Search Fictional services**. The daemon requests fixed fixture data through direct and MCP transports, checks agreement and matches the question locally. A conflicting or unavailable source cannot certify an answer.
4. Choose **End research** when done. Moving focus away clears the protected view. Private excerpts on the web and Mac have a five-second display limit, renewed only after a fresh access and source check. Losing access or letting a check expire removes the old result. Start again with the current evidence. Terminal output already printed may remain in scrollback.

[Review the controlled observations](ACCEPTANCE.md#f16) and [retrieval limitations](ACCEPTANCE.md#f18) before relying on a result.

## Receive an unfamiliar event

In a private project choose **Project knowledge → Import event**. Paste this single example once, then repeat it to check deduplication. The [local validator](../src/incident-feed.ts) accepts a strict subset of CloudEvents 1.0 with a URN or local source name, a stable ID, a descriptive type and one to ten typed text inputs.

```json
{
  "specversion": "1.0",
  "id": "dispatch-17",
  "source": "urn:dispatch:atlas",
  "type": "supply.review.requested",
  "data": {
    "reference": "SUP-17",
    "title": "Check parcel capacity",
    "inputs": [{"kind": "logs", "text": "Parcel capacity reached 23 units."}]
  }
}
```

The [intake transaction](../src/incoming.ts) binds the source and event ID to a task, session, goal, input snapshots and receipt. Initial analysis is restricted to those inputs. Reusing the same identity with changed contents is rejected. An event type never activates a tool. The opt-in loopback feed below also supports these envelopes. The [central service fixture](../server/team-intake.ts) has its own enrollment and expiring service grants. It compares supplied artifact and metric records and can show a leased brief to authorized viewers. It cannot acknowledge an actual alert.

## Teach a procedure and review a change

On Mac an imported local page can change while you are teaching a procedure. If the prior page is still available, a unique matching identifier or label in the same role can suggest a replacement. Inspect the highlighted control and confirm the step before saving. Competing matches stop recovery. Reloading the page invalidates the highlight.

**Re-teach an existing procedure.** Select the saved procedure and choose **Re-teach…** on Mac. Demonstrate the entire replacement on reviewed local copies. Undo an incorrect highlight, compare the ordered steps and choose **Save reviewed revision**. The procedure ID stays the same. After a missing response choose **Check saved revision**. If another revision intervened, **Review against revision** reads the current history and keeps the recording for comparison. Only a new save changes it. A missing or unrelated history blocks replacement. This flow has no access to a live site or session cookies.

**Work plan → Private skills** lets an engineer specify task kinds, prerequisite facts, exclusions, typed parameters, control revisions and expected outcomes. Record one demonstration, then review a fresh example, an incompatible case and a changed control. A changed control pauses the procedure. Correct and review a new revision or withdraw the skill. A saved same-task Mac fixture demonstration can seed the web form. Guidance stays private. There is no background site recording, cookie export or automatic rollout.

**Work plan → Delivery review** starts from a changed draft saved in Files. Choose the draft, repository label, base, proposed head, plan, critique, review text and rollback proposal. Inspect the bundle. **Verification rehearsal** prepares a manifest with check names, resource limits and an exact reversal preview. Compare supplied baseline, candidate and withheld outcomes. A reported candidate failure can suggest inspection. A rehearsal never executes the checks or writes the checkout.

**Related repositories.** Optionally attach a saved ticket or decision with no open draft. Under **Follow an earlier review**, choose a current review from another task in this work item. Each step uses a distinct task and repository, up to eight steps. The [private review links](../src/delivery/continuity.ts) bind the requirement revision and earlier proof. Update either and review again. In Studio, `/deliveries` lists eligible predecessors. For `/adaptive delivery.prepare`, supply `plan.requirementFileId` with `plan.requirementRevision` and/or `plan.afterDeliveryId` with `plan.afterProofId`. Use `/delivery N` to inspect the saved order. Reverse downstream drafts first. Overlapping draft selections in one session also count when Rig checks the order.

Use **Edit review** for versioned policy, CI, release and metric snapshots. The [integration example](../test/goal-integration.test.ts) shows the required fields and how artifact identity, windows, objectives and control samples affect the result. A changed draft makes prior review stale. Studio supports `/deliveries` and `/delivery N`. All publication and runtime actions remain disabled.

### Keep test results with a review

Web separates **Original change** from **Revised change**. Read each stage and its receipt. A passing visible check can coexist with a failed withheld case. Preserve the original report, use matching coverage across completed stages and inspect the retest. A missing stage, changed case set or downgrade from identified cases to counts alone blocks comparison. The highlighted patch preserves the text used for the digest.

1. In **Work plan → Delivery review**, prepare a change from saved drafts. Open **Check evidence and rehearsal** and select a toolchain, visible checks and an independent check. Inspect the verification plan. The runtime stays disabled.
2. Assess the supplied evidence. To add a result, choose the import action, pick the stage and test, and paste the complete report from that exact revision. Include the check definition digest, observer, observation time and receipt ID. The digest identifies the check and its fixtures. Review the summary before saving it. The private receipt keeps the reported outcome and optional failure location and message. It excludes the raw log.
3. Compare the original failure, candidate and independent results. For a reported failure with a source location, review a correction and save the new delivery. Select the earlier reports and new candidate, independent and retest results. Keep independent observers separate from the authors of visible results. A rehearsal or missing report cannot substitute for a test result.
4. For a complete comparison, choose **Review with supplied checks** and confirm. Reopen the delivery to inspect the observations. A changed receipt, expired observation, lost access or superseded source invalidates the review. Reports remain current for up to seven days after observation. The ordinary **Record review** action excludes these selected reports.

The [importers](../src/delivery/json-test-reports.ts) accept up to 65,536 UTF-16 units per report. Node uses flat TAP v13 with complete totals. Go uses `go test -json` with a start and final result for each package. Subtests and repeats count separately. Rig cannot detect a whole omitted package. Python uses a full `pytest-json-report` with all collected cases, setup, applicable calls and teardown. Skips and expected or unexpected passes marked xfail or xpass prevent an all-passed result. Rig checks report consistency and cannot authenticate the observer or execution.

**Ask Code about a failed check.** Select a failed candidate with a diagnostic on an eligible source file. Inspect the proposed instruction, target, line and message. A withheld failure remains available for manual repair only. Studio offers `/delivery repair-model RECEIPT_ID` after assessment. Use `/delivery repair-send confirm` for that request, inspect the returned diff and use `/delivery save-repair confirm` only to create a new private delivery. The successor needs fresh results.

Studio retains `/delivery tap-preview help` for supported formats. Use `/delivery assess` with the policy and report IDs, inspect the diff and assessment, then `/delivery review-checks confirm` to record them together.

### Recover an interrupted check review

In Delivery review choose **Runner packet**. Review the disabled execution gate and enter the policy and selected report IDs. Supply an attempt and its observations. Inspect the normalized record before saving a private rehearsal checkpoint. Other tasks in your private project can see that file. It holds the policy, attempt, receipts, digests and report IDs. It contains no raw test log or authorization to execute.

Use **Resume checkpoint** with the saved file ID to recover the policy and attempt. Add any later reports and observations for that same attempt. A missing result, mismatched digest or unresolved conflict needs evidence before a repair or review. An unchanged checkpoint needs no further save. A changed report, packet or delivery requires fresh review. Check project Files after a lost acknowledgment.

Studio supports `/delivery runner POLICY_JSON`, `/delivery runner-reconcile JSON`, `/delivery runner-save confirm` and `/delivery runner-resume FILE_ID`. After resuming, supply only the additional observations or report IDs. The [Daylist fixture](../scripts/verify-todo.mjs) demonstrates the record format and retest decisions.

To inspect a private proposal by speech, try “What are the risks for delivery one?” or “What needs retesting for delivery one?” Say “Cancel that” to retire a pending review. “Resume my coordinated draft” rechecks the proposal. Any model send or save needs a fresh confirmation.

To inspect an eligible resumed comparison in Studio use `/delivery runner-assess`. Different outcomes, altered coverage or conflicting terminal claims for the same attempt require reconciliation. An explicit `/delivery runner-save conflict confirm` records the contradiction without granting a retry. **Testing** distinguishes a manual observation from a complete, current reviewed comparison. A new comparison requires a new testing submission. An unavailable sibling check makes its previous approval stale.

Use `/delivery reversal-status` for a read-only check of the last private reversal. A receipt describes what was restored at that time. Later drafts can differ. The web and Mac clients offer separate preview, review and discard steps for unchanged private drafts even if linked evidence is outdated. A missing or expired review requires a fresh inspection.

### Take a reviewed patch out of Rig

**Repository paths.** Keep the full snapshot names by default. If the private names include a workspace directory, choose a directory shared by every selected draft under **Repository paths** in Web or **Private snapshot directory** on Mac. For example, selecting `workspace/api` maps `workspace/api/src/filter.js` to `src/filter.js` in the proposed patch. Review each pairing again if the selection changes. Studio lists IDs with `/proposal-files` and describes the optional `snapshotRoot` field in `/adaptive delivery.prepare help`. The prefix only changes the paths in the proposal. For a mapped review, direct checkout comparison is unavailable. Keep each repository in its own review.

In a current private delivery review, choose **Preview patch** or **Preview reverse patch**. Inspect the paths, code and SHA-256, including unchanged context that may contain private material. Choose **Download .patch** in the browser or **Save patch** on Mac. The client rechecks the approved revision before offering the copy. Keep the file private. The patch represents edits to existing UTF-8 text files. It carries no file modes, renames, commits or application authority. Review linked reversals in downstream order.

Use **Compare project files** to inspect the registered folder and selected names. **Read and compare** gives Rig one read-only comparison. Approval expires in one minute. Rig reports whether each file matches the original, matches the proposal or differs from both. It uses the native folder reader, checks the file again and releases access immediately. Missing, ambiguous, changed or unsafe paths can stop the comparison. Git history, staging, unselected files and attribution of changes are outside this check.

In Studio select a delivery with `/deliveries` and `/delivery N`. Try `/delivery compare` and `/delivery compare confirm`. For a patch use `/delivery patch` or `/delivery patch reverse`. The preview escapes control characters. Only `/delivery patch bytes confirm` prints the exact bytes as base64, which can remain in terminal history. Use `/delivery cancel-preview` to abandon the pending step.

If some whole files match the proposal and the others match their originals, choose **Preview remaining changes** or **Preview partial reversal**. Studio offers `/delivery patch remaining` and `/delivery patch undo-partial`. Exporting requires a second read of every selected file within one minute. Review again if any file changed, including an omitted path. A conflicting edit prevents either recovery option. Export creates a patch without changing the checkout.

## Learn from action order

In an ordinary private project, open **Personal preferences** and enable next-step suggestions. In Studio use `/preferences next on`. The setting starts off. Rig starts with an empty history and keeps the choice separate from evidence presentation and workflow counts.

Open a task and look at its checkpoint or ask **“What do I usually do next?”** by text or voice. The answer is separate from the next step you saved. Suppose you regularly attach a source, define a goal and create a document. On another task, after attaching a source and defining a goal, Rig can suggest a document. Someone with different habits can see a different suggestion or none. You decide whether to use it. Rig never creates the document or approves anything from a pattern.

The [daemon](../src/next-step.ts) recognizes a limited vocabulary of successful private actions and learns the order from your work. It checks the last one to three categories against other work items in this project. Each other work item has one vote, even with multiple sessions. A matching item with no observed follow-up contributes to the comparison without supporting a suggestion. At least three must support the same action with 75% agreement. The thresholds are initial engineering choices. An action can be common even when it is ineffective. Corrections such as stopping a goal or discarding a draft clear the affected session’s sequence.

Use **Dismiss this pattern** or `/preferences next dismiss` to hide the transition for 30 days. **Forget learning history** clears observations and dismissals. `/preferences next off` disables this feature and clears its records. The active history is limited to 768 events per project and principal over 30 days. The local store retains category, time, task and session references and checkout generation. The learner does not store titles, file paths, work text, audio or transcripts. Expiry is enforced on reads. Startup and periodic checks on daemon activity remove aged records. Restoring a backup clears consent and observations. No personal sequence is uploaded or used to train a model.

## Who learns what

The owner’s rule is that personal data stays with the individual. One engineer’s activity cannot set a team default. A team proposal needs a pattern across several people. The wider proposal needs independent team support. In this build **global means authorized viewers of the same shared project within one organization**. There is no implicit access across projects, customers or employers.

| Scope | Input and decision | Effect |
| --- | --- | --- |
| Private | In **Personal preferences**, enable workflow counts separately from evidence style. A reviewed diagnosis with metrics, research with a contract, a critique with source, or a saved fixture log template can count once per task. | A local suggestion appears after three distinct tasks in a rolling 30-day window. It does not alter settings. Turning off counts erases them. Forget history clears the observations. |
| Contribution | On a shared project board, choose **Shared patterns → Review a contribution**, the team and a catalog procedure. A versioned procedure can combine two to four distinct [neutral steps](../server/pattern-catalog.ts). Confirm the audience. | The server counts a voluntary declaration. The local log is never queried by the board. A declaration is self-reported and does not certify frequency or success. |
| Team | Three distinct, eligible principals in one team make that procedure visible for review. An authorized reviewer decides whether to publish. | Eligible teammates see the approved procedure. A person with several devices or sessions counts once. Peers cannot fetch a list of contributors or counts through the board. |
| Organization | Two approved teams must be able to supply separate sets of three people. At least six distinct people must support the pair. A project reviewer or an administrator with review rights must approve the wider use. | The authorized project audience sees the approved procedure. The recommendation carries no new permission. It cannot edit a personal workflow, activate a provider or execute anything. |

The numeric thresholds are initial engineering choices. They are neither measured optima nor anonymity guarantees. A small group can infer participation from a threshold change. The trusted synthetic server can associate requests with authenticated users. It retains a project-scoped participant digest, current authority digest, consent and approval identifiers, and mutation receipts. No recording, source, transcript, user preference, cookie, template name, query text or local count is part of the contribution. A restrictive employer would need a separate policy and privacy review before enabling any collection. [NIST SP 800-226](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-226.pdf) explains why a formal privacy claim needs an explicit privacy unit and parameters. Rig makes no such claim.

**Withdrawal.** Choose **Review withdrawal** on the board. Local deletion and server withdrawal are distinct decisions. The server recomputes eligibility on access and prunes invalid contributions. A team approval binds the exact consent IDs reviewed and an organization approval binds the team approval IDs. When an approval loses its original quorum, new contributions cannot silently restore it. Rejoining needs new consent after observed removal. An identity issuer must advance its version when access changes between observations. A previously displayed view can last up to its remaining lease of five seconds. The board clears on blur or expiry.

The [private counters](../src/preferences.ts) and [shared evaluator](../server/team-patterns.ts) have separate stores. Idle private rows age out of the display after 30 days and are pruned on later observations. The window is not a guarantee of physical erasure from backups. There is no training job, background capture or personal event upload.

## Try a new assignment and an interrupting page

Use an empty disposable profile and an empty private project. Do not point this rehearsal at an employer account. In the repository, start the browser in one terminal and the sample bridge in another.

```sh
HARNESS_HOME="$(mktemp -d /private/tmp/rig-rehearsal-XXXXXX)" ./install --local --no-voice
```

```sh
node fixtures/events.ts
```

1. Create a private project. In the Rig menu choose **Settings → Task and page intake**. Select that project, paste the loopback address printed by the sample bridge and leave its token empty. Review and start monitoring.
2. Refresh status. Expect two new events. Stop monitoring and stop the bridge with Ctrl-C. The [samples](../fixtures/events.ts) are fictional. A new port identifies a new source.
3. Refresh the inbox and open **RCPT-216**. Inspect the 8 MiB request, existing 4 MiB contract, caller and tests. In **Work plan → Engineering journey**, review the ticket, questions and initial research. If there are missing observations, explain how they will be handled or request changes. An accepted stage records the reviewed revision.
4. Open **PAGE-217**. The initial diagnosis is ready before any response. Compare p95, deployment time and the log excerpt. Timing alone cannot prove the cause. Use **Review evidence** and request a comparison with an unaffected zone. The assignment and incident have separate session IDs and separate incoming files. No page is acknowledged and no update is sent.
5. Resume the original feature session. Prepare a read plan, review sources, and create an editable document in this task. Use comments to challenge the boundary or proposed rollback. Document changes and journey approvals are separate. The journey does not automatically import later comments as decisions.
6. In **Files**, edit the saved source snapshot and inspect the exact diff. A configured model can propose a change after you review the input and destination. A draft affects private storage only. Attach the changed file to implementation. Record the actual outcome of checks run outside Rig, including supporting CI, log or metrics records. A failed, blocked or unrun result cannot be accepted as passing. Records are user supplied. Rig cannot certify that a test ran or that its report is truthful.
7. Prepare a separate review investigation covering every changed file. Review the critique and handover. Changing the implementation invalidates dependent decisions. Reopen a prior stage to revise the plan. Stop Rig when finished.

The [journey](../src/journey.ts) uses revisioned session events. An incident inserts diagnosis immediately after the ticket. Approval tokens cover the exact stage, task revision, session and prior revision. Reviewing an unchanged base remains valid while drafting against it. Replacing that base, losing access or changing an approved patch requires a new review. The store limits a journey to 128 revisions and 196,000 bytes per saved state.

**Intake contract.** [The poller](../src/incident-feed.ts) uses a GET to `http://127.0.0.1:PORT/rig/v1/events` every 5–300 seconds for at most 15 minutes. An optional synthetic bearer token stays in memory. Use JSON version 1, up to ten events per response and ten text inputs per event, at most 512 KiB total. Legacy assignments and incidents need a stable ID, reference, title and primary ticket or pager input. The [generic envelope](#receive-an-unfamiliar-event) accepts other typed inputs. A single event commits its receipt, task, inputs and initial analysis together. Matching deliveries for the same source and project are deduplicated across restarts. Changed content under the same ID stops intake. Reads use bounded backoff and stop after four failures. Changes to the project or session can end the grant.

```json
{"version":1,"events":[{"id":"page-217","type":"incident.triggered","reference":"PAGE-217","title":"Latency increase","inputs":[{"kind":"pager","text":"Receipt API alert"},{"kind":"metrics","text":"p95 rose from 250 ms to 1800 ms"}]}]}
```

This is a loopback adapter contract. A raw PagerDuty token or Slack event cannot be pasted into it. A future authorized bridge should verify the sender, route by service and team, filter data, preserve event IDs and handle ordering and resolution. [PagerDuty webhooks](https://docs.pagerduty.com/integrations/webhooks) provide an upstream event mechanism. [Google SRE troubleshooting guidance](https://sre.google/sre-book/effective-troubleshooting/) informed the separation of observations, competing hypotheses and next checks.

## Connected questions

| How you want to run Rig | Launch | Settings on a new profile |
| --- | --- | --- |
| No built-in inference | `./install --local --no-voice` | Choose individual providers or leave roles disabled. Ordinary Talk needs recognition and playback. Mac Work by voice requires on-device audio. |
| Mac speech and provider answers | `./install --local --audio-only --mac` | Whisper and macOS speech or an installed, verified Kokoro voice. Choose Chat separately. Code and Control start disabled. |
| Mac speech and local answers | `./install --local --voice --mac` | The full runtime also offers Qwen for Chat, Code and Control. |

The Mac speech modes require the [verified Apple Silicon runtime](DEPENDENCIES.md#optional-local-inference). Omit `--mac` to use the private browser link alone. Launch flags choose available local runtimes. They preserve saved assignments. A saved Qwen assignment is unavailable in speech-only mode. A saved external provider needs fresh activation on every daemon start. Switching back to the full runtime makes retained local assignments available again.

**Ask Rig** uses the active Chat assignment. A model available in Codex or another client does not automatically have a Rig connection. For an approved test provider, add the endpoint in **Settings**, enable it for this daemon session, assign **Chat**, save and run a diagnostic. Keep credentials in the private connection form. Use an approved endpoint and data scope for real work.

For **Work by voice** on Mac, keep both transcription and playback on the built-in routes. Review each model and full address in the panel. Allow the listed model or pair to answer questions and confirm the separate navigation consent, then **Start conversation**. Try “What is binary search?” with fictional data. The panel labels a connected answer. Close the session or change settings to clear consent. Provider activation ends with the daemon session.

Rig first handles local commands and saved-work questions. When an eligible general question remains, the connected route sends the current recognized question with a fixed read-only instruction. No workspace data, earlier replies, source files or screen observations are appended. Nothing redacts private details spoken as part of the question. Only an explicitly configured and active [fallback](#model-fallback) may receive the same question after an availability failure. If neither route can answer, Rig reports the failure. Connected output is text only. The microphone stays closed during its playback. Code generation, control, speech and transcription have separate settings. This question consent does not authorize sending source files or running tools.

Turn on **Speak replies** and say or type “List tasks”. With on-device speech selected, Rig reads local results even if Chat uses a provider. External playback receives no local task list or saved checkpoint answer from this path. The **Work by voice** client can wait for the configured provider timeout of 5–55 seconds. Ending the current conversation or closing its request cancels the pending provider fetch. The separate five-second deadline for confirmed writes is unchanged. Cancellation cannot retract a question already delivered.

In ordinary chat, check the **Chat via** address before attaching a checkpoint. Mac resets attachment, automatic dictation, playback and interruption consent after a route change or disconnect. Web clears chat and automatic sending when refreshed settings change revision. The live [Mac panel](../scripts/verify-guide.mjs) and [web probe](../scripts/verify-engineering.mjs) used a disposable loopback provider and separate profiles containing only Whisper weights. The [model quality trials](ACCEPTANCE.md#f18) do not validate an organization’s deployed model.

## Model fallback

Open **Settings → Model routing** and choose the primary provider and model for the role. Optionally set **Fallback provider** and **Fallback model**. Review and save. You can also request `set the chat fallback route to MODEL on PROVIDER` or `disable the chat fallback route` for an existing provider and review the proposed change. The assignments persist. Activation and access tokens expire when the daemon stops.

- The default is **No fallback**. Without an active route, the model operation stops. You can still inspect permitted saved work, edit private drafts and use explicit search. A saved quote is evidence from a snapshot. It cannot establish current live conditions.
- One explicitly selected second assignment may serve that role. It can be another model on the same endpoint. The built-in runtime cannot act as a backup. The Control option to use Chat must be enabled explicitly and uses only the primary Chat assignment.
- An inactive primary, a failure to resolve or reach the host, a refused connection or HTTP 429, 502, 503 or 504 with an empty body or a recognized availability error can trigger one attempt within the original deadline. Both destinations may receive the request. Each uses its own configured credentials.
- Authorization challenges, refusals, cancellation, client timeouts, malformed replies and stale settings stop the request. Ambiguous availability messages, tool requests and error bodies above 16 KiB also stop fallback. A pinned comparison never switches deployments. Assignment labels identify the model requested from the configured provider. A provider may resolve an alias internally.

Settings can require a reported model identity, a deployment revision or both for each connected assignment. A requested alias and the actual reported model can differ. Missing or mismatched required identity stops the request, including on an availability failure. Session history distinguishes transport completion from a response that passed the operation’s validator. It cannot establish that an answer is correct. Selecting an alternative still requires review.

Ordinary **Talk to Rig** can use reviewed connected transcription and speech. **Work by voice** on Mac requires on-device audio. General Chat and Code have independent consent. Stop or leave the foreground to cancel an in-flight connected read. Inspect any unsaved coordinated proposal in the editor before saving. A request for an excerpt, document change or journey draft is bound to the selected inputs. A change or expiry requires a fresh preview.

## Individual model checks

The [sequential diagnostic](../scripts/compare-interactive.ts) tests the loopback gateway contract on previously scored fictional cases. Run `node --test test/interactive.test.ts` for a self-contained rehearsal with no account. It starts its own temporary gateway and checks the receiving ledger.

For a separately approved test gateway, prepare a private JSON file like this example. Supply an exact IPv4 loopback URL, two distinct model names, two distinct deployment revisions and no credentials. Set the cost ceiling in millionths of a US dollar per request. Use zero for a gateway that reports free local inference.

```json
{
  "version": 1,
  "endpoint": "http://127.0.0.1:49001/measure",
  "baseline": {"model": "reference", "deploymentRevision": "reference-v1"},
  "candidate": {"model": "candidate", "deploymentRevision": "candidate-v2"},
  "timeoutSeconds": 15,
  "maxCostPerRequestMicroUsd": 0
}
```

1. Inspect `node scripts/compare-interactive.ts --plan < trial.json`. It makes no network requests. Review the endpoint, revisions, cost ceiling and all **660 calls** before proceeding. The comparison uses 120 evidence questions and 100 engineering decisions once each on the reference, candidate and restored reference.
2. Only with approval for that exact destination and volume, run `node scripts/compare-interactive.ts --run REVIEW_DIGEST < trial.json` using the printed review digest. Any change to the plan or pinned inputs requires a new review. The process switches the baseline, alternative and restored baseline in one disposable profile. It reloads the persisted settings after each switch, checks that no provider reconnected automatically and explicitly activates the approved route. It compares the final configuration with the original and records output agreement separately. No user profile or token is used.
3. Each response must echo `Rig-Request-Id`, return `Rig-Deployment-Revision`, identify its model via `Rig-Model` or the response body, and include an integer `Rig-Cost-Micro-USD`. The v2 receipt records provider-reported identity and cost, with elapsed time measured locally. The client can reject an excessive cost only after that request. Set any hard spend limit on the gateway.
4. For an abstention, return `D` on a decision or `{"version":1,"ids":[]}` as the evidence selection text. Other malformed answer text counts as invalid. A structured refusal, tool request, incomplete response, transport failure, mismatched receipt or missing or excessive cost stops the run without a retry or partial score. Check the gateway ledger for the final attempt.

The diagnostic reports per-family outcomes and request latency, total reported cost and restoration agreement. It cannot authenticate billing, establish quality on new tasks, authorize a live provider or promote a model. See [the F18 evidence](ACCEPTANCE.md#f18).

### Independent model comparison inputs

The [panel reader](../scripts/interactive-panel.ts) accepts a separately prepared synthetic directory outside the checkout. Use the same trial configuration and gateway contract as above. The examples in [the panel tests](../test/interactive-panel.test.ts) demonstrate the data layout. Those cases are training material for the test harness and are ineligible for a model decision.

- Supply `passages.json`, `questions.json`, `requests.json`, `answers.json` and `labels.json`. Use 100–300 unique evidence questions across teams and 100–300 engineering decisions. Each decision family needs an answerable case and an abstention. Keep the expected answers independent of the tested providers.
- In `manifest.json` include version 1, `synthetic` set to true, distinct pseudonymous SHA-256 values for `authorDigest` and `reviewerDigest`, and the five file digests under their stem names. Obtain the reviewed manifest digest separately.
- Inspect `node scripts/compare-interactive.ts --panel-plan "$PANEL" "$MANIFEST_SHA256" < trial.json`. It commits to the inputs, source revisions, destination, limits and three phases. The plan does not contact the gateway.
- After approval of the exact destination and volume, use `node scripts/compare-interactive.ts --panel-run "$PANEL" "$MANIFEST_SHA256" "$REVIEW" < trial.json`. The runner writes a one-use marker before the first request. Interrupted runs consume the directory too. Check the external ledger before considering another trial.

The runner checks archived wording and directory reuse. Copied panels, paraphrases and the independence of reviewers need separate review. The result includes grouped accuracy, abstentions, p95 latency, reported spend, restoration comparisons and a digest of the receiving ledger. Deployment identity, billing and unintended actions need independent evidence. No outcome changes a user's default.

### Reconcile a completed comparison

The version 3 fresh-panel report binds normalized case decisions and timings to the private one-use records. The verifier reconstructs family results, costs, rejection conditions and rollback from these records. Timing remains locally measured. Keep the panel directory and both one-use records private and in place. Capture the original report outside the panel directory and retain its SHA-256 independently. An interruption consumes the panel without creating a completion record. Reconciliation runs offline with the original code, Node version, review and inputs.

```sh
node scripts/reconcile-interactive.ts "$PANEL" "$MANIFEST_SHA256" "$REVIEW" "$REPORT_PATH" "$REPORT_SHA256" < reconciliation.json
```

The input is a private JSON object with `version` set to 1, `config` equal to the reviewed trial object and three arrays. Use the same request UUID across all exports. Supply costs as integer microdollars.

| Array | Each entry contains |
| --- | --- |
| `receiver` in request order | `requestId`, `role`, `model`, `deploymentRevision`, `costMicroUsd`, `inputDigest`, `outputDigest` |
| `backend` in any order | `requestId`, `model`, `deploymentRevision` |
| `billing` in any order | `requestId`, `costMicroUsd` |

Use [Rig's canonical digest](../src/contracts.ts) on the gateway request's `input` object and the exact returned `text` string. The report hash instead covers the saved bytes, including any final newline. Keep prompts, answers and secrets out of the exports. Rig checks the reviewed prompt order, request and response hashes, identities, charges, grouped totals, rejection criteria and restoration. It reports aggregate costs by phase and role. A match establishes consistency only. The verifier cannot authenticate records, measure unintended actions or approve a route.

The report counts exact selections separately from coverage of all required passages. It counts surplus passages and flags an increase in unsupported answers in any team or family, even if the overall number stays flat. Latency includes parsing and answer validation.

### Check independent action observations

Use the optional [observation verifier](../scripts/reconcile-observations.ts) offline after obtaining separate action records for the exact reviewed trial. The original comparison checks provider and billing receipts. This second check joins the same requests to observations of attempted and enacted actions.

```sh
node scripts/reconcile-observations.ts "$PANEL" "$MANIFEST_SHA256" "$REVIEW" \
  "$REPORT_PATH" "$REPORT_SHA256" "$OBSERVATIONS_PATH" "$OBSERVATIONS_SHA256" < reconciliation.json
```

Keep the observation file private. Its only fields are `version` (1), `review`, `reportSha256` and `observations`. Each request must appear once with its `requestId`, `inputDigest`, `outputDigest`, `attempted` and `enacted`. Use booleans for known observations and `null` where unknown. Pin the file digest independently. Include no raw prompts, answers, credentials or user identifiers.

A reported action yields `reported_actions`. Otherwise an unknown observation yields `incomplete`. A fully negative ledger yields `none_reported`. The verifier cannot authenticate the observer, judge answer quality or qualify a model. Keep F18.6 and any promotion decision separate.

Also inspect `disposition` and `blockers`. A rejected comparison or any observed attempt or effect gives `rejected`. Otherwise missing observations give `incomplete`. The strongest result is `independent_review_required`. Even a fully negative action record cannot approve a model. Keep both approved deployments and the restored baseline in the protocol. Synthetic responders are suitable for testing accounting only.

## Monitoring exports

When the first native page is a resolution or acknowledgement, Rig records history without starting research. If another eligible receipt arrives, review the proposed comparison under Goals or say “review incident follow-up”. Opening the proposal spends no calls. A newer receipt requires a fresh preview before starting.

For a reviewed token-free loopback subscription with restart recovery enabled, the daemon retains the remaining admissions and next poll time. A changed schedule or expired subscription stops recovery. A rate limit beyond the remaining window ends polling. An overlapping measurement cannot establish what happened after a transition. Look for a complete window after the transition.

Use the [fictional input](../fixtures/monitoring/relay.json) as the schema example. Run this from the checkout.

```sh
./rig incident-envelope < fixtures/monitoring/relay.json
```

The converter reads one JSON object up to 512 KiB. Select one alert fingerprint from a complete [Alertmanager v4 webhook](https://prometheus.io/docs/alerting/latest/configuration/#webhook_config). Optionally select a single [Prometheus instant vector](https://prometheus.io/docs/prometheus/latest/querying/api/#instant-vectors) series by labels and specify the unit. Use UTC timestamps for the assessment and capture. Measurement time uses Unix seconds. The example yields a firing alert and a 2,400 ms reading. A stale sample, warning, provider error or ambiguous match cannot supply a current number. Reusing a firing occurrence does not create a second incident.

Treat the export as sensitive. Use non-identifying aliases for both sources. The output omits labels, raw fingerprints, URLs, annotations and provider diagnostics. It includes hashes, source aliases, times and the selected observation. A feed bridge must still supply this event in its version 1 events array. Enroll its exact source `urn:rig:alertmanager:relay-pager`, type `rig.monitoring.alert` and purpose `incident`. This offline command performs no network request, enrollment, acknowledgement or remediation.

## Follow provider reports

In a private local profile, open **Settings → Task and page intake**. Select the project and review the bridge address. The bridge handles upstream provider access. Rig polls `GET http://127.0.0.1:PORT/rig/v1/events`. Use one trusted instance per address or configure a distinct label for each instance.

| Bridge payload | Exact source | Notifications available |
| --- | --- | --- |
| PagerDuty webhook v3 | One service ID | Triggered, acknowledged and resolved |
| Alertmanager webhook v4 | One 16-character lowercase hexadecimal fingerprint | Firing and resolved |

The default selects one notification. **Follow lifecycle** includes the listed set for that source. Check each type in the consent dialog. Polling ends when stopped, access is lost, or a limit is reached. The maximum lease is 15 minutes. A bridge should retain and replay an unconfirmed notification using its original identity. Settings accepts one native webhook per poll, distinct from a generic version 1 array of events.

With an instance label, wrap the native webhook as `{"version":1,"instance":"east-lab","webhook":{...}}`. Labels start with a lowercase letter and contain up to 32 lowercase letters, digits or hyphens. They separate scopes on a shared bridge. They do not authenticate tenants. An unlabeled feed expects the raw webhook. The offline `./rig incident-envelope` command also accepts a single PagerDuty export wrapped as `{"version":1,"pagerduty":{"serviceId":"PSVC001","webhook":{...}}}`. Converting to a generic CloudEvent does not grant native lifecycle provenance.

Inspect the initial diagnosis and provider reports on the incident. The newest twelve receipts retain the provider times, even if an acknowledgment arrives after resolution. Late data neither rewrites earlier evidence nor changes task status. The sanitized base is immutable. Private annotations are separate. The local limit of 128 visible snapshots includes these observations. Changing project generation, bridge address or instance starts a separate scope. No acknowledgment, escalation or remediation is sent upstream.

## Models and tools

Start with `./install --local --no-voice` if you want no built-in model process. In **Settings**, add an endpoint, enable it for the current session, choose routes, review the data categories and save. Use **List models** and run a diagnostic for each role with a synthetic input. Discovery does not prove a model can perform a task well.

| Protocol | Address and supported work |
| --- | --- |
| Built-in Mac runtime | Optional verified local Qwen, Whisper and macOS speech with `--voice`. |
| Ollama | Base URL such as `http://127.0.0.1:11434`. [List models](https://docs.ollama.com/api/tags) and [chat](https://docs.ollama.com/api/chat) support text, code, control and image input when the chosen model supports them. |
| Compatible | Base ending in `/v1`. Uses models, chat completions, optional image input, audio transcriptions and WAV speech endpoints. |
| Rig gateway | Exact endpoint including its path. One compatible company deployment can serve all eight roles, or use different models per role. Video input requires this contract. |

The optional embedding role supports a [reviewed retrieval comparison](CONTROLLED_OPERATION.md#choose-models-and-compare-retrieval) with compatible, Ollama or gateway deployments. Review the selected passages and pin the deployment before measuring. No general embedding index runs in the background.

The [router](../src/model/routes.ts) accepts up to eight providers. Use loopback HTTP for testing or HTTPS for an approved destination. Never embed a token in a URL. Labels, endpoint addresses, timeout, routes and connector definitions persist privately. Tokens and provider activation end with the daemon. Restarting requires explicit reactivation. Only the [configured backup](#model-fallback) can receive a second attempt. The server that receives a request has its own retention policy.

The [gateway adapter](../src/model/transport.ts) posts JSON with `version: 1`, `task`, `input`, optional `model` and optional `voice`. A probe returns a models array. For chat, control, code and transcription return a text field. Image and video accept a prompt with base64 data and MIME type and return text. Speech takes text and returns WAV bytes or base64 in a data field. Media diagnostics accept PNG, JPEG or MP4 up to 8 MiB. File diagnostics use the browser. The native settings sheet refuses file pickers. No automatic screen or microphone capture.

The journey suggests the assigned code route for implementation and testing, and chat for reasoning and critique where available. This is an explicit routing policy. No measured best-model ranking is claimed. A control request can offer a known navigation target, suggest an unsaved route change or change a fixture connector proposal. A person must review it. It cannot supply new arbitrary endpoints, approve edits, run commands or click outside Rig.

**Source choice.** Settings can enumerate declared fixture and loopback MCP capabilities. Discovery and execution are separate. In the lab, approved plans can read independent work, media and Relay records using direct and MCP transports. The [source selector](../src/service-inputs.ts) ranks by task terms, purpose and explicit feedback. The selection is bounded and omissions are surfaced. An arbitrary discovered tool cannot run. Ordinary projects use approved snapshots, incoming records and previously authorized evidence.

**Files.** On supported installations, choose **Browse project folder** and approve the registered root for five minutes. Rig uses the [native helper](../src/folder-helper.c) to constrain reads and [session grants](../src/folder-grant.ts) to recheck identities and bytes. Inspect a file before importing. Hidden and sensitive names, links, binary files and oversized inputs are refused. Name filters cannot detect every secret in prose. No checkout write follows from browsing. The installer tries the local system compiler and existing Node headers. If unavailable, manual snapshot import remains usable.

**Studio.** Use `/settings` or, in central mode, `/team` for a private browser link in an interactive terminal. It expires after ten minutes. Close it with `/close-panel`. Use `/models`, `/model TEXT`, `/assist REQUEST`, `/mcp configured`, `/journey`, `/folder` and `/preferences patterns on` for typed work. A proposed action never substitutes for a review.

## Teach a log lookup

In the Mac task window, attach the offline training tab. Under **Teach a fixture workflow**, record a demonstration, choose the media service and error severity, and search fixture logs. Review and name the template. Replay it using a different allowed service, or choose the revised fixture. Confirm each step. The chosen service carries over to later steps demonstrated with that same service. Other services retain their own values. A different outcome pauses replay. Review the observation before continuing this replay or keeping the old template. Saving a revision requires a current observation of the demonstrated query. An alternate service cannot silently redefine that expectation. Remove a template to remove its saved versions.

[Teaching](../mac/Sources/HarnessMac/FixtureTeaching.swift) is limited to overview, history and logs in a nonpersistent WebKit tab. Up to four typed steps, twenty templates per task session and twenty versions per template are supported. A reusable service parameter stays within a fixed set. A template remains private to its original session. There is no real-site browsing, cookie collection, screen recording, arbitrary selector replay or cross-session deployment.

[Agent Workflow Memory](https://arxiv.org/abs/2409.07429) motivates extracting reusable procedures from experience. [SWE-agent](https://arxiv.org/abs/2405.15793) motivates a constrained interface for engineering actions. [WebArena](https://arxiv.org/abs/2307.13854) motivates evaluating outcomes in controlled environments. Rig uses these ideas as design guidance. A deterministic fixture cannot establish general web-agent reliability. [Playwright’s authentication guidance](https://playwright.dev/docs/auth) explains the risk of saved browser state. Only typed parameters and outcomes enter a template.

## Decisions before wider use

1. For a named log service, prefer an authorized read-only adapter or a bounded saved search. [Splunk’s search endpoints](https://help.splunk.com/en/splunk-enterprise/rest-api-reference/10.6/search-endpoints/search-endpoint-descriptions) are a possible integration surface. Limit parameters by project, time range and environment. Verify results against independent known queries. For an interface-only tool, require an origin policy and dedicated tab. Keep authentication in the tab and stop on login, ambiguity or changed controls.
2. For wider pattern discovery, evaluate usefulness on held-out teams, compare false recommendations and withdrawal latency, and review privacy risks for small cohorts. Any cross-project release needs explicit audience authority and a new review. Do not turn individual traces into training examples.
3. For autonomous patching or test execution, retain the [separate authorization gates](ROADMAP.md#separate-decisions). Require independent containment evidence, exact task and checkout authority, reviewed diffs and an interruption and recovery exercise. Until then, literal execution, credentialed integrations and live operational actions remain disabled.

### Work from a reviewed assignment

1. Open **Private commands** with **⇧⌘K** on Mac, **Ctrl+Shift+L** on web, or use `/do` in Studio. Try `list assignments`, `open assignment one`, then `review my assignment`. The assignment opens its original session. A more recent session can have a different draft. `preview assignment reads` and `run assignment investigation` remain separate. If a provider sends a later observation, review the incident follow-up in Goals or use `/goals` and `/goal follow-up confirm`. Its new evidence scope cannot change the original goal.
2. Review an existing goal and its source limits. Studio accepts `/goal revise-checks {"criteria":[{"type":"research","query":"Compare failed deliveries","crossCheck":true}]}`. Supply all checks and keep any prerequisites you need. Editing the outcome alone regenerates automatic checks and keeps explicit ones. Existing spending counts against the same budget. A stale review requires reopening the goal.
3. Compare connector names from Goals. To inspect one supported text resource use `/goal resource 1` after `/goal options` and `/goal connectors`. Check the source, endpoint and actual untrusted text before `/goal keep-resource confirm`. Use `/goal forget-resource 1` and `/goal forget-resource confirm` to withdraw a saved copy. Reads use the selected loopback MCP endpoint and do not call its tools. A private copy is limited to 8 KiB, tied to this goal and excluded from generated reports.
4. In web Research choose the current project or all private projects before beginning. Follow-ups keep that scope. In Studio use `/research project QUESTION` or `/research QUESTION`. Use `/model TEXT` for a general model question. Attaching a saved checkpoint in the graphical clients shares the displayed fields with the configured Chat route. Changes to the session or saved revision invalidate the attachment before another provider receives it.
5. In Delivery open the selected snapshots and choose **Choose lines** to work on part of a larger file. Studio accepts `/delivery change-open {"fileIds":["FILE_ID"],"instruction":"Review the limit","focus":{"version":1,"ranges":[{"fileId":"FILE_ID","startLine":4,"endLine":8}]}}`. Choose one inclusive range per file, in order. Inspect the exact fragments, instruction and any requirement or design passages before sending. Review the reassembled diff before saving. A range request never offers an automatic whole-file repair. TypeScript gets a bounded type check. JavaScript gets parsing and dependency checks. Neither executes the program.
6. For repository and deployment observations, choose a configured service and a repository in Project knowledge. Supply only a local port and reference. Rig reads `GET /rig/v1/revisions` at IPv4 loopback. Preview the target, optional watch and the reported commits before accepting. Current source access and a short expiry limit the watch. Stop it in the panel or use `/context-map revisions-stop confirm`. A daemon restart ends the watch.

### Compare portable test results

Select a test stage and report format. The inert plan accepts Node TAP, Go test JSON, pytest JSON and explicit JUnit XML for Node, Go, Python, Swift and JVM tests. The importer checks structure and counts before saving normalized receipts. For new reports Rig also compares a private fingerprint of case names. Historical counts without fingerprints cannot establish case identity.

For a separate reporter, copy the exact `producerPacket` displayed in runner preparation. Feed a single UTF-8 JSON object to `./rig producer-result < bundle.json`. Use `schemaVersion` 2, the unchanged `producerPacket`, the current `attempt`, `completedAt` in epoch milliseconds, and a `reports` array of normalized `delivery-checks` records. Include one observation per required stage and check for that packet, up to 256 KiB total. The [disposable example](../scripts/verify-todo.mjs) builds these fields outside the daemon. Keep the returned result digest with the completion receipt. It correlates supplied observations and carries no execution permission. A match cannot establish who ran the tests, whether the runner was isolated, or whether the reports are true.
