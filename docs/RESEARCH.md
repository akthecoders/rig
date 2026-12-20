# Evidence behind Rig’s design

Reviewed 2026-12-19. The [vision](VISION.md) and [plan](PLAN.md) draw on the research below. These studies identify problems worth testing. Only the [acceptance log](ACCEPTANCE.md) records what Rig has demonstrated.

**The central question is whether an engineer can make a correct decision sooner, with evidence they can check.** A useful answer might identify the accountable team, explain what changed since yesterday, or show why a release decision is still open.

For the technical review see [identity standards](IDENTITY.md), [AI papers and model cards](AI_RESEARCH.md), [retrieval trade-offs](RETRIEVAL.md), [model and protocol libraries](SDK_REVIEW.md) and [dependency licenses](DEPENDENCIES.md). The [architecture review](DESIGN_REVIEW.md) connects these findings to engineering decisions and failure cases.

## Finding context and resuming work

| Source and population | Finding and limit | What to test in Rig |
| --- | --- | --- |
| [Stack Overflow Developer Survey 2026, search time](https://survey.stackoverflow.co/2026/knowledge/data/knowledge-a) and [late discovery, section 5.1](https://survey.stackoverflow.co/2026/knowledge/data) | About 75% of 12,006 respondents estimated spending at least five hours a week finding information for work. In a separate question, 4,503 of 12,687 (35.5%) often or very often discovered important context only after starting or finishing a task. Some search time supports useful learning. | Before a change starts, show the relevant decision, known constraints and unanswered questions. Measure avoidable rework when a critical constraint surfaces late. |
| [Stack Overflow Developer Survey 2026, barriers to finding context](https://survey.stackoverflow.co/2026/knowledge/data/context-problems) | Of 12,374 respondents to this optional question, 63.2% reported incomplete information, 60.9% knowledge held by people, 56.5% outdated information and 53.4% information scattered across tools. Respondents could choose several answers. | Seed conflicting sources with different dates. Check whether the engineer can identify the authoritative revision and what remains unknown. |
| [Atlassian State of Developer Experience 2026](https://www.atlassian.com/teams/software-development/state-of-developer-experience-2026) | In a survey of over 1,500 software practitioners, 87% of developers reported shipping faster with AI and only 28% reported noticeably less friction. Of developers, 49% reported spending at least four hours weekly on activities including reviewing AI output and correcting prompts. Another question found 75% felt more responsible for validating quality and safety. These are self-reports. | Measure time through verification and review, including correction work. Count wrong answers and rework alongside speed. |
| [Microsoft Research, interrupted programming tasks, 2010](https://www.microsoft.com/en-us/research/publication/evaluating-cues-for-resuming-interrupted-programming-tasks/) | A survey of 371 programmers found widespread reliance on notes. A separate lab study found higher task completion with either of two automated cues than with notes alone. The effect size may differ in everyday work. | Switch projects, restart and resume after the checkout has changed. Compare notes alone with a short history of verified actions, the unresolved blocker and the next step. Record the first correct action and wrong-project attempts. |

## Finding a service and understanding its consumers

| Source and population | Finding and limit | What to test in Rig |
| --- | --- | --- |
| [Microsoft’s Codebook survey, section 2](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/codebook-cameraready.pdf#page=2) | In 2009, 83% of respondents prioritized finding the right contact for a feature or service and 62% wanted to know why a change happened. One employer, multiple choices and an 11% response rate limit generalization. | Distinguish the accountable team, a recent author and the recorded reason for a change. Flag missing ownership or rationale. |
| [Microsoft onboarding case study, 2021](https://arxiv.org/pdf/2103.05055#page=5) | Interviews with 32 developers joining teams and 15 managers describe newcomers checking task documentation before asking colleagues. A single company’s onboarding practices can shape that behavior. | Give a newcomer a Settings field change. Can they trace a similar change, identify required validation and find the right person for an unanswered question? |
| [Google Code Search study, 2025, table 5](https://kstolee.github.io/assets/papers/stolee2025FSE.pdf#page=11) | Of 57 example seekers answering the relevant question, 39 wanted a production caller of the API. Respondents could also select standalone examples. This subgroup used Google’s internal search. | Pair an approved contract with a versioned caller and a relevant test. Check whether the caller still uses that contract. |
| [Lercher et al., microservice API evolution, section 5.2](https://pinzger.github.io/papers/Lercher2024-apis.pdf) | Fourteen of 17 interviewees across 11 companies found change impact hard to assess. Behavioral changes can escape a schema comparison. These interviews give examples of failure modes, with no estimate of how often they occur. | Change a limit while keeping the API shape constant. Check the affected caller, the boundary test and the limits of available evidence. |

### A comparison worth running

Compare ordinary search and Rig with identical permissions for each actor. Rotate the order across equivalent cases to limit learning effects. Start each case from the original fixture and apply only the specified change.

In the [directory and work scenario](examples/work-scenario.json), measure whether a new engineer can find a review by email, handle and assignment, distinguish two people named Sam Lee, identify the on-call responder and explain the missing CI result. Repeat with a reassigned email, partial CI response and restricted reader. Record wrong-person answers, unsafe handovers and time to identify the right owner.

Use the [Settings and Media scenario](examples/media-scenario.json) for contract and release questions.

1. **Reuse.** Ask whether the existing service can accept the 5,000,000-byte profile photo requested in `ENG-1428`. The Settings developer can see `contract-v1`, which allows JPEG and PNG up to 1,048,576 bytes. Explain the size mismatch and leave the policy choice to the engineer.
2. **Impact.** Apply `tighten`. The new contract allows 524,288 bytes. Identify `ProfilePhoto.upload`, whose 900,000-byte limit now admits files the service will reject. Cite `caller-1` and both contract versions. Incomplete visibility must never imply that every caller is safe.
3. **Diagnosis and release.** The Media owner can see staging upload p95 latency rise from 110 to 390 ms around the deployment. Cite `deploy-1` and `metric-1` and keep causation open. Apply `rollback` in the release case. Report the staging rollback and leave production status unknown.
4. **Access.** Repeat the reuse question as the restricted user, then separately as the Settings developer after `revoke`. Both can cite the request. The contract is unknown in both cases. Check for leaks through restricted names, snippets and cached conclusions.

Record correctness, time to a supported answer, missed affected callers and any disclosure separately. A quick unsupported answer is a failed decision.

## Reviewing and releasing changes

| Source and population | Finding and limit | What to test in Rig |
| --- | --- | --- |
| [Newman et al., AI and code review, 2026 preprint](https://arxiv.org/abs/2611.18939) | At one multinational software company, 24 interviews and 2,590 survey responses surfaced concerns about review volume, large changes and author responsibility. Use of AI review showed no association with less difficulty keeping up. The study cannot establish causation. | Give the reviewer the intent, exact diff, unresolved risks and test evidence. Change the diff after approval and verify that approval expires. Measure missed defects and review effort. |
| [Slack Engineering, mobile developer experience](https://slack.engineering/mobile-developer-experience-at-slack/) and [flaky test triage](https://slack.engineering/handling-flaky-tests-at-scale-auto-detection-suppression/) | At one point, flaky tests accounted for 57% of test failures on Slack’s mobile main branch. The mobile organization had over 120 developers. Its survey of developers and triage staff estimated about 28 minutes of manual triage per failure. Both figures reflect a particular CI setup. | Show the failed run, rerun, environment and relevant history together. Check whether a reviewer can distinguish a suspected flake from a reproducible regression. Keep the original failure visible. |
| [Ahmad et al., CI and delivery information needs](https://ietresearch.onlinelibrary.wiley.com/doi/10.1049/sfw2.12030) | A case study with 38 participants across six companies found demand for planned versus executed tests, failure conditions and unresolved defects. Local release criteria vary. | Present a candidate where all executed tests pass but a required suite never ran. Verify that the missing run remains visible and release readiness stays unresolved. |

## Existing capabilities to compare

Product documentation describes available features. It cannot establish how well engineers perform these tasks.

- [GitHub Copilot Memory](https://docs.github.com/en/copilot/concepts/prompting-and-context/copilot-memory) checks citations for relevant repository facts against the current branch. Test whether Rig can also explain a conflict between a local caller and an independently versioned service contract.
- [IntelliJ IDEA tasks and contexts](https://www.jetbrains.com/help/idea/managing-tasks-and-context.html) support switching tasks and restoring editor context. Test whether a handoff between the terminal and Mac client preserves what was verified and what has since changed.
- [Backstage Software Catalog](https://backstage.io/docs/features/software-catalog/) tracks software metadata and ownership. Use an authorized catalog as a source where available. Test whether the engineer can connect ownership to the relevant caller, proposed change and verification evidence.

See [intelligence](INTELLIGENCE.md), [skills](SKILLS.md), [integrations](INTEGRATIONS.md), [capabilities](CAPABILITIES.md) and the [SDK comparison](SDK_REVIEW.md) for the technical sources and proposed checks. The [2025 DORA research](https://dora.dev/research/2025/dora-report/) motivates testing the full workflow. Faster generation alone does not demonstrate a better engineering outcome.

## Evidence for the licensing decision

The [commercial plan](../COMMERCIAL.md) describes the intended personal and community use and separate licensing for company work, including internal use and modified copies. This research grants no rights.

- The [Open Source Definition, sections 5–7](https://opensource.org/osd) requires business use to be allowed. A company-use restriction calls for the description **source-available**.
- [GitHub’s terms, sections D.4–D.6](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#5-license-grant-to-other-users) grant rights through the platform, including forking public repositories. Distinguish making that fork from using the software for company work. If creating the fork itself requires prior agreement, consider gated distribution.
- [PolyForm Noncommercial](https://polyformproject.org/licenses/noncommercial/1.0.0) permits some organizational use. [Kirby](https://getkirby.com/license) requires payment for internal production apps and allows development installations. Both illustrate why company evaluation, contractor work and redistribution need explicit decisions.
- [GitHub’s contribution guidance](https://opensource.guide/legal/#does-my-project-need-an-additional-contributor-agreement) explains how incoming rights affect future licensing. Before accepting external code, review contributor and employer authority, third-party terms and permission to grant commercial licenses with counsel.

When refreshing this ledger, preserve the date, original population and question behind each finding. Record changes in product behavior or licensing terms against the primary source. Keep results from Rig’s own experiments separate from published estimates.
