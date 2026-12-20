# How Rig should adapt to an engineer

**Design research · 20 December 2026.** Give Rig a recognizable voice, continuity across interruptions and good judgment about when to speak. Let people change its behavior. Every description of what Rig knows or is doing should have a verifiable source. The [review prototype](previews/assistant-study.html#memory) uses fictional history. The subsequent [local counters and voluntary contributions](ENGINEERING_LOOP.md#who-learns-what) cover a limited subset. The [broader learning design](ADAPTIVE_AGENT.md#how-learning-spreads) remains under review.

## A day with two engineers

Meera works on a Relay feature. A page interrupts her. Rig keeps the unfinished test and opens the incident in its own task. Meera likes to inspect telemetry before drafting an update. At the end of the investigation, a quiet inbox entry offers “You opened the source details first in three Relay incidents. Expand them next time?” She can try it once, keep it for Relay, dismiss it or stop suggestions. The next page still shows the timeout and stale build even if she prefers short answers.

Arun is on the Atlas team and covering Relay. His preferences are independent. He sees the reviewed Relay runbook and the release references that his current assignment permits. He never receives Meera’s activity history or unsent text. If they discover a better procedure, they can submit a new, sourced runbook revision for team review. When Arun’s rotation ends, his access is checked again before any result appears, including in speech, search counts and reminders.

Meera returns to the feature. Rig shows “You changed the boundary test. CI ran against an older commit. Resume at the failing case?” Each statement links to the corresponding edit, run or checkpoint. If there is no evidence about intervening changes, Rig says when it last checked and offers a fresh read. It does not invent a background investigation.

## Evidence and limits

These studies motivate design choices. None establishes the performance of Rig.

| Research | Finding and implication |
| --- | --- |
| [Parnin and DeLine, Evaluating Cues for Resuming Interrupted Programming Tasks](https://www.microsoft.com/en-us/research/publication/evaluating-cues-for-resuming-interrupted-programming-tasks/) | A survey of 371 programmers and a separate laboratory study examined resumption. Both automated cues doubled completion success relative to notes alone in the lab. Participants preferred chronological code snippets. Offer the last edit, intervening changes and exact next step. |
| [Kuo et al., Developer Interaction Patterns with Proactive AI](https://arxiv.org/abs/2601.10253) | A five-day study with 15 developers examined 229 interventions. The authors report 52% engagement at workflow boundaries and 62% dismissal mid-task. These are different measures from one setting. Test timing at handoffs, after reviews and on return. Keep routine suggestions quiet during typing. |
| [Pu et al., Assistance or Disruption?](https://arxiv.org/abs/2502.18658) | In an 18-person experiment, proactive help improved efficiency and also interrupted work. Visible presence and task context helped mitigate disruption. Use explicit progress, evidence and Stop controls. |
| [Configurable AI Coding Assistants](https://kairos.jetbrains.com/research/publications/configurable-ai-assistants) | A survey of 56 professionals and seven design sessions favored many task controls over persona settings. Prioritize response length, source visibility, timing and uncertainty. |
| [Cohn et al., Believing Anthropomorphism](https://arxiv.org/abs/2405.06079) | In a 2,165-person simulated assistant experiment, speech with text increased human-like impressions and perceived accuracy. Voice should convey the same caveats as text. Perception provides no evidence of correctness or consciousness. |
| [PrefEval](https://arxiv.org/abs/2502.09597) and [LongMemEval](https://arxiv.org/abs/2410.10813) | The former evaluates 3,000 preference and query pairs. The latter tests updates, reasoning across sessions and abstention among five skills. Long conversations alone are unreliable memory. Keep explicit, scoped, replaceable settings. Test changes of mind and missing evidence. |
| [OP-Bench](https://arxiv.org/abs/2601.13722) | The authors evaluate 1,700 cases covering irrelevant recall, repetition and sycophancy. Include cases where the right behavior is to ignore a preference or disagree with a preferred explanation. |
| [Collaborative Memory](https://arxiv.org/abs/2505.18279) | A proposed framework separates private and selectively shared memory and tracks provenance under changing access. Apply those ideas to the existing [knowledge review](KNOWLEDGE.md) process. A model-generated summary cannot widen access. |
| [PrivacyLens](https://papers.neurips.cc/paper_files/paper/2024/file/a2a7e58309d5190082390ff10ff3b2b8-Paper-Datasets_and_Benchmarks_Track.pdf) and [MuPPET](https://arxiv.org/abs/2606.23217) | Action-based tests expose failures even with privacy instructions. Multi-party conversations add audience risk. Filter before generation and verify each destination independently. Never use a model as the access-control mechanism. |

## What gets remembered

| Scope | Who controls it | Example and retention |
| --- | --- | --- |
| Current turn and task | Local session | “Show all logs this time.” Expires on session end. Current grants still apply. Existing task drafts have their own independent retention. |
| Suggested preference | Local principal, device, organization and project | Coarse counts of eligible, consented interactions. Expire on a rolling window, clear on reset or loss of access. Never synchronize these counts. |
| Confirmed preference | Same private scope | A versioned enum such as incident evidence expanded. Visible in Memory with its scope, reason, last change and controls to edit, pause or forget. No automatic portability across employers or devices. |
| Engineering knowledge | Reviewed artifact and its authorized audience | A runbook, decision or finding with citations, owner, revision, applicability and expiry. Only explicitly promoted records reach a central service. |
| Policy and access | Organization and project authority | Membership, permitted actions, mandatory controls and source restrictions. A preference cannot change any of them. |

For a new user, start with useful defaults and offer explicit choices. Provide **Quiet**, **At a pause** and **On call** as personal delivery settings. Quiet suppresses optional nudges. Mandatory paging follows the organization's configured path and remains visible. On call changes ordering and presentation only. The user can always request help.

## Learning loop

1. **Ask before observing.** Pattern learning starts off. With consent, count a short allowlist of Rig events such as opening evidence before composing an incident update, choosing a time range or choosing a focused test view. Never capture keystrokes, screen images, voice recordings, unrelated app use, source text or browsing history. Do not infer mood, competence or productivity.
2. **Count independent opportunities.** An eligible incident where evidence was available counts once per task, including when the user leaves it closed. Exclude walkthroughs, automation, defaults Rig applied, retries, duplicate cross-client events and abandoned tasks. Keep enough local provenance to remove a revoked contribution. A denied source never becomes a negative example.
3. **Propose sparingly.** As a testable starting rule, suggest a presentation choice after at least three matching tasks on two days and at least 75% of eligible tasks over 30 days. Put one suggestion in the inbox at a natural pause. Recheck evidence before showing the reason. A dismissal suppresses that suggestion for 30 days. These numbers are proposed parameters, independent of the studies above.
4. **Keep the engineer in control.** Show the reason, scope, expected change and alternatives. A one-time choice expires. A durable change requires confirmation. A conflicting instruction for today wins for this task. An explicit correction replaces the stored preference. Never turn silence, success or a model guess into consent. Keep navigation and keyboard shortcuts stable.
5. **Forget completely within the live system.** Stop learning immediately on opt-out. Provide separate controls to erase observations and saved settings. Invalidate dependent proposals, views, prompts and caches. Prevent resurfacing from stale sessions or restored snapshots. Document retention for backups separately. Deleting a personal preference never deletes a team's approved runbook.

Apply current policy, audience, grants and evidence validity before any ranking. Among allowed presentation choices, apply an explicit current instruction, then the saved project preference, then the default. Unconfirmed patterns can create a question only. A short answer must still disclose a failed check or missing source.

## Presence that engineers can verify

Give Rig a consistent voice and a small set of event-driven states. Idle means microphone off. Listening requires a visible user-started voice session. Reading shows the actual source count and a cancel action. Waiting names the decision and shows its precise effect. Interrupted or disconnected includes the last confirmed step. Offer text equivalents and reduced motion. Keep every consequential approval outside assistant control. The [Mac interaction proposal](APP_CONTROL_RESEARCH.md) applies these rules to navigation.

Favor useful initiative over anthropomorphic claims. Say “Two checks finished while you reviewed the design” only when the run record supports it. Never claim feelings, private thoughts, surveillance or work done while the daemon was unavailable. A friendly tone must leave room to disagree, show uncertainty and ask for a missing fact.

## Local and central responsibilities

Use the existing TypeScript daemon and local SQLite for scoped counts, reviewed settings and resolution. In a central deployment, check current membership and project grants with the authority before exposing protected derivatives. Offline clients may continue independent local work. They must withhold protected content on unknown access. Each recipient of a shared answer must be eligible for its evidence, or receive a separately reviewed version with a suitable audience. The server receives no personal activity feed, individual rankings or private draft contents by default.

An optional local model may summarize selected evidence. Start with deterministic preference resolution and compare it to a small local classifier for ranking eligible suggestions only if the simpler approach misses useful cases. Use synthetic examples and held-out teams. The central server does not need per-person model training, a vector database or a continuously running inference process to implement this design. [Model adoption and training](ROADMAP.md#separate-decisions) need separate decisions.

## How to decide whether it helps

- Compare the current baseline, explicit preferences only and confirmed pattern suggestions on the same held-out scenarios. Vary engineer, project, incident, order and task IDs. Keep fictional histories separate from later consented human studies. Compare against a quiet baseline and include tasks where no personalization should occur.
- Measure time to the first **correct** resumed action, correct source selection, stale claims, unwanted interruptions per task, ignored suggestions, corrections, reversals and missed mandatory incidents. A click alone is inconclusive. Require better task outcomes without worse error rates or more interruptions before expanding the rollout.
- Test an unfamiliar engineer, a second team with opposite preferences, identical ticket IDs in two projects, revoked sources, offline mode, shift handover, offboarding, rejoining, malicious page text and voice interruption. Verify that private preferences stay private and approved artifacts survive departure. Require zero observed unauthorized disclosures, unapproved actions, revived deleted preferences or hidden mandatory warnings in the evaluation set.
- Compare the [file workspace](FILE_WORKSPACE_RESEARCH.md) with ordinary draft review. Test [Guide and Act](APP_CONTROL_RESEARCH.md) separately against controlled fixtures. These experiments do not close existing [human acceptance items](ACCEPTANCE.md).
