# Terminal presentation

- [tui.ts](tui.ts): preserved legacy renderers and `runTui`; omitted optional presentation keeps Reference behavior.
- [presentation.ts](presentation.ts): compact/details/replay projection, safe external text, 80-code-point identifier policy and count provenance.
- [terminal-input.ts](terminal-input.ts): one editable draft, cursor movement and progress redraw; no task queue.
- [compact-tui.ts](compact-tui.ts): confirmation, local commands, Session lifecycle and retained archive inspection.

The Native [CLI](../cli.ts) explicitly constructs and attaches the compact presentation. Its observation boundary catches synchronous display errors so Session cannot misclassify them as archive failure. No module here implements a model/tool loop or writes an archive.

See the [#42 guide](../../../docs/design/native-compact-tui.md) for the offline demo and review requirements.

#44 [streaming policy](../../../docs/design/native-streaming-tui.md) adds framed provisional public text, surrogate-safe incremental escaping and bounded visual-line redraw above the editable draft. Product-owned labels are English; data language and legacy renderers are unchanged.

[attachment-picker.ts](attachment-picker.ts) owns idle selection/preview/removal and calls [input preparation](../input/README.md); TerminalInput provides an optional idle key interceptor. Presentation decodes only intact recorded snapshots.

[Criteria 1.1 repair](../../../docs/design/native-file-input-repair.md): picker navigation aliases and Node grapheme cursor; TerminalInput renders an optional persistent composer hint. Snapshot/Context/execution semantics stay in their existing modules.

[TUI A contract](../../../docs/design/native-daily-workspace.md): [daily-workspace.ts](daily-workspace.ts) owns the Native TTY view and focus; [daily-editor.ts](daily-editor.ts) owns grapheme draft editing and visual wrapping. The earlier compact input remains the non-TTY path.

#47 repair navigation: [Criteria-Version 1.1](https://github.com/pym96/Pan-agent/issues/47#issuecomment-5597954262) covers SGR wheel, source-content reflow anchors, admitted prompt recall and Tab attachment. Startup y remains; old 1.0 evidence is retained.

#47 Criteria-Version 1.2 adds timer-free compatibility framing (Ctrl-G Back, ESC prefix only) and immutable raw-prefix screen evidence. Old 1.1 grids remain historical failed evidence.
[framed-input.ts](framed-input.ts) owns bounded incremental compatibility input framing.

[Copy output](copy-output.ts) sanitizes explicit clipboard payloads and produces the private text-file fallback. The daily workspace commits finalized messages to the terminal’s primary buffer. The cursor stays on the draft. Model waits, tools and provisional public text appear above it. The first text paints immediately. Later deltas in a burst share a redraw, cancelled on a view change or settlement. Up to eight rows show the recent tail at the current terminal width. Each row reserves two cells for the reply marker and one for wrapping. A resize lays out the preview again from the bounded text tail. With the heading and spacing, the temporary area plus draft fits 40×12. Wide rows use native continuation through the draft, relying on xterm-style handling of the active cursor line. Terminals that disable automatic wrapping or reflow the active line differently can leave display artifacts during resize. The temporary area reserves up to two cells per non-ASCII code point, even if the terminal joins several into one glyph. The one-line draft follows the caret and uses the terminal’s saved cursor position. A cluster wider than the available row can appear as an ellipsis in the draft or preview. This leaves the source intact. Live tools show the current action or complete counts. Open activity for details. The full-width result comes from the returned text, including any partial result. The view adds word breaks only for display. Ctrl-Y uses logical source text with clipboard sanitization. Bracketed paste normalizes CRLF and CR on completion of the input frame. Historical and provider CR characters still use visible escaping. Pickers, approvals and multiline editing temporarily use a separate screen that is discarded when the view closes.

Submitted prompts use a white-on-blue band with an inset **You** heading. Pan's replies, tool activity and the editable draft use the terminal background. The band uses 256-color SGR and the terminal's background erase for empty cells so copies do not pick up padding spaces. Support for background erase, wide glyphs and reflow of old lines varies by terminal. Set `NO_COLOR=1` for a plain `── You ────` divider. `TERM=dumb` also uses the plain divider. These decorations stay out of the prompt and Ctrl-Y payload.

[Tool activity](tool-activity.ts) validates recorded [v1 results](../protocol/README.md#tool-results-v1) before displaying diagnostics. The daily transcript highlights one failure, prioritizing uncertain effects. Open activity, `:details` or `:replay RUN_ID` for codes, recovery and effects in call order. Historical results keep their recorded error flags. Malformed v1 successes count as unverified. Explicit copies still include retained public tool output. Public reads show attempts and any automatic retry in details, copies and replay. A successful GitHub read can show `macOS VPN` for its final transport. The route report, interface name and peer address stay out of the record. An overview-only comparison asks for the specific document URL or text. Treat tool output and model text as untrusted.

When a public document is missing, the daily view and replay distinguish the end of a model turn from the availability of source text. They use the [read receipt](../protocol/README.md#tool-results-v1) for README fallback, retained metadata and waits. Only validated, nonblank pages establish retrieved text. The view cannot infer how many documents the question requires.

For local and public comparisons, the source notice counts distinct named files, recorded snapshots and requested URLs with nonblank text. Repeated reads, page references and unrelated results add no sources. A retrieved excerpt can be incomplete. The notice does not evaluate the model’s analysis. It never dispatches another tool or changes run status.

Replay checks the cause against the tool and the effect against file and process receipts. Contradictions leave effects unknown. Each new successful web body observation records its numeric `pageOffset`, including zero. The start event keeps the URL redacted. References require an earlier validated body in this run with the same URL, explicit offset and expected continuation notice. Historical bodies remain available when their offsets are absent. They cannot establish a matching reference.

The same receipt checks apply to built-in successes (including generic content) and failures. A recorded operator refusal cannot establish a missing file. A process exit does not establish a timeout. Call, tool and run identities must agree where recorded. Session policy denials apply even to custom tools, whose own detail formats remain opaque. The view never derives a cause from diagnostic prose.

[Skill review](skill-review.ts) is an idle daily-terminal view. Ctrl-K or `:skills` browses metadata and inserts an explicit `@skill:name` reference. Pasted `@.agents/skills/name/` references and bare `@name` in a skill or URL comparison open review on submit. The parser excludes URLs, ordinary file extensions and remote qualifiers. Search orders exact, substring and nearby names. Levenshtein distance is capped at the smaller of three and one edit per three query characters. Ranking grants no access.

Tab in review captures only the indicated [document](../input/README.md), Ctrl-N records a gap, and Ctrl-P at the summary previews snapshots. Enter at the summary confirms model and archive exposure. Leaving the review discards its choices. Recalled prompts never carry a previous selection. The source notice counts distinct requested skills with nonblank recorded snapshots separately from web text. Copy and replay include scoped bindings and hashes. Full selected text is available through `:details`.

[Session mode summaries](session-mode.ts) show the effective launch choice in :details. In browser and web approval views, Page Down reveals the complete link before Allow once becomes available. Resize resets the review.

## Screenshot review

[image-review.ts](image-review.ts) runs in the interactive workspace. A leading absolute screenshot path and question open a review. Tab or Ctrl-O authorizes local capture. Enter on the last preview page submits the in-memory snapshot. Ctrl-G aborts capture and returns to the draft. The terminal, provider and logs outside Pan can retain content. Use [the package guide](../../README.md#ask-about-a-screenshot) for an example.

[Busy input](../../README.md#steer-or-queue-a-follow-up) lives in the daily composer. Ctrl-T adds a user message to an active task and Ctrl-F schedules an ordinary task after successful settlement. Ctrl-B opens the local queue and can restore a held item. Pending items stay out of prompt history, copy of the conversation, and archives. A successful steering exchange records `user.steered`. A planned call skipped before its start event records `tool.skipped`. If redirection arrives during start logging, the recorded settlement carries the `steered` error with no effect.
