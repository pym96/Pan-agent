# Product tests

The [complete current entry](../../scripts/runtime-ci/README.md) works in a shallow checkout and dynamically discovers every top-level `*.test.ts` here. New tests need no hardcoded count or historical manifest edit. The [assertion map](../../docs/design/current-regression-history.md) separates living checks from [explicit fixed-version replay](../../scripts/history-replay/README.md); `module-layout.test.ts` now validates only local replay input identities, while its four original #41 tests run at their pinned revision.

- [streaming.test.ts](streaming.test.ts): #44 byte/delta partitions, source barriers, cancellation cleanup, observer lifetime, visibility and replay boundaries.
- [#44 obligation map](../../docs/design/workorder-44-obligations.json): every prior test title and exact English-label changes. Existing test files and frozen fixtures remain at their declared semantics.

Run `npm --prefix typescript run check` from the repository root. Reference remains separately installed and unchanged.

[file-input.test.ts](file-input.test.ts): seven #43 deterministic tests for deliberate preparation, byte/resource bounds, authority, immutable Context/archive provenance and safe display. Existing 92 obligations remain mapped.

[file-repair.test.ts](file-repair.test.ts) adds the #43 prospective 1.1 Tab/navigation/grapheme regression. The 99 prior Product obligations remain unchanged.

[daily-workspace.test.ts](daily-workspace.test.ts): #47 grapheme/multiline draft, input admission/cancellation and stale picker/snapshot state. Installed PTY checks are under scripts.

#47 repair navigation: [Criteria-Version 1.1](https://github.com/pym96/Pan-agent/issues/47#issuecomment-5597954262) covers SGR wheel, source-content reflow anchors, admitted prompt recall and Tab attachment. Startup y remains; old 1.0 evidence is retained.

#47 Criteria-Version 1.2 adds timer-free compatibility framing (Ctrl-G Back, ESC prefix only) and immutable raw-prefix screen evidence. Old 1.1 grids remain historical failed evidence.

[preview-entry.test.ts](preview-entry.test.ts): #51 frozen preview-first-task fixture shape, independent marker identity and verification-asset binding. The 115 prior Product obligations remain unchanged.

[config-first-run.test.ts](config-first-run.test.ts): #52 settings roundtrip/permissions, closed provider/model/thinking selection, wizard flows incl. kimi-code unavailability, explicit Keychain remember/decline/failure, configure command and restart restore. The 117 prior obligations remain unchanged.

[kimi-adapter.test.ts](kimi-adapter.test.ts): #53 request shape, byte-boundary fragmentation, ordered multi-call correlation, missing-usage, malformed rejections, status-only errors, cancellation-before-admission, fixed-model settings. The 130 prior obligations remain; the one retitled #52 wizard test is the authorized kimi-availability change.

[native-scrollback.test.ts](native-scrollback.test.ts) verifies primary-buffer conversation history and view-only archive invariance.

# WorkOrder #49

[`authorization.test.ts`](authorization.test.ts): Criteria 1.2 same/different/unknown policy, Unicode aliases, zero-effect uncertainty, identity/cancellation, both race-boundary sides and TUI approval probes. [Expectation migration inventory](../../docs/adr/0018-operation-scoped-authorization.md) identifies prospective startup/permission fixture changes; original frozen snapshots remain intact.

## Retained #61 coverage

[`tool-activity.test.ts`](tool-activity.test.ts) covers digest density, multiple-run selection, safe labels, live overlay updates and missing/inconsistent retained records.

- [kimi-k3.test.ts](kimi-k3.test.ts): #68 synthetic K3 profile/fragmentation/provenance/containment/cancellation checks.

- [kimi-source-settlement-103.test.ts](kimi-source-settlement-103.test.ts): original read/cleanup settlement, cancellation races and late fetch cleanup (#103).

- [execution150.test.ts](execution150.test.ts): virtual-clock cadence, budget/goal invariants; [installed black-box tests](../../tests/execution150/README.md).

[Supervised delivery](delivery.test.ts) checks file/criterion bounds and stale, incomplete or misattributed reviewer output.

`workspace-trust.test.ts` covers operator reviews, observed narrowing, changed resource identity, scope expiry, cross-workspace use and linked fixtures. The installed OS checks live in `scripts/runtime-ci/workspace-trust.mjs`.

[Public repository overview tests](repository-overview.test.ts) cover task routing, public evidence, unavailable modes, denied DNS and the explicit proxy boundary.

The default suite and current runtime CI preload [a private test HOME](offline-environment.mjs) and [offline effect checks](offline-effects.mjs). The compact CLI, general-agent, DeepSeek composition, configuration and credential-guidance suites also load them on direct file runs. The checks allow local fixture sockets, block external fetch/TCP and the product's Keychain subprocess, and fail the process even when a model adapter handles the error. [The negative canaries](offline-environment.test.ts) exercise each route. To test provider selection, write settings in a fixture-owned home passed to the CLI.

[tool-outcome.test.ts](tool-outcome.test.ts) covers [Native tool results v1](../src/protocol/README.md#tool-results-v1) with actual local tools, synthetic files, injected document readers and outbound Kimi and DeepSeek requests. Run `node --import ./test/offline-environment.mjs --experimental-strip-types --test test/tool-outcome.test.ts` from `typescript/`.

[skill-source.test.ts](skill-source.test.ts) exercises interactive discovery, duplicate names, stale and cancelled selections, malformed and linked sources, scoped model calls, partial coverage and read-only replay. Run `node --import ./test/offline-environment.mjs --experimental-strip-types --test test/skill-source.test.ts` from `typescript/`.

[Public GET recovery](web-recovery.test.ts) checks the exact macOS VPN eligibility rules with simulated proxy, route and socket effects, synthetic DNS rejection, the native HTTP parser with a substituted loopback peer, fake-clock deadlines, cancellation, retry limits, GitHub quota expiry and LICENSE and README fallback. [Repository tests](repository-overview.test.ts) cover the read-only tool set and repeat stop. [Daily terminal tests](native-scrollback.test.ts) distinguish a finished model turn from available evidence. [Tool outcomes](tool-outcome.test.ts) checks provider messages and replay for the same policy.

[Session mode tests](session-modes.test.ts) cover launch selection, scoped authorization, browser consent, stale grants, launcher failure and redacted replay.

[image-input.test.ts](image-input.test.ts) checks Kimi wire encoding, malformed PNGs, capture limits and identity, aliases, revoked reads and incomplete review. The [installed PTY](../../scripts/runtime-ci/image-pty.py) covers the packaged flow.

## Busy input timing

From `typescript/`, run `node --import ./test/offline-environment.mjs --experimental-strip-types --test test/turn-routing.test.ts`. The two JSON lines list labeled cases, observations, fractions and nearest-rank p95 in milliseconds. The first times local rules. The second exercises scripted replies through the decision and accounting path, including one event-loop tick. Its tokens are unknown. Neither measures live model quality or latency. [Daily composer tests](daily-workspace.test.ts) and [kernel tests](native-kernel.test.ts) cover decision races and effects. The [installed PTY](../../scripts/runtime-ci/mode-pty.py) gates the primary and auxiliary exchanges separately at 40 × 12.
