import { ToolActivity } from "./tool-activity.ts";
import { decodeTaskInput } from "../input/task-envelope.ts";
import type { SessionProgress } from "../runtime/agent-kernel.ts";
import type { SessionObservation, TaskRunResult } from "../runtime/session.ts";

import { terminalText, identifierPreview } from "./daily-editor.ts";
export { terminalText, identifierPreview };
export function framed(label: string, text: string): string[] {
	return [label, ...text.split("\n").map(line => `│ ${terminalText(line)}`), "└─"];
}
export function skillDetails(input:ReturnType<typeof decodeTaskInput>):string[]{
 if(input?.version!==2)return [];
 return input.skills.map(({requested,source})=>{
  const snapshot=input.attachments.find(a=>a.path===source);
  return "@"+requested+" → "+(snapshot?snapshot.path+" · SHA-256 "+snapshot.sha256:"missing");
 });
}
const missing = "unavailable (not recorded)";
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const str = (value: unknown): string => typeof value === "string" ? value : "unavailable";
const restricted = new Set(["reasoning_content", "thinking", "authorization", "api_key"]);
/** Canonical arguments are public JSON; envelope fields are never selected. */
function publicArguments(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(publicArguments);
	if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => !restricted.has(key.toLowerCase())).map(([key, item]) => [key, publicArguments(item)]));
	return value;
}
function selected(value: unknown, keys: readonly string[]): Record<string, unknown> {
	const source = object(value);
	return Object.fromEntries(keys.filter(key => source[key] === null || ["string", "number", "boolean"].includes(typeof source[key])).map(key => [key, source[key]]));
}
function usageText(value: unknown): string {
	const usage = object(value);
	if (usage.status !== "reported") return "unavailable; total_tokens=unknown";
	return JSON.stringify({...selected(usage.value, ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]), cost: selected(object(usage.value).cost, ["input", "output", "cacheRead", "cacheWrite", "total"])});
}
function identityText(value: unknown): string {
	const source = object(value);
	return ["provider", "model", "responseId"].map(key => {
		const item = object(source[key]);
		return `${key}=${item.status === "reported" ? str(item.value) : "unavailable"}`;
	}).join(" · ");
}
const disposition = (value: unknown): string => ({completed:"Completed", cancelled:"Cancelled", model_error:"Model error", incomplete:"Incomplete", interrupted:"Interrupted"}[str(value)] ?? "Archive terminal unavailable");

export interface WorkspaceProjection {
 observe(event: SessionObservation): void;
 progress(event: SessionProgress): void;
 settle(result: TaskRunResult): void;
}

export interface CompactPresentation {
	observe(observation: SessionObservation): void;
	settle(result: TaskRunResult): void;
	replay(records: readonly Record<string, unknown>[], runId: string): void;
	details(copy?: (text: string) => void): void;
	attach(write: (line: string) => void, activity?: () => void, append?: (fragment: string) => void): void;
	progress?(progress: SessionProgress): void;
	progressError?(): void;
}

const workspaceViews = new WeakMap<CompactPresentation["attach"], WorkspaceProjection>();
/** Internal TTY registration; the public CompactPresentation interface remains unchanged. */
export function attachWorkspace(presentation: CompactPresentation, view: WorkspaceProjection): void { workspaceViews.set(presentation.attach, view); }

