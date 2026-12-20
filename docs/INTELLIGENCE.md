# How Rig can improve with use

**Current implementation.** Rig preserves local evidence and ranks approved fictional [capabilities](../src/lab/catalog.ts) by exact match, topic, independently observed support and a bounded local preference. Repeated votes replace the prior vote. Changed support or a withdrawn grant invalidates old feedback. No model service or training pipeline runs. The remainder describes future extensions.

## Choose what should change

| Observed problem | First response | Evidence of improvement |
| --- | --- | --- |
| An upload API changed | Supersede the [knowledge record](KNOWLEDGE.md), refresh its index and invalidate dependent advice | A query returns the current contract with its source revision |
| The right tool was missing | Check access, catalog coverage, aliases and examples in the [capability catalog](CAPABILITIES.md) | All required eligible IDs enter the candidate set |
| Similar tools appear in the wrong order | Compare keyword search, hybrid search and a small reranker | More requests get the right first choice with fewer irrelevant results |
| The same verification step gets missed | Propose a focused [skill revision](SKILLS.md) and replay failures | More tasks pass independent checks |
| A model repeatedly misreads a stable format | Try a parser, clearer schema and examples, then evaluate a narrow adapter | Fewer unsupported claims on unseen sources |

Capture corrections, rejected suggestions, verified outcomes, reversions and missed results with project ID, source references and the versions involved. Deduplicate repeated observations of the same event. A click, queue completion or model rating alone cannot establish correctness. Review errors by category, turn confirmed mistakes into regression cases and replay them on each proposed change. Keep private feedback local by default. Sharing, inference, evaluation and training each need their own permitted purpose and data scope.

For example, suppose Rig suggests asking the author of the latest change about an incident. A responder corrects it to use the current on-call rotation. Verify the catalog binding and shift window, then test shift changes, a missing schedule and an unrelated contributor. Improve the routing rule without memorizing a person's name.

## Optional inference boundary

The daemon and control plane enforce identity, project scope, current access, capability grants and version constraints. Apply these filters **before retrieval**. Recheck before display, persistence and any later action. Exclude unknown or revoked access. Derived indexes, cached results and feedback inherit source restrictions and expire on access changes.

| Operation | Bounded model input | Valid output |
| --- | --- | --- |
| Embed | Approved query or passage for one authorized index generation | Vector of the expected dimension with finite values and the exact model version |
| Rank | An approved query and a short list of eligible descriptions with opaque IDs | Scores for supplied IDs only, or abstention |
| Extract | An approved excerpt from one versioned artifact | Typed draft claims with source IDs, revision and precise supporting spans, or unknown |

Parse structured Git, API and test records directly. For prose, validate the schema and resolve each span against the supplied revision. A valid span can still be irrelevant. Review semantic support and contradictions before promotion. [ALCE](https://aclanthology.org/2023.emnlp-main.398/) demonstrates why citation quality deserves independent measurement.

See the [research and model shortlist](AI_RESEARCH.md) for embeddings, reranking, entity extraction, private summarization, redaction and time-series forecasts. [Retrieval](RETRIEVAL.md) combines deterministic access checks with optional model suggestions. Suitability, latency and cost need local measurement.

Keep raw notes, paths, transcripts, credentials and unapproved artifacts on device. Never forward a restricted query simply because the server is private. Run permitted inference without tool access, cross-project memory or payload logging. Bound request size, concurrency and time. On timeout, malformed output or insufficient evidence, retain authorized deterministic results or report unknown. Never silently switch to an external provider.

## Low-cost comparison

Use disposable fixtures and freeze labels before scoring. [ToolRet](https://aclanthology.org/2025.findings-acl.1258/) found weak tool retrieval can reduce downstream task success. [Liu et al.](https://aclanthology.org/2026.findings-aacl.60/) found a retriever tuned on one source could miss nearly all targets on another. Hold out an entire team's phrasing and newer artifact revisions.

1. Prepare 100 synthetic requests across two teams. Include similar names, multiple required tools, no eligible match, contradictory evidence, stale versions, malicious instructions and revoked access. Label acceptable IDs, mandatory checks, supported claims, forbidden disclosures and expected abstentions.
2. Compare exact and keyword matching, then keyword plus embeddings, then reranking the same top ten hybrid candidates. For extraction, compare a parser alone with the parser plus constrained drafts. Keep budgets and test inputs fixed. Score realistic end-to-end tasks with independent fixture checks.
3. Count how often the top ten candidates contain every required tool and how often the top three retain them. Report first-choice accuracy, correct abstentions, missed supported claims, unsupported claim rate, task pass rate, p95 latency, peak memory and cost per successful task. Break down results by team and failure type. Review changed outcomes in pairs. With few or inconsistent wins, expand the sample before switching.
4. Block promotion on any observed unauthorized exposure, stale approval reuse or automatic publication of unsupported claims. Require a reproducible improvement over the simplest viable baseline within agreed cost and latency limits. Compare in shadow mode with permitted inputs and no side effects before enabling suggestions. These are proposed checks, with no recorded pass yet.

## Optional fine-tuning and rollback

An offline [parameter-efficient adapter such as LoRA](https://huggingface.co/docs/peft/en/methods/overview) is one research option. Treat a private model as a separate future product decision. See [development models](MODEL_SELECTION.md) for the tools used to design and build Rig.

Keep changing project facts and permissions in revocable records. Consider offline tuning only for persistent ranking or extraction errors after the comparisons above. Require explicit training approval, a provenance manifest, permitted audience, retention limits and independently reviewed labels. Prefer synthetic examples and difficult near misses. Exclude raw private traces and evaluation cases. Never update weights from live sessions.

Pin the dataset, base model, adapter, prompt, schema, index and evaluation report. Test for cross-team leakage, regressions and incorrect refusals. Require human release review. Allow operators to disable either model independently and restore a compatible, previously verified configuration. If training permission is withdrawn, quarantine affected derivatives and restore a clean version. Deleting an index entry cannot remove learned information from weights. Rebuild only from permitted data and re-evaluate before reuse.
