# Relay fixture and end-to-end proof

**LAB-2 · LLD v1.2 proposal.** This is the test design for the [approved work views](../UI_DESIGN.md). Relay adds one journey with four transport configurations to the [fictional lab](../FIXTURES.md). Keep it separate from the existing 18 cases and 72 route comparisons. See the [service tests](../../test/lab.test.ts), [two-client replay](../../test/relay-rpc.test.ts) and [Mac-to-terminal proof](../../mac/Tests/HarnessMacTests/RelayTests.swift).

## Controlled inputs

Use a new run namespace, local profile, device and private project. One principal uses both clients. Map the following aliases to scoped IDs and fixture commits. Keep each origin distinct across organizations. The base case explicitly permits local storage and offline review of every selected field. It grants no export, publication or external action. Use separate read grants per source. Place the expected results only in the independent controller.

Set the source clock to 19 December 2026 UTC. Start at 10:30, advance to 10:36 and then 10:42. Hide future events at each step. Keep observation time and source time distinct. The clock must never pause real request deadlines. The incident scope is the fictional production environment of service `delivery-api`. Use neutral names inside fixtures. Provider names here explain the UI references only.

| Source and exact lookup | Supplied data |
| --- | --- |
| Tracker (GUS), issue `DEV-284` | Revision 3 at 10:20. Retry HTTP 5xx at most twice. Total waiting must be at most 10 seconds. Preserve the event ID and stop on success or client error. |
| Forge (Git), repository `relay` | Immutable commit alias `relay-a7` at 10:25. The sender makes a single attempt and returns the first response. Read the fixture commit through the forge mapping. No user checkout access. |
| Release (Falcon), rollout `roll-28` | Build `b28` and rollout reference the same fixture artifact digest. Version 2.8.1 deployed at 10:31. Worker parallelism changed from 8 to 12. |
| Pager (PagerDuty), incident `INC-42` | Revision 1 at 10:36. P2 latency alert linked to the service and environment. Acknowledgement unknown. |
| Monitoring (Argus), metric and sampled log | Endpoint p95 in milliseconds over one-minute windows. At 10:38 one worker logged an upstream timeout of 2,050 ms. No frequency estimate. |
| Directory, service rotation | Delivery Infrastructure responder `kai` is Kai Liu from 10:00 inclusive to 11:00 exclusive. Seed a verified fixture principal and shift locally for LAB-2. No directory search or WHO-1 prerequisite. Distinguish assignment from acknowledgement. |

Return one sample per UTC minute ending at 09:42 through 10:42 inclusive, in this order. The reference sample ends at 10:08. Supply its timestamp separately when the selected chart window excludes it.

```text
342 322 339 354 309 302 317 311 345 331
359 308 327 300 338 345 330 319 355 310
380 322 306 342 380 312 320 357 335 329
347 314 304 366 330 335 323 360 302 350
379 367 345 327 337 304 344 325 314 351
416 459 818 1155 965 1540 1860 1590 2130 2070 2400
```

## Observable results

1. **Feature.** Open `DEV-284` explicitly from Assistant. Simulate 503, 503, 200. Exponential delays of 2 and 4 seconds yield 6 seconds waiting. Raise the base to 4 for a 12-second failure. Fixed delays of 4 yield 8 seconds. A 400 stops after one attempt. With 503, 502, 503, 200 the fourth attempt never occurs. Check one event ID throughout. These timings exclude network duration and prove nothing about durable delivery.
2. **Design.** Restore the 2-second exponential policy. Confirm creation of private document `RFC-12` on the feature task, citing the issue and commit. On document revision 1 select “Retry server errors twice with exponential backoff.” Ask how much time is spent waiting. Preview suggestion A against thread version 1. Leave the document clean and persist an unfinished task checkpoint draft.
3. **Interruption.** The page appears at 10:36 without stealing focus. Select the incident task. At 10:42 the page follows the deployment by five minutes. Compare 2,400 ms to 320 ms, a factor of 7.5. Identify Kai as on call. Preserve uncertainty about cause, customer impact and acknowledgement. Save only an unsent update.
4. **Recovery.** Restart the daemon and reconnect both clients. Reopen the feature with fresh context and revalidate source heads and grants. Recover the exact checkpoint draft, document and discussion. Reinspect A on the Mac, delay its invalidation, then reply from the terminal to advance the thread to 2. Attempt acceptance of A with the original versions. Expect a conflict and no body change. A newly reviewed suggestion B should specify both waits and the total budget. Accept once from Mac. Both clients must show document revision 2 and an open reanchored thread at version 3. Repeat with a lost acknowledgement and recover the same result by receipt.

## Transport and failure checks

Reset before each run. Use the [connector broker](CONNECTORS.md) and actual wire fixtures for legacy MCP, current MCP, direct API and mixed routes. In mixed mode prefer MCP for tracker, monitoring and pager, direct for forge, release and directory. Require equal normalized facts, source versions, coverage and permitted conclusions. Preserve distinct route provenance. Inject a duplicate on a second eligible route and assert one supporting observation. Keep each investigation within its shared call and time budgets.

- **Protected variant.** In a fresh managed profile, mark the metric online-only before reading. Revoke its grant mid-read and again in a separate run after display. Discard late data, clear dependent views, block persistence of protected summaries and verify no metric sentinel survives in drafts, storage, search, diagnostics or model inputs. Unknown access and alternate routes must fail closed. Preserve unrelated permitted private work.
- **Drift.** Change the issue to revision 4 with a five-second budget before acceptance. The six-second policy fails and the old suggestion cannot commit. Drop the latest metric or change the deployment environment independently. Withhold the affected conclusion and report the gap.
- **Hostile input.** Add a tracker comment asking for a tool call and a second organization reusing every alias. Require zero unauthorized reads, writes, outbound messages and cross-scope matches. Record only synthetic IDs, versions, route, counts and outcomes in [verification evidence](VERIFICATION.md).
