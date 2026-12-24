# Tests

## Current checks

Run `python3 -m pytest` from the root for the standalone offline governance, summary and history-selection tests. The default paths in [pyproject.toml](../pyproject.toml) keep old Python imports and scripts with setup side effects out of discovery. Invoke other suites by path with their own prerequisites.

- [Runtime CI](../scripts/runtime-ci/README.md) builds the package and runs the full source and installed CLI gate. The [installed tests](execution150/README.md) require the package fixture. The Docker gate has separate authorization.
- The [web deployment](../apps/evidence-web/deploy/README.md), [benchmark environment](../scripts/benchmark-env/README.md), [benchmark subset](../scripts/benchmark-subset/README.md) and [Harbor](../scripts/harbor/README.md) checks retain their own entry points.

## Historical tests

Use the [pinned checkout](../scripts/history-replay/README.md) for the original tests described below, including the Python runtime suites and original glossary assertions.

WorkOrder #24's authoritative TypeScript cutover checks live in [`../typescript/test/conformance.test.ts`](../typescript/test/conformance.test.ts) and [`../typescript/test/cutover-contract.test.ts`](../typescript/test/cutover-contract.test.ts). The first maps implementation-neutral JSON fixtures through the public `GeneralAgentSession`; the second anchors the default route, lane classifications, supersession ADR, and absence of a cross-language product dependency. Run both with `npm --prefix typescript run conformance`.

