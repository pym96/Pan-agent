import { runCompactTui } from "./compact-tui.ts";
import type { CompactPresentation } from "./presentation.ts";
import { createCompactPresentation } from './presentation.ts';
import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";
import type { RunArchiveStore } from "../memory/run-archive.ts";
import type { GeneralAgentSession, SessionObservation, TaskRunResult } from "../runtime/session.ts";

export interface TuiOptions {
 readonly skillPolicy?: import("../input/skill-sources.ts").SkillPolicy;
 readonly mode?:import("../runtime/authorization.ts").SessionMode;
 readonly deniedTools?:readonly string[];
 readonly commandDenyCount?:number;
 readonly reportNotice?:string;
 readonly sessionAuto?:boolean;
 readonly sessionNpmTest?:boolean;
 readonly sessionTaskLabel?:string;
 readonly fallback?:Pick<import("../sandbox/fallback.ts").ManualFallback,"status"|"choose">;
 readonly executionMode?:"trusted-local"|"sandbox"|"native-macos-offline"|"native-linux-offline"|"native-linux-public"|"native-macos-public";
	/** Nonsecret configuration context for safe failure guidance only. */
	readonly credentialSource?: 'environment' | 'keychain';
	readonly maxAttachmentBytes?: number;
	/** Omitted retains the legacy/Reference presentation. */
	readonly presentation?: CompactPresentation;
	readonly session: GeneralAgentSession;
	readonly provider: string;
	readonly model: string;
	readonly thinking: string;
	readonly workspace: string;
	readonly archiveStore?: RunArchiveStore;
	readonly input?: Readable;
	readonly output?: Writable;
}

function json(value: unknown): string {
	return JSON.stringify(value);
}

function isReadlineClosedError(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ERR_USE_AFTER_CLOSE";
}

export function renderObservation(observation: SessionObservation): string[] {
	switch (observation.type) {
		case "run.started":
			return [`RUN ${observation.runId}`, `TASK ${observation.task}`];
		case "repository.overview":
			return [`PUBLIC REPOSITORY (${observation.requests} attempted requests)`, observation.text];
		case "model.turn_started":
			return [`MODEL turn=${observation.turn} started`];
		case "model.turn_settled":
			return [
				`MODEL turn=${observation.turn} settled provider=${observation.provider ?? "unknown"} model=${observation.model ?? "unknown"} response_id=${observation.responseId ?? "unknown"} stop=${observation.stopReason}`,
				...(observation.usage.status === "reported"
					? [`USAGE input=${observation.usage.value.input} output=${observation.usage.value.output} cache_read=${observation.usage.value.cacheRead} cache_write=${observation.usage.value.cacheWrite} total=${observation.usage.value.totalTokens}`]
					: ["USAGE unavailable"]),
				...(observation.text ? [`ASSISTANT ${observation.text}`] : []),
			];
		case "user.steered":
			return observation.texts.map(text => "STEER " + text);
		case "tool.skipped":
			return [`TOOL skipped name=${observation.toolName} call=${observation.toolCallId} reason=steered`];
		case "tool.started":
			return [
				`TOOL started name=${observation.toolName} call=${observation.toolCallId} arguments=${json(observation.arguments)}`,
			];
		case "tool.settled":
			return [
				`TOOL settled name=${observation.toolName} call=${observation.toolCallId} status=${observation.isError ? "error" : "ok"}`,
				...(observation.text ? [`OBSERVATION ${observation.text}`] : []),
			];
		case "run.terminal":
			return [`TERMINAL ${observation.status}: ${observation.reason}`];
	}
}

export function renderRunSummary(result: TaskRunResult): string {
	const totalTokens = result.usage.status === "reported" ? result.usage.value.totalTokens : "unknown";
	return `RUN_SUMMARY run=${result.runId} terminal=${result.status} model_calls=${result.modelCalls} tool_calls=${result.toolCalls} total_tokens=${totalTokens} context_retained=true archive_sealed=${result.archiveSealed}`;
}

/** Render one archived record for zero-effect replay; never executes anything. */
export function renderArchivedRecord(record: Record<string, unknown>): string[] {
	if (record.type === "run.settled") {
		return [`SETTLED state=${String(record.settled_state)} reason=${String(record.reason)}`];
	}
	const known = new Set([
		"run.started",
		"repository.overview",
		"model.turn_started",
		"model.turn_settled",
		"user.steered",
		"tool.skipped",
		"tool.started",
		"tool.settled",
		"run.terminal",
	]);
	if (known.has(String(record.type))) {
		return renderObservation(record as unknown as SessionObservation);
	}
	return [`RECORD ${json(record)}`];
}

