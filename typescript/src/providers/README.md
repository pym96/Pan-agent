# Providers

The CLI selects adapters that implement the shared model protocol. The two chat-completion providers use [chat-completion-wire.ts](chat-completion-wire.ts) for incremental UTF-8/SSE framing, response identity fields, tool definitions and fragmented tool calls. An adapter supplies its own protocol error constructor and code prefix. Each adapter owns its request settings, cancellation, private continuation, usage requirements, finish reasons, and emission of provisional public text.

- [DeepSeek](deepseek/README.md) validates usage and provider-specific token fields.
- [Kimi](kimi/README.md) supports legacy and K3 profiles, optional usage and source-settlement observations.
- [Faux](faux/README.md) provides deterministic model exchanges and asynchronous text fragments.
