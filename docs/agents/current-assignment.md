# Assignment history

Use the [issue tracker](issue-tracker.md) for active work. Read historical paths in their recorded commits or the [last complete tree](../../scripts/history-replay/README.md).

## Historical #172 NMAC1.0 — native macOS sandbox

[WorkOrder #172](https://github.com/pym96/Pan-agent/issues/172#issuecomment-6973674308) starts from accepted `664b8c6cb85d66d23256210064e9c05b07ecb05f`. Scope: opt-in native macOS shared workspace, bounded host file tools and actual OS-isolated offline Shell. [Design](../design/native-macos-sandbox.md) · [Builder evidence](../evidence/native172/README.md). Native Builder and independent Regulator use separate sessions; exact-SHA technical and concrete Human high-risk gates remain required. No release/model/server/GPU/Pi or fact-promotion authority. Remaining network/trust/fallback/orchestration slices #173–177 remain separate.

## Historical #170 SETTINGS1.0 — user settings and deny rules

[WorkOrder #170](https://github.com/pym96/Pan-agent/issues/170) starts from accepted `28727596792abcee89667ade8d23d5eb3c5c3845`. Scope: the existing user settings file, read-only inspection/validation, preserved ordinary preferences, and deterministic Native tool denial before execution. [Guide](../design/user-settings.md) · [Evidence](../evidence/settings/README.md) · [Current regression](../../scripts/runtime-ci/README.md). Independent exact-SHA technical review and explicit high-risk Human review are required. No new publication, package version, project fact or resume disclosure is authorized. Older assignments below are historical navigation only.

## Historical #167 REGRESSION-SEAM1.0 — current regression and historical reproduction

[WorkOrder #167](https://github.com/pym96/Pan-agent/issues/167) starts from accepted `ee3bd081f5523e669be22b7bb740a05cfca55f8b`. Scope: current verification in a shallow checkout, preserved living assertions and explicit fixed-version historical replay. Product source, dependencies, fixtures and retained implementations are unchanged. [Current entry](../../scripts/runtime-ci/README.md) · [Assertion map and design](../design/current-regression-history.md) · [Historical replay](../../scripts/history-replay/README.md). Independent exact-SHA review is required; this navigation grants no acceptance or fact promotion.

## Historical #165 API-ONBOARD1.0 — API setup and first task

[WorkOrder #165](https://github.com/pym96/Pan-agent/issues/165) starts from accepted `df3030c7b31852e4984cb374fedb93ea314c3ed3`. Scope: root/package README instructions for the supported API choices, hidden shell input, macOS Keychain option and first task, plus this assignment and consumer-guide link consistency. Runtime, package artifacts, permissions, host Keychain, real provider calls and Pi remain outside this work. Builder checks use a fresh public v0.1.9 install, dummy keys and external raw evidence; the independent Regulator reviews the exact remote candidate SHA. No acceptance or new project fact is claimed here. Older snapshots below grant no new execution authority.

## Historical #163 ONBOARD-SYSTEM1.0 — onboarding and system guarantees

[WorkOrder #163](https://github.com/pym96/Pan-agent/issues/163#issuecomment-6906385757) starts from accepted `de54065f7d0081df48b537f79f5b2c5077e826e2`. Scope: current public-release onboarding, source/test-backed timing and recovery boundaries, and focused installed regression. Runtime, package inputs, permissions, server/model calls and Pi remain outside this work. [User guide](../demo/consumer-readiness/README.md) · [Guarantee matrix](../demo/consumer-readiness/system-guarantees.md) · [Candidate evidence](../evidence/onboarding-system163/README.md). Independent SHA-bound review is required. Older snapshots below grant no new execution authority.

## Historical #159 OUTPATH1.0 — external evidence paths

[WorkOrder #159](https://github.com/pym96/Pan-agent/issues/159#issuecomment-6869419603) scopes a test-fixture repair from accepted main `ec757b30f2840c8a1a329ff501e21b7ee9c7cae1`: quote verifier marker paths, exercise the installed lifecycle tests and preserve special output paths in shared CI. Runtime and package inputs remain unchanged. [Builder evidence](../evidence/output159/README.md). Only Pan is assigned to this session; older assignments below grant no new execution authority.

## Historical #160 INSTALL1.0 — installation and onboarding

[WorkOrder #160](https://github.com/pym96/Pan-agent/issues/160) prepares npm distribution, bare installed startup and concise installation documentation from `3d5297b30e6d5851baae1975e7f19ad691640e92`. Publication requires a separately authorized account; candidate preparation is not registry availability. [Builder evidence](../evidence/install160/README.md). No provider, sandbox or scheduler change. Historical assignments below do not authorize execution.

# Current work | Pan #157 portable checkout paths

[WorkOrder #157 PATH1.0](https://github.com/pym96/Pan-agent/issues/157#issuecomment-6790768923) authorizes test-fixture URL/path conversion, an actual-fixture regression, and CI checkout-path coverage. Runtime, permission policy, packages and locks remain unchanged. Builder delivers a full-SHA candidate; a separate Regulator decides acceptance. [Regression entry](../../scripts/runtime-ci/README.md). Earlier assignment snapshots below do not activate work.

# Current navigation | Pan consumer readiness

The current user-facing product is the TypeScript Native TUI/runtime. Sandbox #148 and Execution/Goal #150 landed at accepted main `01a9a40765d68bba604d8098ad8fe4a04a26651c` ([#150 final acceptance](https://github.com/pym96/Pan-agent/issues/150#issuecomment-6572639801), [PR151](https://github.com/pym96/Pan-agent/pull/151)). This is navigation to those records, not a new fact-register entry.

[WorkOrder #152 CR1.0](https://github.com/pym96/Pan-agent/issues/152) authorizes only user documentation and installed offline walkthroughs. No runtime, permission, security or scheduler changes; no new release, live provider or deployment work. Builder hands off the exact candidate SHA for independent review. [User entry](../../README.md) · [Sandbox / Loop / Goal guide](../demo/consumer-readiness/README.md).

The snapshots below are historical records, not current execution authority.

## Historical #47 additive repair navigation

[Criteria-Version 1.2](https://github.com/pym96/Pan-agent/issues/47#issuecomment-5601235744) and [activation](https://github.com/pym96/Pan-agent/issues/47#issuecomment-5601244605) authorize framing and immutable-evidence repair from `f2b6c611a6bf9c5463c4d5dc7beecbb97caaf30c`. Startup y stays; #48/#49 are not executable; #46 remains paused. Handoff #3 must bind the new full SHA; old failed evidence is retained.

# Current Assignment | Authoritative TypeScript/Pi product cutover

This document owns the current project lane, constraints, and non-goals. It does not grant a session-specific task or establish implementation facts. A Working session starts only from a Master-published WorkOrder, and that WorkOrder cannot widen this lane or override Human decisions. Read the fact register linked from the root Agent map before making any current-state statement.

## Historical mission | WorkOrder #47 TUI A

[Criteria-Version 1.0](https://github.com/pym96/Pan-agent/issues/47#issuecomment-5596601510) and [promotion](https://github.com/pym96/Pan-agent/issues/47#issuecomment-5596609195) authorize the [daily workspace](../design/native-daily-workspace.md) from accepted base `7ade169b276fd68198ca4461d07c5589c273253f`. Only listed TUI/input-display, tests and navigation paths are in scope. Candidate branch workorder/47-candidate; installed offline demo and SHA-bound Handoff, then stop for independent/Human reviews. No real calls, #46 startup, Runtime/Provider/archive changes, B/C, or main push. #46 is paused; its retained Stage A/configuration does not authorize execution here.

The following mission snapshots are historical. They retain their evidence and rules but do not activate work beyond the current WorkOrder.

## Historical mission | WorkOrder #45 offline development coordinator

[Activation 1.0](https://github.com/pym96/Pan-agent/issues/45#issuecomment-5584581317) authorizes [independent Product development tooling](../../devtools/README.md), outside the distributed Pan product, from accepted base `eda8bd58e95ff52af95fe2e021ebf6c7778ba74f`. Only the separate `devtools/overnight/` utility and named documentation indexes are in scope. [Design](../design/overnight-handoff.md) and [obligations](../design/workorder-45-obligations.json) cover seven criteria. Use fake local role processes/tracker only; no real account/Agent activation, main integration or UI A/B/C. High-risk 01/05/06 retain independent additional review of A-IDENTITY/A-CANCEL/A-CONTAINMENT. Candidate Handoff binds the full SHA, then Builder stops.

## Accepted foundation | WorkOrder #43 file input and minimal repair

#43 Criteria-Version 1.1 was [independently accepted](https://github.com/pym96/Pan-agent/issues/43#issuecomment-5584418862) and [landed unchanged](https://github.com/pym96/Pan-agent/issues/43#issuecomment-5584495922) at `eda8bd58e95ff52af95fe2e021ebf6c7778ba74f`. Its [repair design](../design/native-file-input-repair.md), maps, source/tests, old 1.0 and 1.1 Handoffs, installed packages and evidence retain their original identities. This new development-tool lane does not modify the TUI or reopen those criteria.

## Retained routing snapshot | #43 before its accepted landing

The following is the verbatim routing snapshot from accepted base eda8bd5, retained as historical context (including its original heading). It does not authorize current #43 work. The #45 activation and active mission above supersede this routing; #43's accepted landing is recorded above. The fixed-version historical replay checks that original heading; current verification checks the accepted foundation above.

> ## Active mission | WorkOrder #43 Explicit file input
>
> The [prospective #43 amendment](https://github.com/pym96/Pan-agent/issues/43#issuecomment-5583617915) binds Criteria-Version `1.1`, inherited C-FILE-01…06 plus C-FILE-R01/R02. Accepted base stays `28b524deafaef3494a5c1865c5ad68c5635f1f74`; additive repair starts at `4cc479a16cd2767efda06c46f3d006f281e4c324`. [Repair design](../design/native-file-input-repair.md) and [repair obligations](../design/workorder-43-repair-obligations.json) limit the delta to picker navigation/query editing and explicit unsubmitted composer feedback. Old 1.0 contracts, Handoff, source/package/Evidence identities remain intact. Review transition must be acknowledged as actually observed, not assumed.
>
> Only the named TUI files, repair tests/scripts and documentation are authorized. Input snapshot/envelope modules, Runtime, Protocol, Provider, Tools, memory/archive, CLI configuration, Runbook, dependencies, Reference and historical Evidence remain unchanged. No main push, real Provider/credential/balance/paid calls, A/B/C or other work. C-FILE-03/05 retain independent Regulator plus different-family or explicit Human review of the new F-AUTH/F-DISPLAY outputs. Handoff #2 binds the full descendant SHA and 1.1, then Builder stops.

## Accepted foundation | WorkOrder #44 Streaming and English TUI

#44 was accepted and landed unchanged at `28b524deafaef3494a5c1865c5ad68c5635f1f74`. Its [design](../design/native-streaming-tui.md), [obligation map](../design/workorder-44-obligations.json), scripts, fixtures and retained evidence remain unchanged. Completed ModelOutcome stays authoritative and unfinished previews are not archived. #43 retains all 92 prior Product tests and the fixed installed write/bash/read and streaming probes; historical #44 scope runs on its exact accepted snapshot.

## Accepted foundation | WorkOrder #42 compact UI

#42 was accepted and landed unchanged at `fd408c4ecd236cf97d509436085e4df461829e9e`. Its [design](../design/native-compact-tui.md), [v1.1 obligation map](../design/workorder-42-obligations.json), scripts, fixtures and retained evidence are unchanged. #44 prospectively replaces compact Chinese labels and completed-only public text presentation. Counts still mean admitted ToolCalls, tool.started events and tool.settled results (errors included); missing archived admissions/model calls remain unavailable. Historical #42 scope checks run at their exact accepted snapshot; [the current map](../design/workorder-44-obligations.json) retains all 83 prior Product obligations.

## Accepted foundation | WorkOrder #41 Native Module layout

#41 landed unchanged at `75de6de21c4f0c5e0a93c7a4143c5ecf94d92358`. Its [source relocation map](../design/workorder-41-relocations.json), historical scope scripts, and exact-migration negative controls are retained. The four historical tests inspect that exact source snapshot; the new #42 scope checker inspects the current graph and protected bytes. The [obligation map](../design/workorder-42-obligations.json) accounts for all 73 prior Product tests.

## Accepted foundation | WorkOrder #35 compiled package and offline consumer

WorkOrder #35 received an independent [accepted Verdict](https://github.com/pym96/Pan-agent/issues/35#issuecomment-5567900432) and [landed unchanged](https://github.com/pym96/Pan-agent/issues/35#issuecomment-5567937971) at `97fb7db1574a240b1a689733bc1b56791879c6d6`. It supplies compiled JavaScript, installed bin/public exports, deterministic tarball identity and a Node 22.19.0 Darwin arm64 offline production-only consumer. The [packaging procedure](../design/packed-product-consumer.md) and its frozen fixture/guards are retained. It does not establish live-model compatibility, a default cutover or public npm publication.

## Accepted foundation | WorkOrder #34 Product isolation and Frozen Reference

WorkOrder #34 received an independent [accepted Verdict](https://github.com/pym96/Pan-agent/issues/34#issuecomment-5566786233), including Human P-D6 review, and landed unchanged at `13d659a7292748f7f01dd592aa417848917d9065`. `typescript/` is **Product**, with no Pi runtime or development dependency; `references/pi/` is independently installed **Frozen Reference**. Product omission is `kernel_selection_required`, explicit Pi is `kernel_not_in_product`; the reference retains its prior Pi selection behavior. The [transition decision](../adr/0017-product-isolation-and-frozen-pi.md) and [split inventory](../design/product-isolation.md) retain that decision and its coverage evidence. #35 preserves the accepted core and reference bytes.

## Accepted foundation | WorkOrder #33 direct Pan-owned DeepSeek ModelAdapter

WorkOrder #33 was independently accepted, received Human P-C5 review and landed unchanged at `55afc93deff70035810666f0efbf583357ad12fc`. It supplies the direct Pan-owned DeepSeek ModelAdapter, transport, request codec, SSE assembler and finite failure mapping. That accepted evidence is offline; it is not a live compatibility or package-isolation claim.

## Accepted foundation | WorkOrder #32 Pan Faux Adapter and product Tools

WorkOrder #32 passed its independent Verdict plus required Human review and landed unchanged at `2ed4cee780e36f1e33845d66b9065381f775d6d2`. It supplies the reusable deterministic Pan `FauxModelAdapter`, Pan-owned trusted-local `read`/`write`/`edit`/`bash` implementations, and direct Native Tool composition. #33 builds only the production model boundary on that accepted foundation.

## Accepted foundation | WorkOrder #31 Pan-owned canonical protocol and seams

WorkOrder #31 passed independent review plus the required Human C-PFREE-A04/P4 review and landed unchanged at `72de8e5866196d7a55d7d1cd8ce02c60d1cf8122`. It established Pan-owned canonical Message/ToolCall/ToolResult/Usage/identity/failure semantics plus `ModelAdapter` and `AgentTool` Interfaces, and migrated NativeKernel to those seams. #32 supplied concrete offline/product Tool implementations, and #33 supplies the direct DeepSeek implementation without reopening Kernel semantics.

## Accepted foundation | WorkOrder #28 Native Agent Kernel v0

WorkOrder #28 passed its independent Regulator Gate, received the required Human high-risk review, and landed unchanged at `895aa65654405cf7f96cf4ec31dbb5f1031b13e2`. It established the `AgentKernel` seam, default `PiKernel`, explicit repository-owned `NativeKernel`, and shared Context/correlation/scheduling/cancellation/budget/terminal/Event/Archive behavior. Later Provider and Tool composition must preserve that accepted public behavior and default selection.

## Retained prior mission history | WorkOrder #24 (accepted and landed)

WorkOrder #24 made TypeScript/Pi the authoritative product, retained Python as reference-only, and classified older mechanism/evaluation lanes as experiment/reference. The Bash-only ReAct lane is retired as an active mission. Its accepted candidate landed at `255da3c043bdddde28b5f94d549725edddee2ff6`; WorkOrder #28 does not reopen that decision or modify its historical Evidence.

## Retained prior mission history | WorkOrder #25 (accepted and landed)

WorkOrder #25 added the three memory lanes to the TypeScript/Pi working stack and passed independent review before landing at `3dc834ef3405564d8eeff802ca54cb5874079df3`: an append-only-then-sealed Run Archive, an append-only supersedes-only Retrospective Ledger linked to sealed archives, and a version-controlled mutable Runbook whose content-hash revision is bound into every run. Its acceptance does not establish the separate #24 product cutover.

## Retained prior mission history | WorkOrder #22 (accepted and landed)

WorkOrder #22's Python trusted-local shell and Human-confirmed PTY handoff passed its high-risk independent review and landed at `af28c081f28c74aea8719054406ef60e82ad27b9`. Its earlier brief text follows unchanged for history.

## Retained prior mission history | WorkOrder #22 superseding brief (historical text)

The latest [Human/Master brief on WorkOrder #22](https://github.com/pym96/Pan-agent/issues/22#issuecomment-5492880264) supersedes the original #22 sandbox contract and its stale routing comment. Start from accepted main `4ebf660b7166724e604263e6c3d60a139bf0db8b`. Python is the behavioral prototype layer; TypeScript/Pi remains the product implementation direction and must stay directly runnable without receiving the #22 capability migration.

WorkOrder #22 adds a default-off trusted-local non-interactive shell and a distinct Human-confirmed interactive PTY handoff to the Python DeepSeek Live TUI. Deterministic checks must precede at least one real `deepseek-v4-flash` Run from exact candidate bytes; the Agent must create/inspect/verify a terminal `snake.py`, reach the confirmation boundary, and let the Human operate and quit it. All attempts remain retained under a combined CNY 2.00 development ceiling. This slice makes no sandbox, containment, network-denial, benchmark, model-quality, project-fact, Wiki, resume, PDF, #25, or TypeScript migration claim. Candidate code, design, tests, live artifacts, and SHA-bound Handoff require a different-session high-risk Regulator review.

## Retained prior mission history | superseded for #22

Human accepted ADR-0009 and ADR-0010 on 2026-08-19. The HF-20260820-022 benchmark-configuration assignment completed its ordinary independent Gate on 2026-08-20. After reading ReAct and SWE-agent, the human then accepted ADR-0011's next bounded learning phase: reproduce a bash-only visible ReAct mechanism first, then use its Bad Cases to choose later SWE-agent-style Agent-Computer Interface changes.

Implement Phase 0 inside the existing `workspace-coding` lane without replacing the General Runtime architecture or presenting a five-case development smoke as a benchmark score. Freeze the treatment before provider calls: five official SWE-bench Lite development cases, Act-only versus visible ReAct, three repetitions, DeepSeek V4 Flash with provider thinking disabled, one bash tool, disposable Docker execution, no model-visible history compaction, lossless raw command artifacts, and official `resolved` as the primary outcome.

Every case was ineligible for Agent execution until its pinned official gold patch completed and resolved. Infrastructure/evaluator errors remain separate from unresolved Agent patches. The authorized DeepSeek credential was funded after the initial insufficient-balance response; the locked preflight then returned a usable completion, and all 30 frozen slots executed from 2026-08-21 through 2026-08-23. A sixth independent Regulator review reproduced the ordinary candidate-Evidence claims: 29 task outcomes, one infrastructure/artifact failure, and one resolved planned slot per treatment. This review did not create a Verified Project Fact. Do not present the result as a SWE-bench Lite score or repair/rerun the failed formal slot after observing its trajectory.

Phase-transition note: the original **design before implementation** gate for the **General Agent Runtime + Vertical Domain Packs** required **failing contract tests**. Human acceptance closed that historical red-test gate; the current implementation and regression suite must remain green.

Generality requires at least two materially different packs through the same Runtime interface and lifecycle:

1. `data-analysis`: structured-data inspection, transformation, calculation, policy boundaries, and a domain evaluator;
2. `workspace-coding`: repository/file maintenance, code changes, tests, policy boundaries, and a domain evaluator.

Do not add a third domain before these two are rigorous.

## Accepted foundation and prior configuration gate

The Working Agent implementation candidate currently covers Runtime-recomputed Pack/Suite/source/case/transform digests, fail-closed task admission, capability/resource authority intersection, bounded AgentLoop reuse, schema-2 Runtime provenance, process-terminated evaluator timeouts, separate evaluator status, campaign eligibility/denominators, usage/cost coverage, failure attribution, and append-only attempt artifacts. These are Candidate Claims, not Verified Project Facts.

The implementation candidate now also completes the concrete seed gate:

1. a private local workspace staging/freeze seam adds no caller lifecycle methods;
2. `data-analysis` stages the accepted CSV, uses typed aggregate/write capabilities, and recomputes an exact Decimal/CSV verdict;
3. `workspace-coding` stages the accepted repository, limits mutation to `src/slugify.py`, audits AST, and runs fixed hidden cases in an isolated-interpreter subprocess without arbitrary shell;
4. both selectors run through one Runtime instance and one scripted Model Adapter;
5. a two-case suite labelled `vertical-development-smoke` runs only through `EvaluationCampaign -> runtime.run` and retains raw artifacts.

The ordinary independent Runtime/seed implementation gate has passed. HF-20260820-022 explicitly authorizes the configuration-only expansion that was previously deferred:

1. content-lock and audit PinchBench `v2.0.0` core/full catalogs without translating or invoking a task;
2. fix an original ordered 15+15 vertical catalog while keeping every unimplemented case visibly ineligible;
3. prove the configured vertical suite calls only the two existing seed cases through `EvaluationCampaign -> runtime.run`.

The configuration artifacts and tests passed an independent ordinary Regulator review after one rejection/remediation round. The HF-20260820-022 assignment is complete at the configuration boundary. Security/authority publicity, stale top-level HEAD correction, implementation of the remaining 28 vertical cases, PinchBench translation/execution, public numbers, and fact promotion remain separate open work and are not authorized by this completion.

## Completed Phase 0 gate

Required Working Agent candidate outputs:

1. one secret-free DeepSeek JSON Adapter that locks `deepseek-v4-flash`, provider thinking disabled, JSON-object output, temperature zero, and explicit usage/fingerprint capture;
2. Act-only/ReAct response contracts that differ only by the visible bounded `thought` requirement and canonicalize into the existing `AgentLoop` action contract;
3. one Docker bash tool that returns bounded head-tail observations while preserving complete stdout/stderr and SHA-256 artifacts;
4. one content-hashed `react-mvp-5` lock for the official Lite development source, exact ordered IDs/images, two variants, and three repetitions;
5. passing contract tests for treatment isolation, observation feedback, lossless raw streams, credential exclusion, and configuration drift;
6. a pinned official-runner gold receipt for every selected case before any model execution;
7. complete model trajectories, patches, official evaluator artifacts, failure attribution, and paired summaries for all 30 planned slots, retaining any infrastructure/artifact failure separately;
8. a Learning Wiki fact for the reproduced SWE-bench/Docker mechanics and an experiment-reproduced learning fact after the comparison runs.

The comparison and sixth independent ordinary review have now completed. The former Open Learning Question is superseded by the experiment-reproduced Wiki fact and candidate Evidence record. The accepted next gate is the separately frozen `protocol-reliability-v1` experiment before any SWE-agent-style ACI treatment.

The one-case Verified-set Docker probe demonstrates the initial ARM-to-amd64 evaluator path. All five selected Lite cases subsequently completed and resolved their pinned gold patches with zero infrastructure/evaluator errors. The sixth review accepted this ordinary candidate-Evidence boundary; the Working Agent still cannot register a Verified Project Fact.

## Current protocol-reliability-v1 gate

Human accepted ADR-0012 and authorized execution after the sixth review. Before the first formal provider slot, the Working Agent must retain:

1. a 24-context content-hashed corpus reconstructed from all 30 source Traces: 16 unique terminal failure contexts plus eight deterministic variant/depth controls;
2. one content-hashed lock for DeepSeek V4 Flash, thinking disabled, JSON-object versus Strict Function Calling Beta, five repetitions, deterministic serial order, and the J0/J1/S0/S1 derived policies;
3. exactly one repair after L1-L3 only, with shared original calls and complete incremental Token accounting;
4. deterministic L0-L3 and earliest-failure classification, exact counts, Wilson 95% intervals, cohort/variant splits, and missing-usage coverage;
5. append-only secret-free requests, lossless responses, hashes, UTC timing, endpoints, returned model, and `system_fingerprint` identity;
6. stop-after-retention behavior for fatal authentication/balance HTTP statuses, three consecutive L0 failures, or non-empty fingerprint drift within one transport;
7. offline contract/negative tests and a dry-run that enumerate exactly 240 original slots before API execution;
8. a candidate Evidence record and experiment-reproduced Learning Wiki fact only after the matrix is complete and deterministically summarized.

The experiment does not execute bash, judge task correctness, prove general Harness reuse, or create a persistent benchmark. Its result requires a new independent Regulator session before any candidate claim can be accepted.

Working checkpoint: all 240 original slots completed in the frozen order, with 90 repair calls and no missing attempt artifact. The deterministic summary and candidate Evidence are at `docs/evidence/protocol-reliability-v1-candidate-2026-08-23.md`. Post-run regression and the root acceptance gate passed; the remaining Gate is independent Regulator inspection. The Working Agent must not select a coding ACI treatment from this result until that Gate closes.

## Current maximum-token sensitivity checkpoint

After the Human identified the 2,048-token confound, the Working Agent froze and completed `protocol-reliability-v1.1-max-token-sensitivity`: the exact five parent ReAct Contexts covering all 21 Strict `length@2048` failures, three ceilings (2K/4K/8K), five repetitions, Strict transport only, no repair, and 75/75 retained calls. After v1.1 completed, the Human requested a 16K check; it was frozen as the separately identified `protocol-reliability-v1.2-max-token-16k-extension`, locked to the completed v1.1 summary/raw manifest, and completed 25/25 calls.

Candidate result: L3 was 2/25, 4/25, 4/25, and 5/25 at 2K/4K/8K/16K; exact cap hits were 19, 16, 20, and 15. Fifteen 16K calls still generated exactly to the ceiling, while one 16K call ended at L0 with unknown underlying transport cause. The Working Agent classifies this as persistent runaway with Context-dependent branching, not evidence that 16K should become the default. The v1 S0 result must be described as Strict under a bundled 2,048 ceiling rather than an unconfounded transport-only estimate.

The deterministic summaries and candidate record are indexed at `docs/evidence/protocol-max-token-sensitivity-candidate-2026-08-24.md`. The remaining Gate is a new independent Regulator session that reproduces both summaries from raw artifacts and adds negative tests. No coding ACI treatment, VPF, factual-ledger entry, or resume claim is authorized by this Working checkpoint.

## External success contract: maximize Shanghai job-search odds

The project exists to maximize the user's probability of earning a high-quality **Shanghai-only LLM / Agent internship and later offer**. Mature companies are the P0 priority; companies with reliably sourced Series C or D financing are a P1 candidate pool. P0 mature-company requirements remain the primary technical bar.

Prioritize evidence for:

1. a complete, inspectable Agent project rather than a prompt-only demo;
2. a real LLM provider path, model configuration, and recorded failure boundaries;
3. tool use, policy/authority enforcement, and domain-required RAG or workspace understanding;
4. deterministic evaluation, Bad Case retention, Trace/observability, and attributable failures;
5. two materially different task domains through one Runtime seam;
6. tests, CI, versioned release, raw results, and clean-environment reproduction.

Select the hardest **bounded, evidence-producing** next gate. Challenge does not authorize unbounded scope, skipped tests, fabricated metrics, or future-as-finished claims.

## Reference hierarchy

### DeerFlow | primary architecture reference

Read-only checkout: `../../30-已有资产与参考/candidate-projects/deer-flow/`

Pinned review commit: `88252e9b318d34e7e1867155ad2c77993320788e`.

Inspect these entry points before proposing architecture:

- `AGENTS.md` and `backend/AGENTS.md`;
- `backend/README.md`;
- `backend/packages/harness/deerflow/agents/lead_agent/agent.py`;
- `backend/packages/harness/deerflow/runtime/runs/manager.py`;
- `backend/packages/harness/deerflow/sandbox/sandbox.py`;
- `backend/packages/harness/deerflow/skills/catalog.py`;
- `backend/packages/harness/deerflow/subagents/executor.py`.

For every borrowed idea, record the source path, problem, smaller local interface, and intentional omissions. DeerFlow is mechanism evidence, not a specification or implementation claim.

### Coze | product reference only

Use Coze to reason about task entry, skill/workflow organization, observation, debugging, evaluation, and release. It is not a code baseline or scored benchmark.

### PinchBench | general compatibility source

Use tag `v2.0.0`, commit `47efe9bf5e14ae52dd9764c5e831317442b054a5`, as the initial content-pinned general benchmark source. It is OpenClaw-specific and does not define the Runtime Interface. Any translated local result must be labelled `pinchbench-compatible`; official compatibility requires the unmodified upstream runner.

### Composio 30-task thread | vertical methodology reference

Use <https://x.com/composio/status/2087889898208367036> for campaign shape and disclosed metrics: pass rate, duration, Token use, tool calls, cost per task, and cost per success. It does not supply a reproducible task set or grader.

## Target module model

```text
Workspace Agent Harness
└── General Agent Runtime
    ├── Run lifecycle and explicit terminal result
    ├── model, tool, and execution adapters
    ├── state, budgets, policy, Trace, and recovery
    └── Domain Pack loading and validation
                        | stable Domain Pack Interface
              +---------+---------+
              |                   |
       Data Analysis Pack   Workspace/Coding Pack
       tasks + guidance     tasks + guidance
       tools + policies     tools + policies
       evaluator            evaluator
```

A Vertical Domain Pack owns domain task schema, guidance/skills, requested tools, policy defaults, fixtures, and evaluator. It does not own the Agent loop, provider lifecycle, global Trace schema, checkpoint engine, or generic budget enforcement.

## Required invariants

1. Adding or replacing a Vertical Domain Pack does not edit Runtime source files.
2. Runtime produces exactly one explicit terminal RunResult for every admitted Run.
3. Domain guidance cannot widen authority granted by Runtime policy.
4. Evaluators and fixtures remain outside the agent-writable workspace.
5. Trace distinguishes Runtime events from domain events and records pack version/hash.
6. The same model/runtime configuration runs both proof domains through one public Runtime interface.
7. Runtime, policy, tool, and evaluator failures remain attributable.
8. Tests cross the same external seam as callers; no test-only public interface.
9. Keep a seam only when two adapters or tests demonstrate real variation.
10. Attribute borrowed DeerFlow mechanisms; never claim its capabilities as ours.

## Completed design gate | retained acceptance history

Produce:

1. `docs/design/deerflow-mechanism-map.md`
   - Map lifecycle, middleware, skills, sandbox, memory, subagents, persistence, policy, and tracing.
   - Record DeerFlow source, problem, `adopt now | defer | reject`, and reason.
2. `docs/design/general-vertical-system.md`
   - Compare at least two Interface shapes.
   - Define Runtime and Domain Pack interfaces, invariants, ordering, errors, configuration, and ownership.
   - Show which AgentLoop behavior is preserved, wrapped, split, or replaced.
3. `docs/design/proof-domains.md`
   - Define one realistic bounded task and deterministic evaluator for each proof domain.
   - Demonstrate why the domains make the seam real.
4. `docs/adr/0009-general-runtime-and-vertical-domain-packs.md`
   - Record seam placement, rejected alternatives, scope, and migration.
5. Failing contract tests for pack interchangeability and authority non-escalation.
6. `docs/design/benchmark-strategy.md`
   - Keep evaluation campaigns above the public Runtime seam.
   - Separate PinchBench compatibility from the original 15+15 vertical evidence suite.
   - Define source pinning, eligibility, metrics, raw artifacts, and public-Claim boundaries.
7. `docs/adr/0010-external-and-vertical-evaluation-lanes.md`
   - Record campaign seam placement, PinchBench compatibility labels, rejected alternatives, and acceptance evidence.
8. Source-located Wiki entries for PinchBench and the Composio thread.
9. Failing campaign contracts for exact suite selection, pre-run ineligibility, and cost-per-success aggregation.

This section records the completed design gate. Its contracts were red before Human acceptance and are green in the current implementation candidate.

## Explicit non-goals

- no DeerFlow fork, vendoring, import, subtree, or copied implementation;
- no provider expansion beyond the frozen DeepSeek Phase 0 Adapter; no CLI, UI, memory, or subagents in this gate;
- no frontend, Gateway, Kubernetes, Redis, browser/computer use, third domain, or marketplace;
- no PinchBench task execution or translation, leaderboard submission, official-score Claim, in-process execution of upstream grader code, or 30-case result;
- no attempt to run the 28 vertical cases whose fixtures/evaluators are only configured; they must remain visible and pre-run ineligible;
- no general-agent claim before both packs pass the same Runtime contract;
- no SWE-bench Lite score, leaderboard submission, task substitution after outcomes, or SWE-agent capability claim from the five-case development smoke;
- no modification of the reality resume or factual ledger;
- no resumption of the superseded Local Workspace v1 product plan.

## Handoff

Run:

```bash
python3 -m unittest discover -s tests -p 'test_*.py' -v
```

Provide changed files, Phase 0 environment/contract Evidence, pinned SWE-bench source/runner identities, full test results, unresolved provider/environment limits, and explicit statements distinguishing gold evaluator gates from Agent results. Confirm that no leaderboard score, Verified Project Fact, factual-ledger entry, or resume fact was upgraded by the Working Agent.

The Regulator independently reviews Interface depth and seam placement, inspects referenced DeerFlow code, and reruns positive and negative tests under `docs/governance/verification.md`.

## Repository hygiene

Keep credentials, private paths, Protected Prior Work, unpublished material, generated secrets, and agent-writable evaluation controls out of the repository. Preserve Git history and never rewrite evidence to make the new goal appear complete.

## Design handoff history | 2026-08-18

Status: complete as a Working Agent candidate; not independently accepted and not an implementation claim.

Produced:

1. `docs/design/deerflow-mechanism-map.md`;
2. `docs/design/general-vertical-system.md`;
3. `docs/design/proof-domains.md`;
4. `docs/adr/0009-general-runtime-and-vertical-domain-packs.md` with `Status: Proposed`;
5. `tests/test_general_runtime_contract.py` with three expected-red external-seam tests;
6. `docs/design/benchmark-strategy.md`;
7. `docs/adr/0010-external-and-vertical-evaluation-lanes.md` with `Status: Proposed`;
8. two source-located Wiki entries for PinchBench and the Composio comparison thread;
9. `tests/test_benchmark_campaign_contract.py` with three expected-red campaign-seam tests.

DeerFlow was inspected read-only at commit `88252e9b318d34e7e1867155ad2c77993320788e` through every source entry listed above. The earlier relative locator was corrected from an invalid four-level traversal to the repository-root-relative `../../30-已有资产与参考/candidate-projects/deer-flow/`.

PinchBench was inspected read-only from tag `v2.0.0` at commit `47efe9bf5e14ae52dd9764c5e831317442b054a5`. Its pinned manifest contains 147 unique tasks in 11 categories and a 21-task core; the README/SKILL prose counts disagree with that manifest, so exact commit/tree/manifest digests are mandatory. The OpenClaw-specific runner and task-embedded Python grader execution were treated as compatibility and trust-boundary constraints, not copied as local Runtime behavior.

The Composio thread was inspected through its same-author continuation posts. It supports the 30-task campaign shape and efficiency metric list but does not expose reusable tasks, graders, raw results, repetitions, or variance.

Test evidence:

- accepted baseline: 15/15 pass when `test_package_identity.py`, `test_runtime.py`, and `test_trace.py` are run separately;
- proposed Runtime contract: 3/3 fail as expected because 19 ADR-0009 target Interface names do not exist;
- proposed campaign contract: 3/3 fail as expected because seven ADR-0010 target Interface names do not exist;
- the full discovery command is therefore intentionally non-zero at this design gate.
- the top-level acceptance command was rerun after rereading all 21 resolved human-feedback entries. Feedback and structure gates pass; it is then blocked before repository tests because `validate_knowledge_base.py` still pins project HEAD `7d267bc7...`, while current local and `origin/main` are the descendant `116da367...` after the published Learning Wiki and benchmark-source commits. This Working Agent did not reset Git or change the acceptance hash.
- diagnostics beyond that stale-head block: resume/package and both PDF checks pass; 70/71 top-level validator tests pass, with the same HEAD assertion as the only failure; Python compile and whitespace/path probes for this handoff pass.

Selected Interface: packs are validated and frozen at `GeneralAgentRuntime.create(...)`; callers use one `run(RunRequest) -> RunReport` method with an exact pack selector. The Runtime hides admission, policy, workspace, AgentLoop, Trace, artifact freeze, evaluation, and terminalization ordering. Dynamic install/receipt/lock workflows are deferred.

Selected evaluation seam: `EvaluationCampaign.create(...)` receives the Runtime and frozen suite Adapters; `campaign.run(CampaignRequest) -> CampaignReport` calls only `runtime.run`. PinchBench and the local vertical suite make the suite seam real without exposing campaign lifecycle methods through Runtime.

Implementation-level choices behind the selected seam include the canonical local pack/suite fingerprint schemas and private workspace/Trace Adapter method signatures. Runtime recomputes Pack code/material digests at registration; Campaign recomputes source, case, transform, and suite digests during preflight.

At this 2026-08-18 design handoff, no DeerFlow or PinchBench code was copied and no external benchmark was run. The concrete Packs, evaluators, and two-case campaign were local candidates only. No real provider, CLI, general OS sandbox, checkpoint, memory, subagent, 15+15 catalog, benchmark score, project fact, or resume fact was added.

## Working Agent implementation checkpoint | 2026-08-19

Status: Runtime/Campaign/seed-Pack candidate; Human-authorized and accepted by a separate same-model Regulator on the fourth pass for ordinary operator-trusted implementation behavior. High-risk security, public benchmark, task expansion, project-fact, and resume gates remain closed.

Implemented in `workspace_agent_harness/__init__.py` through the accepted public seams:

- exact frozen Pack and Suite identities;
- Runtime-recomputed Pack bundle and Suite source/case/transform content hashes;
- explicit secret-free Adapter `identity_material()` plus per-run Model/Tool/Workspace identity revalidation;
- per-run Pack manifest/content/bound-method revalidation and evaluator identity bound to the exact Pack bundle;
- registration-time frozen globals/helper snapshots for Pack `compile_task` and `evaluate`, preventing live module-helper rebinding from changing registered execution semantics;
- task-schema admission and capability/resource intersection;
- execution-time denial before capability Adapter invocation;
- separate execution/evaluation states with terminable evaluator-process timeout and output-size limits;
- schema-2 Runtime Trace ordering plus Runtime/model/tool/workspace/Pack/evaluator provenance;
- pre-run required-Pack checks, Runtime-provenance baseline retention even when every call raises, ineligibility, Bad Case denominators, duration/usage/Token/cost coverage, failure attribution, and append-only campaign attempt/report artifacts;
- coding-seed AST audit followed by public plus protected hidden cases, retaining subprocess stdout, stderr, test output, and exit status.

Local candidate Evidence: 39/39 tests pass, including the original 15-test baseline, live data/coding helper-rebinding stability, private model-configuration collision prevention, missing Adapter identity rejection, pre-run Pack drift rejection, Pack/Suite behavior drift probes, post-timeout side-effect prevention, all-exception baseline provenance retention, full execution/evaluation failure-denominator attribution, two concrete Pack paths, the hidden-import negative probe, and the two-case development-smoke campaign. Static Python compilation, MyPy, and repository whitespace checks pass. The top-level acceptance gate passes Human Feedback and blocks only on its stale project-HEAD pin (`7d267...` expected versus current/origin `116da...`, with the former an ancestor); Working Agent scope does not authorize editing `80-监管与验收/`.

At the 2026-08-19 checkpoint, ordinary implementation acceptance was complete for the bounded seed candidate. Still open before any fact promotion: explicit Human or different-model review of high-risk security/permission boundaries and correction of the separate stale top-level HEAD pin by an authorized regulator. The globals snapshot is shallow and does not resist malicious interpreter/stdlib mutation; the coding evaluator's AST allowlist plus fixed isolated-interpreter subprocess is not a general OS sandbox. Only two scripted seed cases existed, with no real provider, PinchBench Adapter, 15+15 task catalog, external benchmark run, score, project fact, or resume fact.

## Working Agent benchmark-configuration checkpoint | 2026-08-20

Status: ordinary configuration boundary independently accepted after one rejection/remediation round; not a Verified Project Fact and not a benchmark result.

Candidate outputs:

1. `workspace_agent_harness/benchmarks.py` adds one small suite-loading Interface. It hides Git pin verification, clean-task-worktree checks, manifest/task-set parsing, strict positive timeout/frontmatter audit, upstream-grader non-execution, frozen Suite identity construction, and vertical seed/control/ineligibility composition.
2. `workspace_agent_harness/benchmark_configs/pinchbench-{core,full}-v2.0.0.json` pin the requested upstream source. Real-source P0 audit resolves 21 core and 147 full cases. Every case is pre-run ineligible with `pinchbench.translation_not_frozen`; no upstream grader is imported or executed.
3. The audit retains the pinned upstream discrepancy `task_polymarket_briefing`: manifest category `research`, frontmatter category `Research`. The manifest remains canonical and the discrepancy remains in source provenance.
4. `workspace_agent_harness/benchmark_configs/vertical-evidence-v1.json` fixes 30 original case IDs/scopes, exactly 15 per proof Pack. Only `paid-revenue-by-region-v1` and `repair-slugify-v1` map to implemented `RunRequest` values; their configured fixture/evaluator IDs are checked against the real Pack `ControlProjection` and exact identities are retained. The other 28 remain pre-run ineligible with `vertical.case_not_implemented`.
5. A one-repetition development configuration smoke retains all 30 case records, attempts 2, passes the 2 existing deterministic seeds, and reports 28 ineligible. This is configuration evidence, not a 2/2 benchmark score.

Candidate suite identities at the reviewed working snapshot:

- PinchBench core: `sha256:7f79aeeb5bd4078cf3fb16844ac032163b9a7ec18efcb6464ca4ec72e3fcedda`;
- PinchBench full: `sha256:540198e6121660a92e217cab0c18dfebdde73a60a09b1b6b9b2d760831c19e06`;
- vertical evidence config: `sha256:834a3141470bb69acb69b7a37241bd1753f92a64613b9b94623f360b47d85005`.

First independent benchmark-configuration review: REJECT. It found that the initial catalog named the two seed evaluators incorrectly and that the loader would rehash forged eligible fixture/evaluator claims instead of comparing them with the execution control plane; it also found that missing and non-positive PinchBench timeouts were accepted. The Working remediation corrected both evaluator IDs, derived and validated the real seed `ControlProjection`, retained resolved identities in source provenance, and required every task timeout to be a positive integer.

Second independent review: ACCEPT for the ordinary configuration-only boundary. Independent probes rejected forged eligible fixture/evaluator values and missing/zero/negative/non-integer timeouts; linked resolved controls to both Pack compilation and actual RunReport provenance; retained 21/147 Pinch cases as ineligible; retained a 30-case vertical denominator with 2 attempted seeds and 28 ineligible cases; and rebuilt/installed the wheel with all locks present. The review explicitly excludes benchmark translation/execution, official compatibility, public numbers, remaining case implementation, high-risk security Claims, VPF, factual-ledger, and resume changes.

No external benchmark attempt, provider call, public number, official compatibility Claim, Verified Project Fact, factual-ledger change, or resume change is part of this checkpoint.

## Runtime regression automation — #154

[WorkOrder #154](https://github.com/pym96/Pan-agent/issues/154), Criteria CI1.1 (prospective filesystem-premise repair), adds CPU-only installed-runtime CI on accepted base `68b1ca3a1ab9b8cb412e651b7150b4adc658b6a2`. Scope is workflow/test orchestration and documentation; Runtime and package/lock bytes remain unchanged. See [entry](../../scripts/runtime-ci/README.md) and [evidence index](../evidence/runtime-ci/README.md). Builder candidates require separate exact-SHA Regulator acceptance; CI green is not that acceptance.

### #154 post-integration test-premise repair — CI1.2

Main `8702f34d0dd6cc52c2a3ec6e83fd10e44dc6f8b4` passed independent CI1.1 review but subsequent main Node26 CI failed a shared file-capture rejection assertion. Same-workorder CI1.2 permits only per-mode test diagnostics and an explicitly metadata-observable same-size mutation fixture, plus these records. No Runtime change; original failure mode and cause remain unknown. Independent exact-SHA review and both main workflows remain required. No next Pan work is authorized by this repair.