/** Projection owns only display state, never execution or persistence. */
export function createCompactPresentation(initialWrite: (line: string) => void = () => {}): CompactPresentation {
	let write = initialWrite, activity = () => {};
 const attach: CompactPresentation["attach"] = (nextWrite, nextActivity = () => {}, nextAppend = fragment => nextWrite(fragment)) => { write = nextWrite; activity = nextActivity; append = nextAppend; };
 const workspace = () => workspaceViews.get(attach);
	let append = (fragment: string) => write(fragment);
	let turn = 0, preview = "", unicodeTail = "", previewOpen = false;
	let renderedAccepted: string | undefined;
	let transientFailed = "";
	function safeFragment(text: string, finish = false): void {
		let value = unicodeTail + text; unicodeTail = "";
		if (!finish && /[\ud800-\udbff]$/.test(value)) { unicodeTail = value.slice(-1); value = value.slice(0, -1); }
		if (value) append(value.split("\n").map(terminalText).join("\n│ "));
	}
	function endPreview(): void {
		if (!previewOpen) return;
		safeFragment("", true); append("\n└─\n"); previewOpen = false;
	}
	let records: Record<string, unknown>[] = [];
	let result: TaskRunResult | undefined;
	let selectedId: string | undefined;
	let archived = false;
	const emit = (lines: readonly string[]) => { for (const line of lines) write(line); };
	const count = (type: string) => records[0]?.type === "run.started" ? records.filter(record => record.type === type).length : "unavailable (incomplete sequence)";
	const identifier = (record: Record<string, unknown>) => {
		const args = object(record.arguments);
		return typeof args.path === "string" ? args.path : typeof args.command === "string" ? args.command : "";
	};
	function attachedTask(task: string, full: boolean, line = write, field = (label: string, text: string) => emit(framed(label, text))): void {
		const decoded = decodeTaskInput(task);
		if (!decoded) { if (full) field("Task", task); return; }
		if (full) field("Original prompt (user data)", decoded.prompt);
		line(`Recorded attachments ${decoded.attachments.length} · selection-time snapshots · user data`);
		for(const binding of skillDetails(decoded))line(binding);
		for (const item of decoded.attachments) {
			field("Snapshot identity", `${item.path}\n${item.bytes} bytes\nSHA-256 ${item.sha256}`);
			if (full) field("Recorded snapshot content", item.text);
		}
	}
	let liveTools = new ToolActivity("");
	function progress(record: Record<string, unknown>): void {
		if (!archived) {
			if (record.type === "run.started") liveTools = new ToolActivity(str(record.runId));
			liveTools.observe(record);
			if (record.type === "tool.settled") {
				const call = liveTools.lookup(record.toolCallId);
				if (!call || call.malformed) { write("  Diagnostic unavailable · Verify effects before retrying · :details"); return; }
			}
		}
		if (record.type === "run.started") { write(record.taskKind === "repository_overview" ? "Reading public repository" : "Task running"); attachedTask(str(record.task), false); }
		if (record.type === "model.turn_started") write("  · Waiting for model");
		if (record.type === "tool.started") write(`  · ${terminalText(str(record.toolName))} ${identifierPreview(identifier(record))} · Waiting for tool · :details`);
		if (record.type === "tool.settled") write(`  ${record.isError === true ? "✗ Error" : "✓ Returned"} ${terminalText(str(record.toolName))} · :details`);
	}
	function toolActivity(): ToolActivity {
		if (archived) return ToolActivity.replay(records, selectedId ?? "");
		if (!workspace()) return liveTools;
		const tools = new ToolActivity(selectedId ?? "");
		for (const record of records) tools.observe(record);
		return tools;
	}
	function summary(): void {
		const tools = toolActivity();
		const terminal = [...records].reverse().find(record => record.type === "run.terminal");
		const seal = [...records].reverse().find(record => record.type === "run.settled");
		const status = result?.status ?? terminal?.status ?? seal?.settled_state;
		const finalText = result?.finalText ?? str([...records].reverse().find(record => (record.type === "model.turn_settled" && !record.failure || record.type === "repository.overview"))?.text ?? "");
		if (finalText && (archived || finalText !== renderedAccepted)) emit(framed(status === "completed" ? "Final answer" : "Partial response (task incomplete)", finalText));
		if (!archived && status !== "completed" && renderedAccepted && !transientFailed) write("Partial response — Run not completed");
		write(`${disposition(status)} (${terminalText(str(status))}) · Model calls ${result?.modelCalls ?? missing} · Tool results ${count("tool.settled")} · ${tools.outcomes} · :details for details`);
		if (!archived && status !== "completed" && result && result.toolCalls > 0 &&
			(result.runId !== selectedId || !tools.confirmedReadOnly(result.toolCalls))) write(`Check prior effects in the workspace and :replay ${terminalText(str(selectedId))} before submitting again. Pan has not retried these actions.`);
  if (status !== "completed") emit(framed("Terminal reason", str(result?.reason ?? terminal?.reason ?? seal?.reason)));
	}
	return {
		attach,
		progressError() { endPreview(); write("Display error: progress observer failed; execution continues."); },
		progress(event) {
			if (archived || result || event.runId !== selectedId || event.turn !== turn || !event.text) return;
			if (workspace()) { workspace()!.progress(event); return; }
			if (!previewOpen) { write("Responding… (provisional)"); append("│ "); previewOpen = true; }
			preview += event.text; safeFragment(event.text);
		},
		observe(observation) {
			if (observation.type === "run.started") { records = []; result = undefined; archived = false; selectedId = observation.runId; turn = 0; preview = ""; unicodeTail = ""; previewOpen = false; renderedAccepted = undefined; transientFailed = ""; }
			if (observation.type === "model.turn_started") { turn = observation.turn; preview = ""; unicodeTail = ""; }
			if (observation.type === "model.turn_settled") {
				endPreview();
				if (preview) {
					if (observation.failure || observation.stopReason === "length") {
						write("Partial response — interrupted (preview is not a completed response)");
						transientFailed = preview;
					} else write("Response received (provisional until Run settlement)");
				}
				if (!observation.failure) renderedAccepted = preview === observation.text && preview ? preview : undefined;
				turn = 0;
			}
			records.push(structuredClone(observation) as unknown as Record<string, unknown>);
			activity(); if (workspace()) workspace()!.observe(observation); else progress(observation as unknown as Record<string, unknown>);
		},
		settle(value) { endPreview(); result = structuredClone(value); if (workspace()) workspace()!.settle(value); else summary(); },
		replay(retained, runId) {
			records = structuredClone([...retained]); result = undefined; archived = true; selectedId = runId; renderedAccepted = undefined; transientFailed = ""; preview = ""; turn = 0;
			write(`Archived replay ${terminalText(runId)} · archived · zero execution`);
			write("Transient previews are not recorded; replay shows retained settled data only.");
			// The daily workspace renders its own read-only overlay.
			if (workspace()) return;
			const tools = toolActivity();
			for (const record of records) if (record.type === "run.started") progress(record);
			emit(tools.lines);
			summary();
		},
		details(copy) {
   const line = (text: string) => { write(text); copy?.(text); };
   const field = (label: string, text: string) => { emit(framed(label, text)); copy?.(label + "\n" + text); };
			if (!selectedId) { line("No submitted run yet. No run selected; submit a task or use :replay RUN_ID."); return; }
			line(`Run details ${terminalText(selectedId)} · ${archived ? "archived" : "live"}`);
			line(`Admitted tool calls ${result?.toolCalls ?? missing} · Tool start events ${count("tool.started")} · Tool results ${count("tool.settled")}`);
			line(`Model calls ${result?.modelCalls ?? missing} · Model start events ${count("model.turn_started")} · Model result events ${count("model.turn_settled")}`);
			const tools = toolActivity();
			line(tools.outcomes);
			for (const [i, diagnostic] of tools.lines.entries()) {
				if (tools.calls[i]?.malformed || tools.calls[i]?.readSummary || tools.calls[i]?.outcome?.kind === "failure") line(diagnostic);
			}
   const execution = records.find(record=>record.type==="execution.boundary");
   if(archived && typeof execution?.mode==="string" && ["adaptive","strict","auto","full-access"].includes(execution.mode))
    line("Recorded session mode: "+execution.mode+" · replay only");
			const policyHash = result?.policyHash ?? execution?.policyHash;
			if (typeof policyHash === "string" && /^[a-f0-9]{64}$/.test(policyHash)) field("Sandbox policy SHA-256", policyHash);
			for (const record of records) {
				switch (record.type) {
					case "run.started":
						attachedTask(str(record.task), true, line, field);
						field("Archive identity", JSON.stringify(selected(record, ["provider", "model", "runbook_revision"]))); break;
					case "model.turn_settled":
						field("Model identity and stop reason", `${identityText(record.identity)} · stop=${str(record.stopReason)}`);
						field("Usage", usageText(record.usage));
						field("Public model text", str(record.text));
						if (record.failure) field("Model error", JSON.stringify(selected(record.failure, ["category", "detail", "retryable"]))); break;
					case "user.steered":
						if (Array.isArray(record.texts)) for (const text of record.texts) field("Steer", str(text));
						break;
					case "tool.skipped":
						field("Skipped for steer", `${str(record.toolName)} · call=${str(record.toolCallId)}`); break;
					case "tool.started":
						if (tools.lookup(record.toolCallId)?.malformed) break;
						field("Tool start event (not proof of execution)", `${str(record.toolName)} · call=${str(record.toolCallId)}`);
						field("Full arguments", JSON.stringify(publicArguments(record.arguments), null, 2) ?? missing); break;
					case "tool.settled": {
						const call = tools.lookup(record.toolCallId);
						if (!call || call.malformed || typeof record.isError !== "boolean") {
							line("Tool result: diagnostic unavailable");
							break;
						}
						if (call.outcome?.kind === "success") line("Reported effect=" + call.outcome.effect);
						field(record.isError === true ? "Tool result: error" : "Tool result: success", `${str(record.toolName)} · call=${str(record.toolCallId)}`);
						field("Full tool result", str(record.text));
						field("Tool result metadata", JSON.stringify(selected(record.details, ["path", "bytes", "edits", "command", "cwd", "stdout", "stderr", "exitCode", "signal", "status", "spawned"]))); break;
					}
					case "repository.overview": field("Public repository read", `${str(record.transport)} · requests ${record.requests}\n${str(record.text)}`); break;
					case "run.terminal": field("Terminal", `${str(record.status)} · ${str(record.reason)}`); break;
					case "run.settled": field("Archive settlement", `${str(record.settled_state)} · ${str(record.reason)}`); break;
				}
			}
			if (transientFailed) field("Transient unfinished preview (not archived)", transientFailed);
			if (result) { line(`Archive sealed ${result.archiveSealed}`); field("Total Usage", usageText(result.usage)); }
		},
	};
}

/** Session treats observer exceptions as archive errors, so catch at the UI boundary. */
export function observeSafely(presentation: CompactPresentation, observation: SessionObservation, diagnostic: (line: string) => void): void {
	try { presentation.observe(observation); }
	catch (error) { try { diagnostic(`Display error (execution continues): ${terminalText(error instanceof Error ? error.message : "unknown")}`); } catch { /* An unwritable display cannot change execution. */ } }
}
