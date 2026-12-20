# Choosing development and review models

**Inventory date • 19 December 2026.** Codex leads the design and is responsible for integrating work. The owner permits OpenCode as an optional development client if it can be invoked directly. Neither client is required to run the local Rig prototype. The [current approval phase](../GOVERNANCE.md) applies to every tool and model.

## Adaptive implementation team

**20 December 2026.** The owner chose one integration lead and three rotating contributors. [Current model assignments](ADAPTIVE_EXECUTION.md#model-assignments) and [per-batch responsibilities](ADAPTIVE_EXECUTION.md#parallel-ownership) supersede the historical inventory for this plan. Codex listed GPT-6.3 Astra, GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Terra and GPT-6 Luna among the available models. Verify the current inventory again at execution. The lead owns integration, tests and documentation. These are development choices. They do not select a runtime provider for any engineer.

## Delegation for study 05

On 20 December 2026 the owner requested efficient use of smaller Codex models. In this session GPT-6.2 Sol reviewed the standalone prototype for scope and draft handling. GPT-6 Luna checked the file and browser proposals against project boundaries. The lead checked the findings, integrated changes and verified affected interactions. Use this split for similar work when the models are available. Reserve architecture, authority decisions, unresolved conflicts and final review for the lead. Check the local model list each session. These are development assignments. They add no runtime model to Rig and establish no measured cost saving.

## What was verified

The Codex model picker catalog included GPT-6.3 Astra, GPT-6.2 Astra and GPT-6.2 Sol. A CLI inventory from the project root confirmed OpenCode v2.6.4, its model list and a noninteractive `run` command with explicit model, agent and JSON output options. The catalog listed 421 provider/model routes across six providers. Some represent the same underlying model, variants or moving aliases. The snapshot describes one environment and can change.

| Candidate route observed | Proposed role |
| --- | --- |
| Codex GPT-6.3 Astra or `openai/gpt-6.3-astra` | Lead architecture, detailed design, difficult implementation and final review of correctness-critical decisions |
| Codex GPT-6.2 Sol or `openai/gpt-6.2-sol` | Bounded implementation and test work after approval, independent consistency checks |
| `openrouter/anthropic/claude-opus-5.5` | Candidate for a second opinion on the same synthetic design and acceptance cases |
| `google/gemini-4-carbon` | Alternative candidate for an independent review of the same inputs |

The local catalog and command help establish route names and invocation support. They do not establish subscription entitlement, successful inference, remaining quota, prices, retention terms or relative quality. No model request was made by the inventory check. Recheck `opencode --version`, `opencode models` and `opencode run --help` locally when needed. Do not store provider configuration or credentials in the repository.

## Quality first

1. Start consequential work in GPT-6.3 Astra with high or extra-high reasoning. Reserve smaller models for bounded checks where an observable test can reject bad output. See [OpenAI's selection guide](https://developers.openai.com/api/docs/guides/model-selection).
2. Seek an independent assessment with a fresh context and the same inputs. Running the same model through a second client does not provide model diversity. When another route is appropriate, first establish supported access, permitted data handling and acceptable cost. A synthetic probe can verify one route without sharing the repository.
3. Evaluate reviewers on the same fictional cases. Include a change that keeps a schema but breaks a caller, evidence revoked after ranking, a stale diff and an interrupted action. Ask for evidence, severity, a falsifiable check and residual uncertainty. Score actual issues found, false positives, missed access boundaries and reproducibility before latency and cost.
4. Keep review sessions read-only and bounded. Do not enable automatic permissions, launch overlapping writers or assume a selected agent name enforces isolation. Keep company data, credentials, local paths, raw traces and unapproved code out of external requests. Use Codex alone if no alternative route qualifies.
5. Resolve disagreements against source, invariants and test evidence. Record rejected recommendations with reasons. A model vote cannot override access checks, owner approval or a failed test.

Rig's future [optional private inference](INTELLIGENCE.md) is a separate product design. Development account access does not authorize routing end-user data to that provider or deploying a model.
