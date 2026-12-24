# Shared protocol

This Module has no dependency on concrete implementations.

- [`canonical-protocol.ts`](canonical-protocol.ts): canonical messages, results, usage and validation.
- [`agent-tool.ts`](agent-tool.ts): Tool definition, argument validation and execution contract.
- [`model-adapter-contract.ts`](model-adapter-contract.ts): canonical model exchange contract.

[model-adapter-contract.ts](model-adapter-contract.ts) also declares the optional ModelProgressSink. It carries public text only, never canonical messages, ToolCalls or raw Provider events.

## Tool results v1

[ToolOutcome](tool-outcome.ts) travels on each new Native `tool_result`, its `tool.settled` observation and checkpoint. The call ID, name, content, error flag and private details keep their original fields. Input validation and policy checks still precede effects. Output validation occurs after execution and cannot undo changes.

| Success data kind | Checked payload | Effect |
| --- | --- | --- |
| read | UTF-8 byte count agrees with the returned text, no mutations recorded | none |
| write, edit | Bytes, write receipt and requested edit count where applicable | committed |
| bash | Exit 0 with matching command, streams and exact rendered settlement, or the approved fallback pwd result | unknown |
| open_url | Host launcher accepted the request. Browser delivery and rendering are unverified. | unknown |
| web_fetch, page_reference | Document source, text and pagination, or a prior page notice | none |
| content | Legacy typed content blocks, optional custom `validateOutput(result, args)` | unknown |

`AgentTool.outputKind` binds the built-in schema to its tool name. A distinct tool derived from a renamed definition falls back to content validation. Return at least one block on success, including an empty text block for empty files. Successful text stays intact. Recovery is `continue`. An invalid result produces `invalid_output` with unknown effects. Old checkpoints without an outcome remain readable and keep the original data.

For native files, the receipt must match the tool, call ID, bound workspace and requested path resolved under that workspace. The same call-to-target check applies to v1 context restored from checkpoints. Successful shell output must agree with its process receipt, including the exact status line. Only the existing manual host fallback returns plain `pwd` output without that line.

Failures carry a stable code, category, safe explanation, effect and recovery action. [The code table](tool-outcome.ts) defines the permitted diagnostics. A legacy error or exception defaults to `tool_failed` with unknown effects. A failed file operation that already created directories or a file, or truncated the file, reports `partial`. Effects concern the requested mutation. A document read can still make network requests. Shell side effects remain unknown even at exit 0. The recovery field is advisory. Only an eligible [public GET](../tools/README.md) can retry inside one tool invocation. A webRead receipt records logical read attempts, observed origin GETs when instrumented, redirects, retry reason, fallback and any outstanding wait. The deferred flag marks a request held by an earlier wait. Model diagnostics and replay check status-derived minimum GET counts, wait eligibility and successful fallback provenance. A legacy result without the receipt makes no retry claim.

Kimi and DeepSeek get compact failure guidance for the matching call. A nonzero Bash exit can also include the existing public command result as quoted untrusted data. To retain both the leading diagnostic and final status on long failures, it includes the first and last 2,048 UTF-16 units. Authorization evidence, full diagnostics and effect receipts stay in the local trace. Content already intended for the model, including file text and command output, still requires care with sensitive data.

A `webRead.readme` receipt records the queryless request URL and offset, the fixed raw target, API status, whether the API was held, the wait and the metadata and raw outcomes. A partial metadata response names the API source. On raw success any separately retained metadata is `untrustedMetadata`. The body, source, notice, attempts and observed sends must agree before replay can index an alternate raw page. Reuse guidance requires earlier nonblank source text at the same raw URL and offset. Old failure records without a request binding provide no raw address. `repeated_read` settles a skipped public read with zero attempts and zero sends.

### Repeated reads

Only an authorized missing target, including a missing ancestor, can suppress a later Native workspace read. The task signal and resolved path identify the observation. Offsets and limits cannot affect absence. Each repeat validates arguments and comparison scope and rechecks file policy, approval revision, recorded path identities and missing state. If unchanged, `repeated_missing` settles the new call with its own ID and full budget charge without another approval or content read. This observation grants no access. Any failed recheck goes through normal dispatch and authorization.

A new task or resume starts fresh. No suppression applies to manual host fallback, changed targets, rejected approvals, mutations, commands or mutable DNS and transport failures. A server-requested wait may defer another read of the same URL. The native document reader stages one page per call. Progress advances only after the wrapped result passes schema validation and matches that call's produced text. A reference needs a previous successful body for the same task, mode, canonical URL and offset. A rejected page leaves the next explicit request free to read again. On context import the validator reconstructs matching notices from successful v1 bodies within each user turn. Direct tool calls still receive their original result immediately and use separate progress. As with the underlying file checks, metadata observations are point-in-time snapshots.

[png.ts](png.ts) checks one non-interlaced 8-bit PNG. The smaller of the configured attachment limit and 5 MiB applies. Validation checks framing, CRCs, chunk order, dimensions, bounded decompression and scanline filters. This subset has a 16 MP ceiling and a maximum of 8192 pixels per axis. Ancillary metadata can travel with an original PNG. The adapter contract marks one-shot exchanges as isolated so ordinary continuation state remains separate.
