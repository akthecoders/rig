# Independent engineering plan

**21 December 2026 · All eight local items checked.** Work began on local main `ecfec56`. The implementation is in `3dca1ed` with additional boundary checks in `17a7db1`. The [completion board](COMPLETION.md) remains the record of authority, pilots and release. This work covers the parts we can implement and exercise with isolated local data while those decisions are pending.

## Work queue

| ID | Owner | Work to complete | Evidence needed to close the local work | State |
| --- | --- | --- | --- | --- |
| E1 | B | Connect execution preparation to repair and retest decisions. Handle interrupted attempts and mismatched results. | Replay supplied results for failed, incomplete, wrong and repaired changes. Never issue a runnable command or claim execution. | Checked locally |
| E2 | Lead | Improve checkout preparation and recovery for a reviewed patch across multiple files. | Inspect a disposable tree before and after independent changes. Distinguish unchanged, applied, mixed and conflicting content. Preserve unrelated edits and refuse to retry ambiguous changes. | Checked locally |
| E3 | A | Improve the desktop browser's recovery when a learned interaction encounters changed content. | Show that a safe change can be reviewed, ambiguity stops replay and an invalidated observation cannot authorize actions. | Checked locally |
| E4 | C | Improve source refresh and monitoring recovery through the real local intake paths. | Exercise interruption, duplicate observations, stale inputs and recovery against disposable sources. Verify project and actor isolation. | Checked locally |
| E5 | Lead | Improve evidence selection for connected answers and surface uncertainty. | Check competing evidence, omissions, stale inputs and irrelevant text. Preserve attribution, explicit model selection and refusal. | Checked locally |
| E6 | A | Extend assistant and voice coverage for engineering decisions and interruptions. | Exercise natural language through the daemon, including target changes and cancellation. Separate model consent, saving and actual execution. | Checked locally |
| E7 | Lead | Join the changes in a task that crosses client, project and evidence boundaries. | Exercise the changed entry points and read back state independently. Record unexecuted steps, fix failures and rerun only affected checks. | Checked locally |
| E8 | Lead | Review remaining gaps and reconcile the board. | Inspect the final tree, operation inventory and tracker. Record coverage, exact limits and next dependencies. Commit only on local main. | Checked locally |

## Ownership and follow-up

One lead coordinated three contributors. A handled Mac and voice, B handled supplied checks and C handled tracking and monitoring. The lead owns tests, fixtures, shared contracts, documentation and commits. Each row needs evidence from the affected code. A newly found gap gets a named owner and reproducer before closure. Review after each substantial batch and repeat the affected checks after corrections. Use synthetic data and loopback providers. Do not run the release suite.

## Results and limits

| ID | Observed result | Boundary |
| --- | --- | --- |
| E1 | [Studio](../test/delivery-reports.test.ts) resumed a Go checkpoint, appended an observation and refused a changed report. [The daemon](../test/goal-integration.test.ts) recovered the original save receipt after restart and rejected a moved epoch. | Checkpoints contain supplied records. They grant no permission to run, retry or approve. |
| E2 | Chrome and Studio exported identical full and remaining patches from a [disposable two-file project](../scripts/verify-todo.mjs). Git accepted both partial directions in check-only mode. A conflicting edit or replaced file invalidated the export. | No write to a real checkout. The comparison covers selected contents only. |
| E3 | [Mac tests](../mac/Tests/HarnessMacTests/ImportedRecoveryTests.swift) distinguished a unique replacement from a changed role, duplicate targets and conflicting identifiers. A reload invalidated the prior highlight. | Imported local HTML. A suggested replacement depends on the prior page in the teaching session. Foreground interaction and a real site still need observation. |
| E4 | [Tracking](../test/goal-integration.test.ts) withdrew missing files and gave restored bytes new citations. Another actor and another project could not read them. [Monitoring](../test/incident-envelope.test.ts) retained the remaining event allowance and rejected an altered schedule. A later overlapping window did not displace a full post-transition interval. | Selected local paths, supplied revision reports and token-free loopback subscriptions only. |
| E5 | [Connected research](../test/goal-integration.test.ts) rejected stale reviews, unquoted identifiers, changed units, dates and intervals. Chrome and Studio displayed exact evidence through an explicitly configured backup route. | Literal attribution does not establish that all conclusions follow from the passage. Model quality remains unqualified. |
| E6 | [Spoken command tests](../test/voice-connected.test.ts) invalidated a pending send and save and resumed the draft without another send. [Delivery commands](../test/voice-work.test.ts) read risks and retest needs and checked for changed requirements. | Synthetic transcripts and a controlled provider. No physical microphone trial. |
| E7 | The [Daylist exercise](../scripts/verify-todo.mjs) rejected a wrong result digest. The first change passed three visible tests but failed two independent tests. The correction passed both groups and both repeats. The daemon retained six observations with the private review. | A separate Node process ran predetermined fixture code. Rig evaluated the reports. |
| E8 | TypeScript, Swift, the [operation inventory](evidence/operation-inventory.json), tracker and local publication checks passed. The board still records **19/34**. | No release suite, production traffic, new human verdict or push. |

[Acceptance evidence](ACCEPTANCE.md#independent-engineering--21-december-2026) records the checked entry points. [The workflow guide](ENGINEERING_LOOP.md#recover-an-interrupted-check-review) describes how to use them.

## Dependencies that remain separate

- **F18 and F25** require a permitted deployment and cost limit, fresh independently reviewed cases, measured results and then an integrated trial on the qualified build.
- **F08 and F21–23** require independent managed-access and isolation review and explicit authority before enabling execution or applying a patch to a checkout. Local preparation cannot establish either capability.
- **F26–32** require approved live destinations, hardware and human observations. An automated Mac bridge check cannot establish foreground interaction.
- **F33–34** require the release checks and an owner decision. Keep publication disabled.
