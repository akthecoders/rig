# Dependency limits and existing inventory

**Owner clarification • 19 December 2026.** Free open-source software is allowed after checking the specific version, its dependencies and terms. Rig must work without paid libraries, comment services, subscriptions, model accounts or other paid requirements. A free tier of a hosted service is a separate operating dependency. Keep document editing, anchored discussions and review inside Rig. No external comment platform or HTML document export.

The [HTML document review](DOCUMENT_REVIEW.md) uses original HTML, CSS and JavaScript with built-in browser features and fictional data. No third-party editor, external fonts, icon packs, CDNs, accounts, network calls or installs. Suggested edits are scripted locally. Replies are entered by the reviewer. The browser and operating system have separate terms.

The [D01–D15 baseline](decisions/README.md) retains D11's open-source SDK choices for local fictional tests and D12's optional pgvector comparison. D15 excludes mandatory paid third-party subscriptions. Verify a no-fee path for each supported configuration before approving it. [Rig's own distribution plans](../COMMERCIAL.md) remain separate and unresolved.

## Optional local inference

`--audio-only` uses the checked Whisper runtime with local playback and skips the llama.cpp runtime and Qwen weights. `--no-voice` skips both runtime checks. Use `--voice` for both local speech and text inference.

The optional [Codex comparison](ACCEPTANCE.md#f18) used a developer-installed CLI and an existing account with synthetic material. There is no Codex dependency in the shipped runtime, launcher, normal tests or [offline report checker](../scripts/check-codex-evidence.mjs). Running a new model comparison requires a separate approved account and may consume provider quota.

The standard installation uses the pinned npm dependencies and no inference service. The optional Mac experiment verifies local [llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/LICENSE) and [whisper.cpp](https://github.com/ggml-org/whisper.cpp/blob/master/LICENSE) binaries. Both projects use MIT licensing. [Whisper base.en](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-base.en.bin) and [Qwen3 0.6B](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF) have MIT and Apache-2.0 model terms respectively. macOS supplies speech synthesis and the sandbox. These OS facilities are platform dependencies and are not bundled. The [installer](../install) uses published [Node archive hashes](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt).

The optional [Whisper worker](../scripts/whisper-session.c) builds with the system C compiler and the installed, pinned release of whisper.cpp. The launcher checks CPU and BLAS plug-in digests and verifies the private model copy. A missing compiler or unsupported backend selects the existing CLI before submitting any audio. The helper starts a fresh recognition state per utterance and exits after 55 idle seconds. The [voice design](ENGINEERING_LOOP.md#voice-interaction-design-and-measurements) uses Freefall as a reference. No Freefall code, new runtime package, screen-capture permission or hosted service was added.

The optional [neural speech adapter](../scripts/natural-voice.ts) uses [Kokoro 82M](https://huggingface.co/hexgrad/Kokoro-82M) and the [pinned ONNX model, tokenizer and voice files](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/1939ad2a8e416c0acfeecc08a694d14ef25f2231) marked Apache-2.0. The [isolated helper](../scripts/kokoro.py) uses the installed Python.org 3.13 runtime, [ONNX Runtime](https://github.com/microsoft/onnxruntime/blob/main/LICENSE) 1.32.0 (MIT) and [NumPy](https://numpy.org/doc/2.3/license.html) 2.3.5 (BSD and third-party notices). The ONNX installation also declares FlatBuffers, Packaging and Protobuf. The phoneme converter is a separate installed [eSpeak NG 1.52.0](https://github.com/espeak-ng/espeak-ng/blob/1.52.0/COPYING) executable under GPLv3. No Python packages, eSpeak binaries, operating system voices or weights are bundled in the checkout. Redistribution would require a separate dependency and notice review.

`make voice-natural` checks the pinned Apple Silicon binaries and fetches the four model assets into `~/.cache/rig/kokoro-v1`. It never installs a runtime or replaces a mismatched file. The check pins key native files, not every Python module or system library. The local neural worker runs with network and file writes denied. It retains model weights for up to 55 seconds idle, then exits. Model inputs travel by stdin and generated WAV returns in memory. A new voice profile with no verified Kokoro pack uses the system voice. A saved unavailable Kokoro route stays disabled until the user changes it or restores the verified files.

The offline comparison used [all-minilm](https://ollama.com/library/all-minilm:latest) and the [MiniLM reranker](https://huggingface.co/sinjab/ms-marco-MiniLM-L6-v2-F16-GGUF) under Apache-2.0 and [BGE small](https://huggingface.co/CompendiumLabs/bge-small-en-v1.5-gguf) under MIT. [The runtime manifest](../scripts/private-runtime.ts) pins file digests. Model weights and runtimes are separate from the npm inventory. No inference subscription is required. Distribution of a combined product needs its own notice and provenance review.

## Evidence in the repository

The [manifest](../package.json) pins the MCP client, core and server, the AI SDK and OpenAI-compatible adapter, Zod, ProseMirror, Lit and pg. The daemon uses the pinned TypeScript 6.0.3 compiler (Apache-2.0) at runtime for [private draft checks](ENGINEERING_LOOP.md#check-types-across-files). Type definitions and esbuild remain development dependencies. [The server lock](../server/package-lock.json) keeps only the pg tree in the disposable control-plane image.

On the verified Darwin arm64 checkout there are **100 locked npm packages** including 70 runtime and 30 development entries. 75 were installed, 25 were platform-specific skips and all 14 server entries match the root lock. [The inventory](../dependency-inventory.json) records hashes and editor contributors. [Third-party notices](../THIRD_PARTY_NOTICES.txt) include installed package terms. The inventory uses companion-project license texts for three packages. The installed manifests and lockfile agree. None of these packages contributes bytes to the checked-in WebKit bundle.

- `@ai-sdk/provider-utils@5.0.96` points to the same project as `ai`. The Apache-2.0 texts from `ai`, `@ai-sdk/provider` and `@ai-sdk/gateway` match byte for byte. Keep the separate converter and source notices.
- `@lit-labs/ssr-dom-shim@1.6.0` includes Google copyright and BSD-3-Clause headers. The full texts in `lit` and `@lit/reactive-element` match.
- `@esbuild/darwin-arm64@0.28.2` identifies the platform binary for the same-version `esbuild` wrapper, which carries the MIT text.

The preview excludes installed dependencies and development binaries. Verify the precise publisher revisions and notices before redistributing those packages.

Run `npm run bundle` after modifying the editor. Run `npm run inventory` to compare installed metadata and the packaged WebKit resources. `node scripts/inventory.mjs` regenerates artifacts for an intentional dependency or packaging change. The inventory covers this platform. Runtime, OS layers, native frameworks and final release packaging require separate review.

The [registry](../src/registry.ts) uses Node's built-in `node:sqlite`. The [Mac package](../mac/Package.swift) declares no external Swift package dependency. No model weights or vector extensions are bundled. The original disconnected tracker demo remains independent of the product bundle.

## Proposed libraries and platform research

The references below record design choices and alternatives. Check exact versions, dependency trees, notices and any service costs before adoption. The [SDK review](SDK_REVIEW.md) describes tests against local scripted endpoints. Design acceptance grants no build or distribution approval.

| Component | Evidence and consequence |
| --- | --- |
| [ProseMirror and Lit](DOCUMENT_REVIEW.md#research-and-selection) | Bundled in the Mac document surface. Core editor packages declare MIT and Lit declares BSD-3-Clause. Preserve notices, verify the full package set and keep discussion storage in Rig. See the verified resource inventory above. |
| [Vercel AI SDK Core](https://github.com/vercel/ai/blob/main/LICENSE) | `ai@7.1.15`, `@ai-sdk/openai@4.0.141` and `@ai-sdk/openai-compatible@3.0.109` declare Apache-2.0. The core [manifest](https://github.com/vercel/ai/blob/main/packages/ai/package.json) includes gateway support. Select only the necessary adapter, bind the scripted local endpoint explicitly and reject unintended traffic. No hosted gateway or account required. |
| [Official MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/LICENSE) | The client, server and core v2.6.0 packages declare Apache-2.0. Check the MIT transition and separate CC BY 4.0 documentation terms. The broker tests use fictional loopback providers. |
| [Pi](https://github.com/earendil-works/pi/blob/v1.10.0/LICENSE) and [OpenAI Agents JS](https://github.com/openai/openai-agents-js/blob/main/LICENSE) | MIT alternatives. The [SDK decision](SDK_REVIEW.md) rests on who owns actions, persistence and credentials. |
| [SQLite core](https://sqlite.org/copyright.html), [PostgreSQL](https://www.postgresql.org/about/licence/) and [pgvector](https://github.com/pgvector/pgvector/blob/master/LICENSE) | SQLite describes its core as public domain. PostgreSQL and pgvector publish the PostgreSQL License. Images and extensions have separate inventories. |
| [Node.js](https://github.com/nodejs/node/blob/v24.x/LICENSE), [TypeScript](https://github.com/microsoft/TypeScript/blob/main/LICENSE.txt) and [Git](https://github.com/git/git/blob/master/COPYING) | Node includes MIT and bundled third-party notices. The separate TypeScript compiler declares Apache-2.0. Git is an independently installed command in the pilot. Bundling Git would add a GPLv2 review. |

Review questions include [Apache 2.0 §4](https://www.apache.org/licenses/LICENSE-2.0), changed files, NOTICE contents, copyright texts and source availability. Preserve existing upstream notices.

## Costs and separate agreements

- **Containers.** The optional fixture previously used Docker Desktop. Its [subscription agreement §4](https://www.docker.com/legal/docker-subscription-service-agreement/) raises organization-specific cost questions. Keep Desktop optional. Evaluate [standalone Docker Engine](https://docs.docker.com/engine/) separately, including image terms. A different runtime still needs its own [safety review](SECURITY.md) and compatibility evidence.
- **Mac.** [Swift](https://www.swift.org/legal/license.html), [Xcode and Apple SDKs](https://developer.apple.com/support/terms/) have separate terms. [Developer ID signing and notarization](https://developer.apple.com/macos/distribution/) may involve program fees. Native packaging remains outside this review.
- **Inference.** [API billing and ChatGPT billing are separate](https://help.openai.com/en/articles/9039756-managing-billing-settings-on-chatgpt-and-the-api-platform). Access to a coding client grants no general right to embed its subscription. An approved endpoint may have usage fees, data restrictions or enterprise terms. Self-hosting has compute and operating costs. Verify [weight licenses](AI_RESEARCH.md), tokenizers, serving libraries, accelerator drivers, data rights and terms for each exact artifact.
- **Connectors.** An MCP implementation license covers neither a company's data nor the service it exposes. Review allowed processing, caching, redistribution, rate limits and API access independently. The fictional lab must require no enterprise accounts.

## Evidence required before distribution

For each source archive, CLI, native app, worker, server image and optional model pack, record the exact revision, digest, platform, included files, dependency tree, license, copyright and modification status. Generate a software bill of materials and notices from the shipped artifact, including native binaries and operating-system layers. Check required source offers, redistribution, trademarks and contributor rights with counsel. Block a package on unresolved or incompatible terms. Repeat on updates.

The npm count above is reproducible from the external entries under `packages` in the lockfile. It does not cover future transitive packages, container packages, linked Mac frameworks or model bundles. Review the actual release contents before making any cost or license promise.
