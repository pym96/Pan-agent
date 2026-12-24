import { hostWarning, modeDetails, modeHelp } from "./session-mode.ts";
import { runDailyWorkspace } from "./daily-workspace.ts";
import { readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import type { TuiOptions } from "./tui.ts";
import { terminalText } from "./presentation.ts";
import { AttachmentPicker } from "./attachment-picker.ts";
import { validateAttachmentLimit } from "../input/attachments.ts";
import { TerminalInput } from "./terminal-input.ts";

export async function runCompactTui(options: TuiOptions): Promise<number> {
	if (((options.input ?? process.stdin) as {isTTY?:boolean}).isTTY && ((options.output ?? process.stdout) as {isTTY?:boolean}).isTTY) return runDailyWorkspace(options);
	const maxAttachmentBytes = validateAttachmentLimit(options.maxAttachmentBytes);
	const presentation = options.presentation!;
	let phase: "idle" | "running" | "command" | "closed" = "idle";
	let cancelled = false, ending = false, exitCode = 0;
	let resolveClosed!: () => void;
	const closed = new Promise<void>(resolve => { resolveClosed = resolve; });
	let terminal: TerminalInput;
	let attachments: AttachmentPicker;
	const write = (line: string) => terminal.write(line);
	function finish(): void { attachments?.close(); phase = "closed"; terminal.setPrompt(""); resolveClosed(); }
	function interrupt(): void {
		if (ending || phase === "closed") return;
		if (phase === "running" && !cancelled) { cancelTask(); return; }
		interruptAndExit();
	}
	function cancelTask(): void {
		cancelled = true;
		write("Cancellation requested; Ctrl-C again exits after settlement.");
		options.session.cancel();
	}
	function end(): void {
		ending = true;
		if (options.executionMode === "trusted-local") options.session.stopAcceptingTasks();
		if (phase === "running") { if (!cancelled) cancelTask(); }
		else if (phase !== "command") finish();
	}
	function interruptAndExit(): void { exitCode = 130; end(); }
	async function command(text: string): Promise<void> {
		const store = options.archiveStore;
		if (text === ":exit") { finish(); return; }
		if (text === ":trust off") { options.session.revokeShellTrust(); write("Shell session trust revoked."); return; }
		if (text === ":help") { if(options.mode)write(modeHelp); write(":details inspect · :context context · :runs history · :replay RUN_ID replay · :exit quit; Ctrl-C exits while idle, including the file picker. During a task, Ctrl-C cancels and retains your draft; Ctrl-C again exits after settlement. @ after whitespace: file picker; Esc: literal @query; Ctrl-P: attachment preview; Ctrl-R: remove last; :attachments / :preview / :remove N."); return; }
		if (text === ":attachments") { attachments.summary(); return; }
		if (text === ":preview") { attachments.preview(); return; }
		if (text.startsWith(":remove ")) { attachments.remove(Number(text.slice(8))-1); return; }
		if (text === ":details") { for(const line of modeDetails(options))write(line); presentation.details(); return; }
		if (text === ":context") { write(`CONTEXT messages=${options.session.contextMessageCount} owner=${options.session.kernelKind} truncation=none`); return; }
		if (text === ":runs") {
			if (!store) { write("Memory is not configured."); return; }
			const entries = (await readdir(join(store.root, "runs"), {withFileTypes:true})).filter(entry => entry.isDirectory()).sort((a,b) => a.name.localeCompare(b.name));
			if (!entries.length) write("ARCHIVES none · No submitted run yet.");
			for (const entry of entries) {
				try {
					if (!/^[A-Za-z0-9_-]+$/.test(entry.name)) throw new Error("invalid archive ID");
					const manifest = await store.readManifest(entry.name);
					write(`ARCHIVE ${terminalText(entry.name)} · ${terminalText(manifest.settled_state)} · ${manifest.record_count} records`);
				} catch (error) { write(`ARCHIVE_ERROR ${terminalText(entry.name)}: ${terminalText(error instanceof Error ? error.message : "unknown")}`); }
			}
			return;
		}
		if (text === ":replay" || text.startsWith(":replay ")) {
			const id = text.slice(7).trim();
			if (!/^[A-Za-z0-9_-]+$/.test(id)) { write("ARCHIVE_ERROR invalid ID; Usage: :replay RUN_ID"); return; }
			if (!store) { write("Memory is not configured."); return; }
			// Inspect only regular archive files, never a symlink into current task files.
			const directory = join(store.root, "runs", id);
			if (!(await lstat(directory)).isDirectory()) throw new Error("invalid archive directory");
			for (const file of ["manifest.json", "events.jsonl"]) if (!(await lstat(join(directory, file))).isFile()) throw new Error("invalid archive file");
			presentation.replay(await store.readArchive(id), id); return;
		}
		write(`Unknown command: ${terminalText(text)}; no Provider call was made.`);
	}
	async function execute(text: string, isCommand: boolean): Promise<void> {
		try { if (isCommand) await command(text.trim()); else presentation.settle(await options.session.runTask(text)); }
		catch (error) { write(`LOCAL_ERROR ${terminalText(error instanceof Error ? error.message : "unknown")}`); }
		finally { if (phase !== "closed") { if (ending) finish(); else { phase = "idle"; terminal.setPrompt("You > "); } } }
	}
	terminal = new TerminalInput(options.input ?? process.stdin, options.output ?? process.stdout, text => {
		if (ending) return false;
		if (phase === "running" || phase === "command") { write("Busy — draft retained; press Enter after this task finishes."); return false; }
		if (phase === "closed") return false;
		if (!text.trim()) { write("Task must not be blank; no Provider call was made."); return true; }
		const isCommand = text.trim().startsWith(":");
		const prepared = isCommand ? text : attachments.prepare(text);
		phase = isCommand ? "command" : "running"; cancelled = false;
		terminal.setPrompt(phase === "running" ? "Draft > " : "");
		void execute(prepared, isCommand);
		return true;
	}, interrupt, end, (text, key) => phase === "idle" && attachments.handleKey(text, key), draft => {
		if (phase === "idle") return draft.trim() && !draft.trim().startsWith(":") ? "Not submitted · Enter Send" : "Not submitted · Write a task";
		if (phase === "running" && draft.trim()) return "Not submitted · Busy";
		return "";
	});
	attachments = new AttachmentPicker(options.workspace, terminal, write, maxAttachmentBytes);
	presentation.attach(write, () => { if (cancelled) options.session.cancel(); }, fragment => terminal.append(fragment));
	write(`Pan Agent · Native · ${terminalText(options.provider)}`);
	write(`Model: ${terminalText(options.model)}`);
	write(`Workspace: ${terminalText(options.workspace)}`);
	if(options.mode)write(options.mode==="full-access"?hostWarning:"Mode: "+options.mode+" · :details for limits");
	write(options.executionMode?.startsWith("native-")?`NATIVE ${options.executionMode.startsWith("native-linux")?"LINUX":"MACOS"} SANDBOX: shared workspace; ${options.executionMode.endsWith("offline")?"offline":"bounded HTTP(S) GET"} Shell and descendants; host-mediated files; retrieval disabled.`:options.executionMode==="sandbox"?"DOCKER SANDBOX: fixed offline container; retrieval disabled; one workspace per task.":"SHELL trusted-local: host-user authority; workspace is cwd, not containment or an OS sandbox.");
	if(options.executionMode==="trusted-local")write("HOST (trusted-local) · Ctrl-D revokes this host session and exits.");
	if(options.reportNotice)write(options.reportNotice);
	if(options.sessionTaskLabel)write(options.sessionTaskLabel);
	if(options.sessionNpmTest)write("NPM TEST · native workspace · expires on exit.");
	if(options.sessionAuto)write("SESSION AUTO · native workspace documents only · expires on exit.");
	write("The selected model is called only for a confirmed nonblank task; local commands make no model calls.");
	write(`Attachments: @ picker · Ctrl-P preview · Ctrl-R remove last · ${maxAttachmentBytes} byte aggregate local policy; snapshots are sent and archived only on submit.`);
	if(options.mode)write(options.mode==="full-access"?hostWarning:"Mode: "+options.mode+" · :details for limits");
	write(options.executionMode?.startsWith("native-")?"Sensitive/outside files are denied. Shell stays within the fixed OS boundary.":"Actions requiring interactive approval are denied without a channel.");
	terminal.setPrompt("You > ");
	process.on("SIGINT", interruptAndExit);
	try {
		try { await closed; }
		finally { terminal.close(); await options.session.close(); (options.output ?? process.stdout).write("General Agent TUI closed.\n"); }
		return exitCode;
	} finally { process.off("SIGINT", interruptAndExit); }
}
