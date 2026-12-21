# Tools

Tools implement AgentTool using Node APIs. #49 prospectively enforces operation-scoped authorization; Shell remains host-user authority, not a sandbox.

- [`authorized-file.ts`](authorized-file.ts): Criteria 1.1 final checks, non-following handles, exclusive creation and honest partial-effect records.

- [`pan-trusted-local-tools.ts`](pan-trusted-local-tools.ts): existing read/write/edit/bash implementations and factory.

- [web-fetch.ts](web-fetch.ts) implements the model-callable document reader in native public mode.

[Web recovery](web-recovery.ts) bounds each public document or single GitHub API call to one retry within 15 seconds. The first attempt gets 7.5 seconds for connection and headers, then the body may use the remaining call budget. A reset, timeout or HTTP 502/503/504 before a usable response can trigger one fresh read. Each attempt checks the route and destination. Receiving a body or following a redirect ends retry eligibility.

The minimum pause is 100 ms. Pan honors valid Retry-After delta seconds or HTTP dates (IMF-fixdate) and retries HTTP 429 only with a valid delay. It returns wait guidance when the delay exceeds two seconds or cannot fit the call budget. Invalid delays disable automatic retries. Pan checks outstanding waits against each actual endpoint before connecting, including redirect targets, overview parts and the raw LICENSE fallback. Different queries keep independent waits. A valid delay too large for safe millisecond arithmetic blocks that endpoint for the rest of the task. A fresh task has no stored wait.

For the [macOS GitHub VPN path](../../README.md), [system proxy discovery](../sandbox/native/system-proxy.ts) distinguishes an explicit disabled snapshot from missing, conflicting or unsupported settings. Each numeric route check has a 1.5-second timeout within the current read deadline. The [native document reader](../sandbox/native/network.ts) verifies the selected peer and uses the original hostname for TLS. Only the observed network and cached host route formats with an IPv4 gateway are recognized. Other tunnel configurations may still require a supported proxy or ordinary public DNS. The generic broker cannot select the VPN path.

Repository overviews keep their separate two-request limit. A GitHub API license 403/429 selects the existing raw license fallback directly. Neither a fallback nor an overview gets its own retry.
