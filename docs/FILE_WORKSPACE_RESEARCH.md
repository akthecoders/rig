# A file workspace inside Rig

**Design research · 20 December 2026.** Proposed extension to the [Adaptive Assistant](ARCHITECTURE.md#adaptive-assistant-architecture). No package, file permission, implementation or acceptance result changes here.

**Recommendation.** Build Files into Workspace. Rig owns the tree, tabs, navigation history, task context, private drafts and review. Evaluate CodeMirror 6 for the text surface shared by Mac and web. Give Studio the same file identities, line ranges, drafts and decisions through text commands. Keep the editor useful offline with no model running.

## From ticket to review

1. From the [5 MB ticket and 1 MiB contract](PLAN.md#adaptive-assistant-delivery), follow the cited caller into Files. Reveal its folder, highlight the exact range and show the revision and source of the contract. A missing contract leaves the target limit unresolved.
2. Open the boundary test beside the caller. Pin both tabs to this task. Edit the test privately or ask Assistant about selected lines. Preview exactly what would be shared with a permitted local model. Show proposed edits alongside the engineer's draft. Accepting a hunk changes only that draft.
3. Open **Changes** to compare every edited file with its captured base. Show whitespace, missing final newlines, omitted files and unrun checks. Distinguish the working copy from Git HEAD. Label persistence **Draft saved locally**. The checkout stays unchanged.
4. Switch to an incident and return after a restart. Restore tabs, cursor and draft after verifying access. If an external editor changed the test, show base, current file and draft. Let the engineer resolve it and review the new diff. A deleted or renamed file needs explicit reselection.

## One workspace across clients

| Client | Proposed experience |
| --- | --- |
| Mac | SwiftUI sidebar with Files and Changes. Host the source editor in a separate bundled web view following the [existing bridge](../mac/Sources/HarnessMac/DocumentEditor.swift). Grant WebKit read access only to its packaged assets. |
| Loopback web | Lazy tree, tabs, editor and collapsible Assistant. On small screens, switch panes and keep the location visible. Follow the [W3C tree pattern](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/) for arrow keys, typeahead and visible focus distinct from selection. Enter opens a file. |
| Terminal Studio | List a folder, filter by name, open a numbered entry, show lines, replace a range in a draft and review a unified diff. Provide plain output. Escape control characters in names, contents and patches. No shell interpolation. |

Use dark defaults and visible shortcuts for leaving the editor and returning to the tree. Open a source reference from an RFC without converting source into [rich document blocks](lld/DOCUMENTS.md). A citation binds a file ID, byte digest and range. Show a stale marker when the digest changes.

Tabs, focus and selection belong to each session. To continue on another client, explicitly reopen the same private task draft on the same device. The daemon checks the new session's access and issues fresh file handles. Unsaved keystrokes stay in the originating editor.

## Editor choice

- **CodeMirror 6 is the first candidate.** Its [state](https://github.com/codemirror/state), [view](https://github.com/codemirror/view), [commands](https://github.com/codemirror/commands) and [merge](https://github.com/codemirror/merge) projects declare MIT licensing. Evaluate a minimal bundle and both unified and split comparisons. Rig must compute the authoritative change independently of the displayed diff.
- **Monaco** is MIT and offers language services. Its [FAQ](https://github.com/microsoft/monaco-editor#faq) describes the worker restriction on local file pages. Rig's Mac editor loads a bundled file URL. Reconsider Monaco if language services justify another loading model.
- **Plain text** provides the baseline. Compare startup, memory, typing latency, composition, VoiceOver, keyboard escape and diff fidelity on the same fixtures. Reject a bundle that requires weakening the editor's [content policy](../ui/documents/index.html), loading remote assets or paying for an extension. Before adoption pin versions, inspect all transitive terms and include the new artifacts in [inventory and notices](DEPENDENCIES.md). No editor dependency has been approved by this research.

## File authority and review

Today the [checkout pin](../src/checkout.ts) checks directory identity. The [revision reader](../src/read-head.mjs) reads constrained Git metadata. Neither grants source access. The [RPC contract](../src/operations.ts) and [web allowlist](../scripts/web.ts) would need explicit additions.

1. **Start with a disposable fixture.** The daemon serves an immutable manifest of permitted files. For live folders require explicit project grants for listing, reading and retaining draft material. Bind opaque IDs to the principal, device, project, checkout generation and [task context](LOW_LEVEL_DESIGN.md#adaptive-assistant-contracts). Recheck each request and response. Hide names, counts, citations and drafts on uncertain or revoked access. Keep source, paths and drafts out of sync, logs and automatic indexing.
2. **Constrain reads.** Clients send IDs, never host paths. Page authorized entries only. Initially allow bounded, regular UTF-8 source files in selected roots. Exclude secrets, Git metadata, links, special files and ambiguous names. Preserve line endings and final newline exactly. Block unsupported encodings or sizes visibly. Treat source as inert text. Disable repository scripts, plugins and [Git filters capable of running commands](https://git-scm.com/docs/gitattributes).
3. **Prove containment per platform.** [Node warns about checking a path before opening it](https://nodejs.org/docs/latest-v24.x/api/fs.html#fsaccesspath-mode-callback). Require descriptor-relative resolution under the pinned root, reject link and mount escapes, verify the opened file and discard reads if identity or contents change. [Linux openat2](https://man7.org/linux/man-pages/man2/openat2.2.html) illustrates kernel-enforced constraints. Keep live browsing disabled on any platform without equivalent evidence.
4. **Separate review from application.** Version drafts against the exact base bytes and prior draft revision. A concurrent edit invalidates the preview. Applying changes requires the [separate worker decision](ROADMAP.md#separate-decisions), isolation proof and human confirmation of the exact targets and diff. Recheck grants and every base before application. A partial or uncertain outcome requires reconciliation without automatic retry.

## First proof

Use an unfamiliar fictional repository. Open the caller on Mac, edit a test, inspect the same draft in web and Studio, interrupt and resume. Compare the expected diff byte for byte and confirm an unchanged checkout. Change the file outside Rig, race a second draft save, relink the root and withdraw access during a read. Require conflict handling, no stale approvals and zero unauthorized disclosures. Check keyboard-only navigation and 200% zoom separately. These are proposed checks. [Human acceptance](ACCEPTANCE.md) remains unchanged.
