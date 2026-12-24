# Tools

Tools implement AgentTool using Node APIs. [Session modes](../../README.md#choose-a-session-mode) select authorization and the execution boundary.

- [`authorized-file.ts`](authorized-file.ts): Criteria 1.1 final checks, non-following handles, exclusive creation and honest partial-effect records.

- [`pan-trusted-local-tools.ts`](pan-trusted-local-tools.ts): existing read/write/edit/bash implementations and factory.

- [open-url.ts](open-url.ts) validates a single public web URL and sends it as data to a fixed host launcher. The session checks the current grant before dispatch. The browser receives no sandbox guarantees.

- [web-fetch.ts](web-fetch.ts) implements the model-callable document reader in native public and full-access modes.

[Web recovery](web-recovery.ts) bounds each public document or single GitHub API call to one retry within 15 seconds. The first attempt gets 7.5 seconds for connection and headers, then the body may use the remaining call budget. A reset, timeout or HTTP 502/503/504 before a usable response can trigger one fresh read. Each attempt checks the route and destination. Receiving a body or following a redirect ends retry eligibility.

The minimum pause is 100 ms. Pan honors valid Retry-After delta seconds or HTTP dates (IMF-fixdate) and retries HTTP 429 only with a valid delay. It returns wait guidance when the delay exceeds two seconds or cannot fit the call budget. Invalid delays disable automatic retries. Pan checks outstanding waits against each actual endpoint before connecting, including redirect targets, overview parts and the raw LICENSE fallback. Different queries keep independent waits. A valid delay too large for safe millisecond arithmetic blocks that endpoint for the rest of the task. A fresh task has no stored wait.

For the [macOS GitHub VPN path](../../README.md), [system proxy discovery](../sandbox/native/system-proxy.ts) distinguishes an explicit disabled snapshot from missing, conflicting or unsupported settings. Each numeric route check has a 1.5-second timeout within the current read deadline. The [native document reader](../sandbox/native/network.ts) verifies the selected peer and uses the original hostname for TLS. Only the observed network and cached host route formats with an IPv4 gateway are recognized. Other tunnel configurations may still require a supported proxy or ordinary public DNS. The generic broker cannot select the VPN path.

A GitHub API license 403/429 selects the existing raw license fallback directly. Neither a fallback nor an overview gets its own retry.

### Task recovery for GitHub reads

[The native reader](../sandbox/native/network.ts) checks the actual HTTPS target and [GitHub rate-limit headers](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). On a 403 or 429, one remaining-count header of `0` and an absent or `core` resource establish exhaustion. The task holds other `api.github.com/repos` and `/repositories` paths, including redirects and queries across repositories. It leaves search, GraphQL, the raw host and other origins independent. Classification ignores path case and decodes percent escapes. Actual request URLs and page identities stay intact.

The wait uses the later of a future reset (epoch seconds) and a valid Retry-After. A missing, duplicate, stale or malformed reset uses a local 60-second hold. Pan bounds shared header delays to one day of plausible clock range for the hourly quota. It treats later reset dates as invalid and honors longer Retry-After values only for the exact endpoint. Holds use monotonic elapsed time and never make a task sleep through exhaustion.

[Web fetch](web-fetch.ts) can use one additional GET for a throttled root or README. Its only target is `https://raw.githubusercontent.com/OWNER/REPO/HEAD/README.md`, through the ordinary public document policy with redirects refused. A scoped comparison must grant the root or the actual raw URL. Success names the source and reports metadata separately. If raw text is unavailable, a validated overview can return its metadata alone. The worst case is three attempts in 15 seconds, including either the metadata read or a transient retry. The separate `/repo` command still has at most two requests and no raw fallback.

The kernel counts unchanged failed reads and page references by URL and offset in read-only tasks. A new validated result clears the counts. Expiry permits another attempt and a fresh task starts empty. Skipped calls stay paired and consume the usual tool budget. The kernel checks the entire batch. Any new evidence gives the model a chance to use it. Intervening denied tools cannot reset a stall. A second batch with a blocked read and no progress ends the task with `no_read_progress`.

If a raw README times out at the shared deadline, the initial root page can still return previously validated metadata and an explicit timeout. This starts no new reads. Operator cancellation still cancels the request.
