# Task input preparation

[attachments.ts](attachments.ts) validates the aggregate byte policy, discovers eligible names and captures one explicitly selected immutable UTF-8 snapshot. [task-envelope.ts](task-envelope.ts) validates/encodes/decodes the versioned task string without filesystem access. The original attachment codec and picker depend only on this module and Node builtins.

[Design and contract](../../../docs/design/native-file-input.md) specify keys, byte-policy provenance, exact encoding and boundaries. Input preparation occurs above the unchanged session task-string seam; it does not change tool authority, Runtime or durable schemas.

## Scoped skill sources

[skill-sources.ts](skill-sources.ts) lists metadata for exactly three roots, in workspace, user-agents, user-codex order. Each root uses ASCII name order. It accepts one immediate directory level, an ASCII alphanumeric initial followed by letters, digits, underscores or hyphens, and a regular, singly linked `SKILL.md`. Canonical absolute anchors and their fixed descendants must resolve as spelled. Discovery, selection and final confirmation apply the [native protected-component policy](../runtime/native-paths.ts) to the entire path, including case variants of `id_rsa`, `id_ed25519`, `.key` and `.pem` names. Linux excludes nested mounts beneath each workspace or user anchor. Protected-path uncertainty and a configured read denial fail closed. Duplicate directory identities are listed once. The catalog reads no front matter or document bodies.

The following budgets bound work and review size for interactive use.

* A 64-character name fits two lines including the scope on a 40-column screen. An overfull root is discarded at entry 257 so filesystem enumeration order cannot pick the visible subset. At most 768 names enter ranking. The policy checks at most 64 configured protection anchors and disables this catalog if there are more.
* Eight requests cap the review list and the number of final identity rechecks. Each selected document must be nonblank UTF-8, at most 65,536 bytes. Combined skill text uses at most four full documents’ worth of bytes, 262,144. The remaining attachment allowance applies if smaller. The descriptor read stops at the observed size plus one byte, with no truncation.
* The picker rejects terminal control and format characters except tabs, CR and LF, obvious private paths and common credential patterns. These checks can reject examples and cannot recognize arbitrary secrets. Preview and review before sharing.

At selection, Pan compares the anchor, parent, root and skill-directory device/inode identities and the file revision (device, inode, mode, links, size, mtime and ctime with nanoseconds). It opens with no-follow and nonblocking flags, checks the opened descriptor and path before and after reading, then rechecks metadata before submission. These local filesystem checks do not provide an atomic snapshot of a concurrently changing tree. Submission always uses the captured bytes. No path lookup occurs during replay.

The internal v2 [task envelope](task-envelope.ts) records the original prompt, named requests with a scoped snapshot label or null, immutable attachments and their integrity. The public v1 codec is unchanged. Labels such as `skills/user-agents/foo/SKILL.md` are identifiers only. The session offers no local tools for the review. The [comparison router](../runtime/repository-overview.ts) derives public targets from the operator prompt alone.

[image.ts](image.ts) parses a proposed absolute PNG path without I/O. On explicit selection, Pan checks configured denies, protected components, direct ancestors, Linux mounts, link count and file identity before and after the bounded read. macOS /tmp and /var map to /private before review. An unresolved protected root blocks attachment. The preview holds captured bytes even if the file changes later.

[image-ocr.ts](image-ocr.ts) sends that buffer to the system recognizer over stdin. The fixed executable receives no user path, project environment or model credentials. Errors, empty results, the 15-second deadline and the 32 KiB output cap stop the action. No packages are downloaded.
