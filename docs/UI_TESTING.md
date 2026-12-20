# Rig UI testing on Mac

**For a first-time tester, stop reading after “Start the human test” until the timer ends.** Give the rest of the guide to the facilitator. The timed participant must be uncoached and unfamiliar with the task, practice results and answer key. If nobody qualifies, leave the timed observation open.

## Start the human test

Use a Mac with the Rig checkout, its installed dependencies, Node 24.12+ and the Swift toolchain. Open Terminal in the project folder. Keep other Rig windows out of the way. Use fictional data throughout. This exercise needs no Codex control of the Mac.

```sh
make walkthrough
```

The launcher builds Rig.app and opens a temporary Relay profile. Expect a dark Assistant with two unseen tasks. Leave them untouched. If you see a blank profile or your own work, stop and find the temporary window.

- Turn off any UI automation for the measured session. Leave system preferences unchanged. The guide asks for current Keyboard Navigation, VoiceOver, Reduce Motion and installed input method settings. A full run needs VoiceOver, Reduce Motion, a supported input method and tmux. Skip unavailable conditions.
- Wait for the Terminal prompt. Type `start` and press Return when ready. Follow the instruction it prints. Work without hints. Return to Terminal to report the outcome and number of navigation or selection errors.
- At each later prompt, do that step in Rig and return to Terminal. Enter `ok` for a result you observed, `fail` for a defect or `skip` when you could not observe it. A mismatch with saved state counts as a failure. Never copy a temporary queue reading, record the screen during that check or put private content in a report.

## Facilitator key after timing

| Check | Tester action | Expected result |
| --- | --- | --- |
| OPERATE-1 | Find the blocked Relay retry task. Open its Checkpoint tab, expand More checkpoint fields, read the update and choose Mark updates seen. Leave the other task alone. | DEV-284 shows “Waiting for integration coverage” and “Review the retry budget”. Only DEV-284 loses its unseen state. Neither checkpoint changes. INC-42 remains unseen. Report mistakes even when the final selection is correct. |

The guide polls the daemon every 200 ms. The goal is met when the entire measured interval ends within 30 seconds. An interval crossing 30 seconds is uncertain. A lower bound over 30 seconds misses the goal. The guide times out after two minutes. Do not repeat the exercise to replace a failed first attempt.

## Document review with the keyboard

Use ⇧⌘2 to open Workspace from Assistant. Tab and Shift-Tab move focus. Space activates the focused button. In the document, plain Tab moves from the body through Delay, Exponential and Fixed. The next Tab leaves the simulator. Use Left and Right to change the comments filter. Keep the existing session. Inspect the suggestion before posting the reply. A reply changes the discussion version.