The active TypeScript/Pi tracer bullet has its separate deterministic suites at [`../typescript/test/general-agent.test.ts`](../typescript/test/general-agent.test.ts) (session/tools/TUI seam) and [`../typescript/test/memory-lanes.test.ts`](../typescript/test/memory-lanes.test.ts) (WorkOrder #25: archive-first durability, interrupted recovery prefixes, sealed immutability across four states, tamper detection, zero-effect list/inspect/replay, credential-canary and restricted-reasoning exclusion, ledger reference/supersession, Runbook revision binding, CLI memory-root validation). Run `npm --prefix typescript run check` from the repository root. It uses Pi's Faux Provider and the same `GeneralAgentSession`/tool seams as the real DeepSeek Adapter, with zero network, credential, balance, or paid-model calls.

The accepted implementation baseline is split across:

- `test_package_identity.py`;
- `test_runtime.py`;
- `test_trace.py`.

`test_general_runtime_contract.py` exercises the accepted ADR-0009 caller Interface: two exact Pack selectors through one Runtime, explicit Adapter configuration identity, recomputed and per-run revalidated Pack content, fail-closed task admission, authority non-escalation, and terminable evaluator failure/limit isolation. `test_proof_packs.py` also rebinding-probes live data/coding helpers to verify registered execution uses its frozen globals snapshot.

`test_benchmark_campaign_contract.py` exercises accepted ADR-0010 behavior: recomputed source/case/transform/Suite identity, exact selection, baseline provenance retention across all-Runtime-error campaigns, visible pre-run ineligibility, failure attribution, usage aggregation, failed-attempt cost retention, and append-only raw attempt artifacts. The campaign calls only the injected Runtime's public `run` seam.

`test_regulator_negative_probes.py` was authored by the independent Regulator session reviewing the 2026-08-19 backlog (fifth independent review), not by the Working Agent. It probes module data-global rebinding fail-closed revalidation, original-helper `__code__` replacement, evaluator process-group timeout cleanup with a grandchild process, Pack method rebinding, forged evaluator identity, resource traversal, caller-wider-than-ceiling authority, campaign root overlap, repetition append-only artifacts, and unregistered required packs.

`test_regulator_react_mvp_probes.py` was authored by the independent Regulator session reviewing the 2026-08-20..23 ReAct MVP backlog (sixth review): summary slot-identity and config-hash tampering must fail closed, and extra protocol-contract rejections (unexpected fields, non-bash tool, config byte drift) stay pinned.

`test_proof_packs.py` is the concrete Generality Proof integration contract. It must run the accepted `data-analysis` and `workspace-coding` seed Pack Adapters through one Runtime and one Model Adapter while preserving distinct capability and evaluator behavior.

`test_benchmark_configuration.py` exercises the configured benchmark seam: exact PinchBench commit/tree/manifest locks, clean-worktree and task-set drift rejection, required positive-integer task timeouts, non-execution of embedded grader text, manifest/frontmatter discrepancy provenance, exact 15+15 vertical denominators, eligible seed fixture/evaluator binding to the real Pack `ControlProjection`, and a development campaign in which only the two implemented seeds are attempted while 28 cases remain visibly ineligible.

`test_react_mvp.py` exercises the Phase 0 mechanism seam: the DeepSeek request locks provider thinking off and JSON-object output; Act-only rejects visible thought; ReAct requires a bounded thought and bash-only action; observations enter the next call through the existing `AgentLoop`; full stdout/stderr survive model-visible truncation with hashes; and the five-case/two-variant/three-repetition configuration rejects drift.

`test_react_mvp_summary.py` exercises the deterministic Phase 0 matrix summary: expected slots come from the frozen configuration, incomplete attempt artifacts remain infrastructure/artifact failures rather than unresolved task outcomes, and missing provider-usage records remain visible in call coverage.

`test_protocol_reliability.py` exercises the frozen post-ReAct protocol gate: exact 16+8 real-context corpus reconstruction, JSON/Strict historical-context equality, Strict schema constraints and thought placement, L0-L3 separation, one bounded repair message, credential-free lossless request/response retention, and Wilson intervals.

`test_protocol_reliability_summary.py` proves original legality and post-repair legality/cost remain separate, tampered raw response artifacts fail closed, and a different non-empty fingerprint stops within one transport while separate JSON/Strict fingerprints remain allowed.

`test_protocol_max_token_sensitivity.py` proves the exact 75-slot v1.1 and 25-slot 16K extension matrices, verifies that payload arms differ only in `max_tokens`, locks the extension to the completed v1.1 summary/manifest, checks returned marker diagnostics, excludes credentials, and rejects tampered response artifacts.

`test_translation_adapter.py` exercises WorkOrder #4's offline typed seam: native assistant tool-call and paired tool-result history round-trips correlation IDs; legacy/native history and thought/command reasoning remain independent; reasoning never enters canonical executable arguments; only `ModelProfile.max_output_tokens` controls the translated request; and length, malformed JSON, schema drift, missing/duplicate/reused IDs, orphan results, and multi-call output fail before action execution. Secret-free fixture provenance lives under [`fixtures/translation/manifest.json`](fixtures/translation/manifest.json), including the minimized retained DSML-runaway locator. The four-cell dry-run is deterministic, makes zero calls, and reports no causal result.

`test_evented_agent.py` exercises WorkOrder #6's evented Runtime slice plus WorkOrder #21's batch admission and #22's tool-lifecycle seam: one admitted deterministic tool round trip, untyped multi-action rejection, zero-effect batch step-limit rejection, ordered Human/PTY facts inside one tool execution, `run-event/v1` sequence/hash/causal/terminal invariants, read-only replay, cancellation settlement, and terminal-consumer deletion equivalence.

`test_evented_tui.py` drives the documented Python entry through a real pseudo-terminal. It covers non-blank Unicode input, blank-input refusal without a Run, one-tool completion, Ctrl-C during exchange, process exits, repeated compact/expanded/trace switching, malformed selection, visibility-filtered replay, equality between live and replay projections, WorkOrder #7's bounded long proactive-compaction output, and WorkOrder #8's successful/exhausted overflow paths.

`test_tui_views.py` exercises WorkOrder #10's pure projection seam: one retained sequence yields three view contracts; in-flight/candidate/admitted state remains distinct; public/expanded/restricted/secret-ref/never-display policy and credential/reasoning denial are identical across live rendering and replay; long text is content-addressed; and view/replay consumers cannot change Gateway turns, Event Log bytes, terminal state, or a Behavioral Eval verdict.

`test_live_tui.py` exercises WorkOrder #21's reusable product slice plus #22's opt-in composition with zero real calls: identity-bound multi-ToolCall admission; default-profile preservation of the accepted `12/16/300` Run limits, `60`-second transport timeout, and reasoning-required fail-closed admission; trusted-local-profile raised limits, `240`-second transport timeout, and optional empty/missing reasoning admission with replay; whole-batch preflight; actual CLI default/opt-in boundaries; fake-model write/shell/Observation/final flow; Human PTY acceptance and rejection; retained shell/PTY lifecycle identities; replay inertness; multiple fresh-context Runs; semantic overflow recovery; cancellation/failure return; display denial; path/unknown/malformed fail-closed behavior; atomic bounded writes; and non-executing syntax verification.

`test_trusted_local.py` crosses #22's real host process and POSIX PTY seams without a Provider: typed nonzero exit, bounded model preview plus lossless streams, credential-free child environment, workspace-local `.venv`, timeout/cancellation process-group cleanup with descendant-effect probes, exact Human acceptance/rejection, cancellation of a pending confirmation without another input line or child, an affirmative-answer/cancellation race won by cancellation, post-acceptance pre-spawn cancellation with no artifact dir or adapter call, POSIX pre-spawn fail-closed cancellation, printable-ASCII-only confirmation display covering ESC/Tab/CR/LF, DEL (U+007F), C1 CSI (U+009B), bidi override (U+202E), Unicode line/paragraph separators (U+2028/U+2029), display reversibility, and unmodified execution fidelity, terminal input forwarding/restoration, local-only PTY transcript identity, and the content-bound [`fixtures/trusted_local/`](fixtures/trusted_local/) terminal `snake.py` quit fixture.

`test_semantic_context.py` exercises WorkOrder #7 through public seams: exact versus semantic fit controls, known-window proactive triggering, source-attributed summary and active-commitment preservation, atomic single- and multi-call assistant turns with every paired result, exact artifact recovery through two stores, replay equivalence, fail-closed non-fitting projections, and refusal to truncate an oversized active request.

`test_context_overflow_recovery.py` exercises WorkOrder #8 through the public AgentLoop/ModelGateway/Context-projector seams: only typed Context overflow enters recovery; the original failed exchange and per-attempt accounting remain separate; fallback/unknown windows do not block the first call; the #7 semantic summary preserves exact source semantics without truncation; one retry succeeds through normal admission or exhausts explicitly; unrelated failures remain distinct; malformed retry candidates execute no tool; and the exact-history projector cannot fake semantic recovery.

`test_agent_loop_behavioral_eval.py` exercises WorkOrder #9's exact 12-case/four-family manifest through the public evented `AgentLoop.run(...)` seam, verifies reference actions and model-visible recovery observations against protected exact oracles, keeps Runtime terminal status separate from evaluator verdict, distinguishes Provider/protocol/Context/tool/policy/task failures, rejects count/category/hash/oracle/limit/environment/tool/prose drift before execution, proves nested fixture immutability, compares repeated byte-stable reports, and reconstructs the same report from Event Logs with zero Gateway or Tool Adapter calls.

`test_deepseek_live_gateway.py` exercises WorkOrder #11 Stage A's native DeepSeek request/response Translation, separate restricted reasoning/native tool history, typed terminal functions, injected constructor-time-zero-I/O HTTP Adapter, exact secret-free exchange retention, Provider failure classification, and fail-closed admission. It proves malformed/multiple/missing-reasoning responses execute no tool and restricted reasoning never enters Event Log or TUI views.

`test_deepseek_live_campaign.py` exercises WorkOrder #11 Stage A's content-hashed paired 120-slot lock, act-once terminal, verified live Context policy, constructor-time-zero-I/O balance Adapter, CNY/call/Token/model/fingerprint stops, append-only denominator reconstruction, and exclusive dry-run CLI with `0` model and balance calls.

`test_deepseek_live_runner.py` exercises WorkOrder #11 Stage A-R only through the production runner seam: repaired identity/acknowledgement, deterministic 120-slot high-seam composition, intent/authorization/settlement ordering, typed dispatch exceptions, balance/usage/persistence/cancellation/fingerprint/transport stops, 600-call ceiling, duplicate invocation, full denominator reconstruction, and byte-stable default preview. Every Provider and balance Adapter is a local fake; real balance queries, model calls, and cost remain `0 / 0 / CNY 0`.

`test_deepseek_live_v3_gateway.py`, `test_deepseek_live_v3_campaign.py`, and `test_deepseek_live_v3_runner.py` exercise WorkOrder #19's zero-call v3 seam: exact omission of request-level `tool_choice`; retained Thinking/tools/endpoint/output factors; tool, typed-terminal, and ordinary-final admission; restricted reasoning replay/privacy; malformed/ambiguous/history/identity/HTTP rejection; content-hashed v2-linked lock; byte-stable 120-slot preview; v2 preservation; old-ack rejection; and fail-on-use Provider/balance Adapters. The Gateway suite also pins #22's separately identity-bound optional-reasoning policy: empty or absent reasoning normalizes to `None` and round-trips safely, while non-text reasoning remains rejected. Credential reads, balance queries, model calls, formal Runs, and cost remain `0 / 0 / 0 / 0 / CNY 0`.

Run the full handoff command with:

```bash
python3 -m unittest discover -s tests -p 'test_*.py' -v
```

The complete suite must be green for the implementation candidate. That result does not establish an external benchmark result, official PinchBench compatibility, or independent acceptance.

`test_regulator_protocol_probes.py` was authored by the independent Regulator session reviewing the 2026-08-23/24 protocol-reliability and max-token-sensitivity backlog (seventh/eighth review): config byte drift, corpus drift, and forged corpus-pointer binding must fail closed at the loader.

`test_governance_docs.py` anchors WorkOrder #26's operational Acceptance-Criteria contract (Criteria-Version `1.0`) without parsing it: the canonical verification governance must require the blocking-criterion shape, oracle types, open-domain invariants, measurement/stochastic fields, protocolized Human judgment, `PASS | FAIL | NOT_EVALUABLE` with `criterion_failed`/`evidence_incomplete`, rejection mapping, append-only freeze, repair carry-forward, verification depth, and the manual Criteria Lint v1; the issue-tracker conventions must require the frozen contract at `ready-for-agent` promotion, name the Criteria-Version in Handoff/Verdict, and defer to the canonical document; and the project Agent map must remain a router without contract prose.

- [execution150](execution150/README.md): test-only pytest installed CLI and actual Docker gates.
