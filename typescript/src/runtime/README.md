# Runtime

Runtime consumes protocol contracts and memory; it does not import concrete Providers/Tools or the UI.

- [`session.ts`](session.ts): task admission and memory binding.
- [`repository-overview.ts`](repository-overview.ts) recognizes public GitHub overview turns and formats bounded source text before admission to the coding kernel.
- [`native-paths.ts`](native-paths.ts) supplies the protected-component predicate for macOS and Linux host file checks and the skill catalog, plus Linux mount metadata.
- [`authorization.ts`](authorization.ts): #49 session-owned approval, identity binding, same/different/unknown protected-path policy, read-only evidence/revalidation and Shell trust/revocation; see [ADR-0018](../../../docs/adr/0018-operation-scoped-authorization.md).
- [`agent-kernel.ts`](agent-kernel.ts): Kernel contract, observations and limits.
- [`turn-routing.ts`](turn-routing.ts) selects timing for a single active interactive task. A pending input blocks new effects and successful completion until resolved. Auxiliary requests use isolated adapters and reserve model calls from the same ledger. Main conversation turns and progress exclude the classifier.
- [`native-kernel.ts`](native-kernel.ts): existing iterative model/tool execution.

#44 adds SessionProgress (runId + turn + public delta) and a separately contained onProgressError diagnostic. This route is transient and closes on abort/settlement; SessionObservation and all existing execution/Context/memory semantics are unchanged.

- [`checkpoint.ts`](checkpoint.ts): private versioned Native state and awaited commit/invalidate barriers. `GeneralAgentSession.resumeTask` uses a new archive and the existing loop, without re-appending the user. Default runTask remains unchanged.

#111: optional pending/settled barriers preserve the single-tool response gap. Version2 recovery accepts only a trusted completed result or not-started resolution; default paths and version1 settled points retain their behavior. [Bounded consumer design](../../../docs/design/pan-web/operations111.md).

#150 candidate: NativeKernel consumes [shared admission](../execution/admission.ts); default local and scheduled IPC paths use one count algorithm. Session still owns ordinary authorization and task archives.

For an operator-selected screenshot, the session archives the question with a PNG or OCR marker. NativeKernel isolates the single model exchange, ignores prior messages, withholds streaming previews, rejects tool calls and PNG echoes and discards the temporary context. No image checkpoint is created. Replies remain in the archive and can quote visible content.