export async function runTui(options: TuiOptions): Promise<number> {
	if (options.presentation) return runCompactTui(options);
	const input = options.input ?? process.stdin;
	const output = options.output ?? process.stdout;
	const inputIsTty = "isTTY" in input && input.isTTY === true;
	const outputIsTty = "isTTY" in output && output.isTTY === true;
	if(inputIsTty && outputIsTty && options.session.kernelKind !== 'pi') return runCompactTui({...options,presentation:createCompactPresentation(line=>output.write(line+'\n'))});
	const readline = createInterface({ input, output, terminal: inputIsTty && outputIsTty });
	let closing = false;
	let running = false;

	const writeLine = (line: string): void => {
		output.write(`${line}\n`);
	};
	const onInterrupt = (): void => {
		if (running) {
			writeLine("CANCEL requested; waiting for the selected Kernel and active tool to settle.");
			options.session.cancel();
			return;
		}
		closing = true;
		readline.close();
	};
	readline.on("SIGINT", onInterrupt);

	writeLine("LIVE MODE: a Provider call occurs only after a non-empty task is submitted.");
	writeLine(`PROVIDER ${options.provider}`);
	writeLine(`MODEL ${options.model}`);
	writeLine(`THINKING ${options.thinking}`);
	writeLine(`KERNEL ${options.session.kernelKind}`);
	writeLine(`WORKSPACE ${options.workspace}`);
 if (options.sessionTaskLabel) writeLine(options.sessionTaskLabel);
	writeLine(options.executionMode?.startsWith("native-")?`NATIVE ${options.executionMode.startsWith("native-linux")?"LINUX":"MACOS"} SANDBOX: shared workspace; ${options.executionMode.endsWith("offline")?"offline":"bounded HTTP(S) GET"} Shell and descendants; host-mediated files; retrieval disabled.`:options.executionMode==="sandbox"?"DOCKER SANDBOX: fixed offline container; retrieval disabled; one workspace per task.":"SHELL trusted-local: host-user authority; workspace is cwd, not containment or an OS sandbox.");

	try {
		// Frozen Reference retains its historical acknowledgement; Product CLI cannot select Pi.
		if (options.session.kernelKind === 'pi') {
			let confirmation:string;
			try { confirmation=await readline.question('Confirm provider and trusted-local workspace [y/N]> '); }
			catch(error){if(!closing&&!isReadlineClosedError(error))throw error;writeLine('Cancelled before Provider use.');return 0;}
			if(!['y','yes'].includes(confirmation.trim().toLowerCase())){writeLine('Cancelled before Provider use.');return 0;}
		}
		writeLine("COMMANDS :help | :context | :runs | :replay RUN_ID | :exit");
		while (!closing) {
			let task: string;
			try {
				task = await readline.question("Task> ");
			} catch (error) {
				if (closing || isReadlineClosedError(error)) break;
				throw error;
			}
			const trimmed = task.trim();
			if (!trimmed) {
				writeLine("Task must not be blank; no Provider call was made.");
				continue;
			}
			if (trimmed === ":exit") break;
			if (trimmed === ":trust off") { options.session.revokeShellTrust(); writeLine('Shell session trust revoked.'); continue; }
			if (trimmed === ":help") {
				writeLine("Submit a task, inspect retained Pi context with :context, list sealed Run Archives with :runs, replay one with :replay RUN_ID (zero Provider calls and zero tool effects), or exit with :exit.");
				continue;
			}
			if (trimmed === ":context") {
				writeLine(`CONTEXT messages=${options.session.contextMessageCount} owner=${options.session.kernelKind} truncation=none`);
				continue;
			}
			if (trimmed === ":runs") {
				if (!options.archiveStore) {
					writeLine("Memory is not configured; no Provider call was made.");
					continue;
				}
				try {
					const runs = await options.archiveStore.listRuns();
					if (runs.length === 0) {
						writeLine("ARCHIVES none");
						continue;
					}
					for (const run of runs) {
						writeLine(
							`ARCHIVE run=${run.runId} sealed=${run.sealed} state=${run.settledState ?? "unsealed"} records=${run.recordCount}`,
						);
					}
				} catch (error) {
					writeLine(`ARCHIVE_ERROR ${error instanceof Error ? error.message : String(error)}`);
				}
				continue;
			}
			if (trimmed.startsWith(":replay")) {
				if (!options.archiveStore) {
					writeLine("Memory is not configured; no Provider call was made.");
					continue;
				}
				const runId = trimmed.slice(":replay".length).trim();
				if (!runId) {
					writeLine("Usage: :replay RUN_ID; no Provider call was made.");
					continue;
				}
				try {
					const records = await options.archiveStore.readArchive(runId);
					writeLine(`REPLAY run=${runId} records=${records.length} (archived; zero effects)`);
					for (const record of records) {
						for (const line of renderArchivedRecord(record)) writeLine(line);
					}
				} catch (error) {
					writeLine(`ARCHIVE_ERROR ${error instanceof Error ? error.message : String(error)}`);
				}
				continue;
			}
			if (trimmed.startsWith(":")) {
				writeLine(`Unknown command: ${trimmed}; no Provider call was made.`);
				continue;
			}

			running = true;
			try {
				const result = await options.session.runTask(task);
				writeLine(renderRunSummary(result));
			} catch (error) {
				writeLine(`HARNESS_ERROR ${error instanceof Error ? error.message : String(error)}`);
			} finally {
				running = false;
			}
		}
		return 0;
	} finally {
		readline.off("SIGINT", onInterrupt);
		readline.close();
		await options.session.close();
		writeLine("General Agent TUI closed.");
	}
}