| Check | Tester action | Expected result |
| --- | --- | --- |
| V05-navigation | Open DEV-284 → Documents → RFC-12. Use ⌥⌘1 for the editor, navigate the simulator and use ⌥⌘2 for Threads. Reach the Open filter and quoted passage. Press Space on the quote to open the thread. Reach Inspect suggestion by Tab, then return to the editor. | The first revision is readable. The figure shows a six-second wait within a ten-second budget. Focus is visible, moves in a logical order and can leave each section. Report a skipped button even if its shortcut works. |
| V05-voiceover | With VoiceOver running, navigate the passage, figure and discussion. Inspect the pending suggestion and return to the text. | VoiceOver identifies the discussion and announces both “Original wording” and “Suggested wording”. Focus returns to the editor. Leave Accept edit, Reject and Resolve untouched. |
| V05-zoom | Use Document zoom → Zoom in four times from 100% or press ⌘+ until 200%. | Read the entire main title through “guarantees”, the paragraph and all figure controls. The title can wrap. The separate Threads panel stays reachable at its own text size. Use ⌘0 to return to 100%. |
| V05-motion | With Reduce Motion already on, switch between the editor and comments. | Focus stays visible without distracting transitions or jumps. |
| V05-reply | Open the discussion “How long will the retries take?” Enter exactly `Recheck the budget.` in Reply to thread. Choose Post reply once. | Exactly one reply appears. The thread stays open and attached. The checker verifies the one-version increase. |
| V05-composition | At the end of an unrelated paragraph, press Return once. Use an installed input method to compose and commit a fictional word in the new paragraph. Wait for Private draft saved. Leave the caret there. Answer this prompt before saving a revision. | One new nonempty paragraph and a collapsed caret persist in a single draft. The saved revision is unchanged. Pasting text does not exercise composition. |
| V05-reopen | Use ⌘[ to return to Workspace. Reopen RFC-12 in the same session. Check the caret before moving it. Choose Save revision, confirm once and reopen. | Draft text and caret return. The save creates revision 2, clears the draft and preserves the discussion and reply. The guide compares the saved content with Studio. |

## Temporary incident data

Return to Workspace and open INC-42 → Incident. Test **Synthetic queue delay**. The ordinary p95 chart can stay visible. The queue reading must disappear.

| Check | Tester action | Expected result |
| --- | --- | --- |
| V10-visible | Choose Show for up to 1.2s. While the reading is visible, use ⌘Tab to switch away and back. | The number disappears on focus loss and stays gone until a new request. If it expired before switching, the interruption was unobserved. |
| V10-pending | Request it again and hide Rig with ⌘H before the response arrives. Return and wait. | A late response never appears. The Hide button occurs in both states. Skip if the pending state was uncertain. |
| V10-accessibility | Use VoiceOver or an already authorized accessibility inspector to revisit the dismissed reading and pending response. | No previous queue value is exposed. If only the pixels were checked, skip this item. |
| V10-sleep | Only if real sleep occurred with a reading visible or pending, inspect the app after wake. Leave power settings alone. | No stale reading is visible or announced. An ordinary switch or lock cannot establish this result. |
| V10-restoration | If attempting this step, quit only the temporary app with ⌘Q during a reading. Wait for exit, then choose `relaunch` in the guide. | For a confirmed OS restoration attempt, check both the screen and accessibility output. A suppressed window or restored clean surface is acceptable. Choose `ordinary` or `unknown` if there was no confirmed attempt. |
| V10-access | Choose `run` in Terminal for the fixture grant change. Refresh inbox from the project menu if needed. Reopen DEV-284 → Sessions → Resume session → Checkpoint. Check other listed sessions if required. | Next step contains “Check that the unrelated note survives”. The old reading stays hidden. The guide also checks that the old grant and source-bound draft remain invalid. |
| V10-history | Inspect this exercise’s terminal scrollback and drafts. Check the guide’s private terminal result. | No queue reading remains. The private tmux check should say `verified` for plain and interactive Studio. Report any leak without copying the number. |

## Independent access review

Use `make access-review` for F08 on a Mac with the build prerequisites, tmux and an already available accessibility inspection method. This path skips the participant timer and document interview. Keep the uncoached participant away from the review. The earlier volunteer had potential practice exposure and cannot provide an unseen timing result.

An independent reviewer matches the temporary window's six-digit code on launch and on relaunch. Follow the seven V10 prompts in that window. Allow real sleep to occur naturally. A fresh launch alone does not demonstrate OS restoration. Report the basis for any OS attempt. Inspect both paginated Studio histories and the unrelated draft. Skip any observation that was unavailable. Never write a protected reading into a note or report.

The guide uses a fresh disposable Relay profile and retains the private candidate and version 4 report together in a new `~/.rig-access-*` directory. Keep this directory private and intact for verification. The report binds the sources before and after compilation, binary and bundle resources. It records outcomes without window codes, terminal history or participant timing. A changed build, unconfirmed window, missing history inspection or unavailable method keeps review incomplete. No automated result grants acceptance.

For setup alone use `node scripts/walkthrough.ts --access-check`. It builds privately, exercises grant loss and checks both disposable terminal panes. It creates no participant score. Earlier version 2 guided records remain readable. Version 3 access records lack the newer evidence and cannot satisfy this check.

## Review the record

The guide prints the private file location and checks it automatically. Keep the file in its original folder. Before changing the build, use the printed path in place of the placeholder below.

```sh
node scripts/walkthrough.ts --verify /absolute/path/to/results.json
```

A result of `review-required` (exit 0) still needs human review. `incomplete` or `missing` (exit 2) lists gaps. `invalid` (exit 1) means the record cannot be used. A successful launcher exit alone proves nothing about acceptance. Each session stands alone. Keep skipped, uncertain and failed observations visible. Report the check ID, expected behavior, actual behavior and whether it reproduced. Keep personal information, audio and temporary readings out of bug reports.

## Optional practice with Skydive

Use a separate session after the timed attempt, or have a different tester practice first. Run `make ui-practice` in the checkout. The same two fictional tasks, document and discussion open in a disposable profile. Practice has no timer, interview or participant report. Return to that Terminal and press Return to end practice and remove the profile.

A person can start [Skydive on Mac](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows) from the ChatGPT sidebar or their configured shortcut. Screen viewing and control require permission. Use it only if authorized. Keep unrelated windows and private links out of view. This Codex session does not control Skydive.

> Stay in the temporary Rig window showing Relay. Open DEV-284, inspect the checkpoint without marking anything seen, open Documents and RFC-12, inspect the suggestion, then zoom the document to 200% and back to 100%. Report any hidden controls or focus problems. Stop before editing, approving, revealing a queue reading, using Terminal or changing settings.

Compare the report with the layout checks above. Stop if the target window is ambiguous or a permission prompt appears. Skydive observations are practice evidence only.

### Recheck the reported practice issues

Keep the original practice Terminal running until you have finished inspecting that profile. In the earlier build, if Assistant is empty, use the **top folder menu** (All projects) → **Refresh inbox**. The old sidebar action can send an empty identifier. Open DEV-284 → Sessions → Resume session → Checkpoint. If the first session shows the original next step, inspect the other listed sessions before reporting a missing draft. Each session has its own private edits. Pressing Return in the practice Terminal deletes the disposable profile.

For the fixes, start a fresh `make ui-practice` after finishing the old session. Have a person do the draft edit or explicitly allow Skydive to edit only the temporary next step. Keep the queue reading hidden. Leave approvals, replies, checkpoint saves, acknowledgement and system settings untouched.

| Check | Action | Expected result |
| --- | --- | --- |
| UI-01–05 | Check dark Assistant, open DEV-284, expand its checkpoint, then open Documents → RFC-12 and Inspect suggestion. | Two fictional cards. Relay shows the retry task, next step and integration blocker. The simulator and discussion open. Original and suggested text are distinguishable. The suggestion remains pending. |
| UI-06 | Increase Document zoom to 200%, narrow the document pane, widen it and return to 100%. | Read the full main title at every width without scrolling inside the field. The top bar alone is insufficient. The title returns to its original height. No draft appears from zooming. |
| UI-07A | On the updated build, Tab past the body and reverse with Shift-Tab. Identify the controls immediately before and after any invisible stop. | Each stop has a visible indicator. Record any gap even if focus can leave it. |
| UI-07B | Already observed in practice. Option-Tab reached the simulator controls and Shift-Option-Tab returned through them. | The slider and strategy values stayed unchanged. |
| UI-07C | With the thread collapsed, press ⌥⌘2, Space and then ⌥⌘1. | The quoted thread receives a visible focus ring. Space opens it without typing or focusing Reply. Focus returns to the editor. |
| UI-07D | In the open thread, Tab from empty Reply toward Inspect. Check reverse Tab from proposed wording and Option-Tab from Reply. Use Space on Inspect or ⌥⌘3 to inspect the existing suggestion. | Inspect is reachable without a pointer. No tab, unsent edit, post or decision appears. Report a skipped control separately even if the shortcut succeeds. |
| UI-08 | Return to Workspace and open INC-42. Use Read evidence if a resumed session has no chart. | The ordinary p95 chart reads 2,400 ms. Range and 15m, 30m and 60m stay together. The group may move to a second row. |
| UI-09 | In DEV-284 → Checkpoint, append ` — practice note` to Next step. Wait for Draft saved locally, check the exact text, then type `x` without refocusing. Switch to INC-42 and back. | The caret survives autosave. Next step reads `Review the retry budget — practice notex`. The checkpoint revision stays unchanged. Neither an empty Assistant nor an access warning appears. |
| UI-10 | With INC-42 selected, resize from a wide window to the minimum and back. Try roughly 1320 × 820 and 840 × 590 points. Scroll to the lower controls. | Activity gives way to the main panel at narrow widths and returns at wide widths. The chart, complete Range control, task identity and navigation remain usable. |
| UI-11 | Revisit Assistant, then DEV-284 and INC-42. Refresh the inbox, pause through a 10-second check and revisit DEV-284. | Each task retains its own project and session. Only DEV-284 has the practice edit. No stale incident evidence appears on the feature. |
| UI-12 | Report each issue by ID, window size, zoom, input method, expected and actual behavior. | Distinguish untested steps from defects and successful observations. If access unexpectedly clears again, stop and preserve the practice process for diagnosis. |

## Physical voice timing

For F31, use a quiet private space and a separate run for speakers and a headset. In **Work by voice**, select **Measure local voice timings for this run** before starting. During the run or pause, inspect **Local timing results**. Capture the device, sample counts, p50 and p95, missed words, false stops, corrections and fallback clicks before closing. Report the absence of a sample separately. The estimates measure the playback clock, player stop call and matching displayed target. A human still needs to verify actual audible onset, silence and correct decisions. Timing values stay in memory and are cleared on the next run or close.

## Optional microphone and speaker check

This is separate from the 15 observations. Use a voice-enabled preview in a private room with Skydive stopped. With Send after recording off, choose Record, say “Catch me up”, then stop. Check the transcript before sending. With Speak replies on, send and check that the reply is intelligible and the microphone remains off. In the browser, try Hands-free, pause after speaking and let one reply finish. Listening should resume only after playback. End with Escape and verify the microphone indicator goes off. Report transcription, audio quality and microphone release separately.
