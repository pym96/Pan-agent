import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { TestContext } from "node:test";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { afterEach, test } from "node:test";
import { response as panResponse, call as panCall, scriptedAdapter, stringParameters, emptyParameters, validateFixtureArguments } from "./pan-fixture.ts";
import type { Message } from "../src/protocol/canonical-protocol.ts";
import { runCli } from "../src/cli.ts";
import type { ModelAdapter } from "../src/protocol/model-adapter-contract.ts";
import {
	ArchiveBusyError,
	ArchiveIdentityError,
	ArchiveIntegrityError,
	ArchiveSealedError,
	RunArchiveStore,
	RunArchiveWriter,
	verifyArchiveBytes,
} from "../src/memory/run-archive.ts";
import { LedgerReferenceError, RetrospectiveLedger } from "../src/memory/retrospective-ledger.ts";
import { editRunbook, loadRunbook } from "../src/memory/runbook.ts";
import {
	GENERAL_AGENT_SYSTEM_PROMPT,
	GeneralAgentSession,
	type SessionObservation,
} from "../src/runtime/session.ts";
import { createPanTrustedLocalTools } from "../src/tools/pan-trusted-local-tools.ts";
import { runTui } from "../src/tui/tui.ts";

const TEST_RUNBOOK_REVISION = `sha256:${"0".repeat(64)}`;
const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "wah-mem-test-"));
	temporaryDirectories.push(directory);
	return directory;
}

function fauxAdapter() { return scriptedAdapter(); }

async function sessionWithMemory(
	directory: string,
	adapter: ModelAdapter,
	observations: SessionObservation[],
	runbookRevision: string = TEST_RUNBOOK_REVISION,
): Promise<GeneralAgentSession> {
	const trustedLocal = createPanTrustedLocalTools(directory);
	const archiveStore = await RunArchiveStore.open(join(directory, "memory"));
	return new GeneralAgentSession({ authorization: { approval: async request => ({ requestId: request.requestId, decision: "allow-once" }) },
		kernel: "native",
		adapter,
		tools: trustedLocal.tools,
		systemPrompt: GENERAL_AGENT_SYSTEM_PROMPT,
		memory: {
			archiveStore,
			runbook: async () => ({ content: "test runbook", revision: runbookRevision }),
		},
		onObservation: (observation) => {
			observations.push(observation);
		},

	});
}

function archiveBytes(directory: string): string {
	const runsRoot = join(directory, "memory", "runs");
	return readdirSync(runsRoot)
		.flatMap((runId) =>
			readdirSync(join(runsRoot, runId)).map((name) =>
				readFileSync(join(runsRoot, runId, name), "utf8"),
			),
		)
		.join("\n");
}

function sha256(body: string): string {
	return createHash("sha256").update(body, "utf8").digest("hex");
}

// The literal UTF-8 files and digests below were produced by the v1 writer at
// a0b6fa4c. They anchor verification independently of today's writer.
const firstV1Line = '{"previous_hash":null,"record":{"a":[{"a":"🙂","z":false},[]],"z":"雪"},"run_id":"v1","schema":"run-archive-record/v1","sequence":0}';
const settledV1Line = '{"previous_hash":"sha256:89aeeb44e25c9e0d6496408a76d9ca883eeb2ddffb11bf8703bff84de59728c9","record":{"reason":"ok","settled_state":"terminal","type":"run.settled"},"run_id":"v1","schema":"run-archive-record/v1","sequence":1}';
const v1Events = firstV1Line + "\n" + settledV1Line + "\n";
const v1Manifest = '{"events_sha256":"973470a19c5c1177055cdecd44d694a36f98ff5f3f295efaeeed2a9a672742b8","head_hash":"sha256:dda9759abd1a81be27dd691516841c94ec31ccc620167ded71135d2709075ee8","record_count":2,"run_id":"v1","schema":"run-archive-manifest/v1","settled_reason":"ok","settled_state":"terminal"}\n';

test("archive and ledger preserve historical v1 bytes, including nested keys and Unicode", async () => {
	const manifest = JSON.parse(v1Manifest);
	const records = [{ z: "雪", a: [{ z: false, a: "🙂" }, []] }, { reason: "ok", settled_state: "terminal", type: "run.settled" }];
	for (const firstRecord of [records[0]!, { a: [{ a: "🙂", z: false }, []], z: "雪" }]) {
		const root = await workspace();
		const store = await RunArchiveStore.open(root);
		const writer = await store.beginRun("v1");
		await writer.append(firstRecord);
		await writer.settle("terminal", "ok");
		assert.equal(await readFile(join(root, "runs/v1/events.jsonl"), "utf8"), v1Events);
		assert.equal(await readFile(join(root, "runs/v1/manifest.json"), "utf8"), v1Manifest);
		assert.deepEqual(await store.readArchive("v1"), records);
	}

	const ledgerRoot = await workspace();
	const ledger = await RetrospectiveLedger.open(ledgerRoot);
	const ledgerPath = join(ledgerRoot, "retrospective-ledger.jsonl");
	const oldId = "retro-00000000-0000-4000-8000-000000000000";
	const oldLine = `{"archive_head_hash":"${manifest.head_hash}","body":"雪🙂","entry_id":"${oldId}","kind":"note","run_id":"v1","schema":"retrospective-entry/v1","sequence":0,"supersedes":null}\n`;
	const entry = await ledger.append({ runId: "v1", archiveHeadHash: manifest.head_hash, kind: "note", body: "雪🙂" }, async () => manifest.head_hash);
	assert.equal(await readFile(ledgerPath, "utf8"), oldLine.replace(oldId, entry.entry_id));
	await writeFile(ledgerPath, oldLine);
	assert.equal(await ledger.identity(), "sha256:086e4ac9df5d80db3359c94efa540649c7bfb58ee9f8fa53abd2b0692e134675");
	assert.equal((await ledger.list())[0]?.entry_id, oldId);
});

test("readArchive checks fresh disk bytes and decodes each verified record once", async (t) => {
	const root = await workspace();
	const path = join(root, "runs/v1");
	await mkdir(path, { recursive: true });
	await writeFile(join(path, "manifest.json"), v1Manifest);
	const eventsPath = join(path, "events.jsonl");
	await writeFile(eventsPath, v1Events);
	const store = await RunArchiveStore.open(root);
	const parse = t.mock.method(JSON, "parse");
	assert.equal((await store.readArchive("v1")).length, 2);
	for (const line of [firstV1Line, settledV1Line]) {
		assert.equal(parse.mock.calls.filter(call => call.arguments[0] === line).length, 1);
	}
	await writeFile(eventsPath, v1Events.trimEnd());
	await assert.rejects(store.readArchive("v1"), { name: "Error", message: "archive events bytes diverge from the sealed manifest" });
	assert.equal(await readFile(eventsPath, "utf8"), v1Events.trimEnd());
});

test("direct v1 verification keeps error precedence and historical line framing", () => {
	const manifest = JSON.parse(v1Manifest);
	function rejects(body: string, overrides: object, message: string) {
		assert.throws(() => verifyArchiveBytes(body, { ...manifest, events_sha256: sha256(body), ...overrides }),
			(error: unknown) => error instanceof ArchiveIntegrityError && error.message === message);
	}
	rejects("invalid", { schema: "other", events_sha256: "" }, "archive manifest schema mismatch");
	rejects("invalid", { events_sha256: "" }, "archive events bytes diverge from the sealed manifest");
	rejects(firstV1Line + "\n{\n" + settledV1Line, { record_count: 1 }, "archive line 2 is not valid JSON");
	rejects(v1Events.replace('"sequence":0', '"sequence":2'), { run_id: "other" }, "archive line 1 sequence 2 != 0");
	rejects(v1Events.replace('"previous_hash":null', '"previous_hash":"bad"'), { run_id: "other" }, "archive line 1 run identity mismatch");
	rejects(v1Events.replace('"previous_hash":null', '"previous_hash":"bad"'), {}, "archive line 1 hash chain is broken");
	rejects(v1Events, { record_count: 3, head_hash: "bad" }, "archive record count 2 diverges from sealed 3");
	rejects(v1Events, { head_hash: "bad" }, "archive head hash diverges from the sealed manifest");
	for (const body of [v1Events, v1Events.trimEnd(), "\n" + v1Events]) {
		assert.equal(verifyArchiveBytes(body, { ...manifest, events_sha256: sha256(body) }), undefined);
	}
	assert.equal(verifyArchiveBytes("", { ...manifest, events_sha256: sha256(""), record_count: 0, head_hash: null }), undefined);
});

// C-MEM-01: for every admitted run the first durable record precedes any
// Provider exchange or tool effect; identities never collide or repeat.
test("run.started is durable before the first Provider exchange (normal, provider-failure, tool-failure, cancelled)", async () => {
	const seenFirstRecords: string[] = [];
	const directory = await workspace();
	const { adapter, faux } = fauxAdapter();
	faux.setResponses([
		() => {
			// Inside the first Provider exchange: the archive's first durable
			// record must already exist on disk.
			const runsRoot = join(directory, "memory", "runs");
			const runDirs = readdirSync(runsRoot);
			assert.equal(runDirs.length, 1);
			const body = readFileSync(join(runsRoot, runDirs[0] ?? "", "events.jsonl"), "utf8");
			const firstLine = body.split("\n")[0] ?? "";
			seenFirstRecords.push(firstLine);
			assert.match(firstLine, /"run\.started"/);
			return panResponse(panCall("bash", { command: "printf ok" }, { id: "b1" }), {
				stopReason: "tool_calls",
			});
		},
		panResponse("done"),
	]);
	const observations: SessionObservation[] = [];
	const session = await sessionWithMemory(directory, adapter, observations);
	try {
		const result = await session.runTask("run the trivial command");
		assert.equal(result.status, "completed");
		assert.equal(result.archiveSealed, true);
		const records = await (await RunArchiveStore.open(join(directory, "memory"))).readArchive(result.runId);
		assert.equal(records[0]?.type, "run.started");
		assert.equal(records.at(-1)?.type, "run.settled");
		assert.equal((records.at(-1) as { settled_state: string }).settled_state, "terminal");
		// Provider/model/runbook identity is bound at run.started.
		assert.equal((records[0] as { runbook_revision: string }).runbook_revision, TEST_RUNBOOK_REVISION);
		assert.equal((records[0] as { provider: string }).provider, adapter.providerId);
	} finally {
		await session.close();
	}
	assert.equal(seenFirstRecords.length, 1);

	// Provider-failure run seals as failed; identity never reused.
	const directory2 = await workspace();
	const failing = fauxAdapter();
	failing.faux.setResponses([
		panResponse("", { stopReason: "error", errorMessage: "synthetic-provider-failure" }),
	]);
	const session2 = await sessionWithMemory(directory2, failing.adapter, []);
	try {
		const failed = await session2.runTask("trigger failure");
		assert.equal(failed.status, "model_error");
		const store2 = await RunArchiveStore.open(join(directory2, "memory"));
		const manifest = await store2.readManifest(failed.runId);
		assert.equal(manifest.settled_state, "failed");
		await assert.rejects(store2.beginRun(failed.runId), ArchiveIdentityError);
	} finally {
		await session2.close();
	}
});

test("cancelled and tool-failure runs are durably archived and sealed", async () => {
	const directory = await workspace();
	const { adapter, faux } = fauxAdapter();
	faux.setResponses([
		panResponse(
			panCall("bash", { command: "printf 'boom'; exit 3" }, { id: "tool-fail" }),
			{ stopReason: "tool_calls" },
		),
		panResponse("the command failed"),
	]);
	const observations: SessionObservation[] = [];
	const session = await sessionWithMemory(directory, adapter, observations);
	try {
		const result = await session.runTask("run a failing command");
		assert.equal(result.status, "completed");
		const store = await RunArchiveStore.open(join(directory, "memory"));
		const records = await store.readArchive(result.runId);
		assert.ok(records.some((record) => record.type === "tool.settled" && record.isError === true));
	} finally {
		await session.close();
	}

	const directory2 = await workspace();
	const cancelling = fauxAdapter();
	cancelling.faux.setResponses([
		panResponse(
			panCall("bash", { command: "sleep 5" }, { id: "slow" }),
			{ stopReason: "tool_calls" },
		),
	]);
	const observations2: SessionObservation[] = [];
	const trustedLocal = createPanTrustedLocalTools(directory2);
	let session2: GeneralAgentSession;
	session2 = new GeneralAgentSession({ authorization: { approval: async request => ({ requestId: request.requestId, decision: "allow-once" }) },
		kernel: "native",
		adapter: cancelling.adapter,
		tools: trustedLocal.tools,
		systemPrompt: GENERAL_AGENT_SYSTEM_PROMPT,
		memory: {
			archiveStore: await RunArchiveStore.open(join(directory2, "memory")),
			runbook: async () => ({ content: "test runbook", revision: TEST_RUNBOOK_REVISION }),
		},
		onObservation(observation) {
			observations2.push(observation);
			if (observation.type === "tool.started") setTimeout(() => session2.cancel(), 50);
		},

	});
	try {
		const result = await session2.runTask("start then cancel");
		assert.equal(result.status, "cancelled");
		const store = await RunArchiveStore.open(join(directory2, "memory"));
		const manifest = await store.readManifest(result.runId);
		assert.equal(manifest.settled_state, "cancelled");
	} finally {
		await session2.close();
	}
});

// Each process has its own module state and SQLite connection. IPC holds a
// child at an explicit filesystem/record boundary until the parent releases it.
function archiveProcess(t: TestContext, root: string, body: string) {
	const script = `
		import { once } from "node:events";
		import fs from "node:fs/promises";
		import { syncBuiltinESMExports } from "node:module";
		import { join } from "node:path";
		import { RunArchiveStore } from ${JSON.stringify(new URL("../src/memory/run-archive.ts", import.meta.url).href)};
		const root = process.argv[1];
		const pause = async () => {
			const next = once(process, "message");
			process.send("ready");
			await next;
		};
		${body}
	`;
	const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script, root],
		{ stdio: ["ignore", "inherit", "inherit", "ipc"] });
	const exit = once(child, "exit");
	t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
	return {
		ready: Promise.race([once(child, "message"), exit.then(() => { throw Error("child exited before rendezvous"); })]),
		go: () => child.send("continue"),
		kill: () => child.kill("SIGKILL"),
		exit,
	};
}

test("opening a second store during run-directory creation preserves both live runs", { timeout: 20000 }, async (t) => {
	const root = join(await workspace(), "memory");
	const a = archiveProcess(t, root, `
		const store = await RunArchiveStore.open(root);
		const mkdir = fs.mkdir;
		fs.mkdir = async (...args) => {
			const result = await mkdir(...args);
			if (args[0] === join(root, "runs", "first")) await pause();
			return result;
		};
		syncBuiltinESMExports();
		const writer = await store.beginRun("first");
		await writer.append({ type: "first.message" });
		await writer.settle("terminal", "first complete");
	`);
	await a.ready;
	const alias = root + "-alias";
	await symlink(root, alias);
	const store = await RunArchiveStore.open(alias);
	await assert.rejects(store.recoverRun("first"), ArchiveBusyError);
	const directory = join(root, "runs", "first");
	assert.throws(() => RunArchiveWriter.resume("first", join(directory, "events.jsonl"), join(directory, "manifest.json"), 0, null), ArchiveBusyError);
	await assert.rejects(store.beginRun("first"), ArchiveIdentityError);
	const writer = await store.beginRun("second");
	await Promise.all([writer.append({ type: "second.message" }), writer.settle("terminal", "second complete")]);
	a.go();
	assert.deepEqual(await a.exit, [0, null]);
	for (const id of ["first", "second"]) {
		assert.deepEqual((await store.readArchive(id)).map(record => record.type), [id + ".message", "run.settled"]);
		assert.equal((await store.readManifest(id)).settled_reason, id + " complete");
	}
});

// C-MEM-02: real process death before any event, after durable records, after
// cancellation and with an incomplete multibyte tail. Two independent openers
// contend for recovery; subsequent opens must reproduce the same verified bytes.
test("concurrent recovery after writer death preserves exact prefixes and accounts for torn bytes", { timeout: 20000 }, async (t) => {
	const root = join(await workspace(), "memory");
	const writer = archiveProcess(t, root, `
		const store = await RunArchiveStore.open(root);
		for (const id of ["empty", "between", "torn", "cancel"]) {
			const writer = await store.beginRun(id);
			if (id !== "empty") await writer.append({ type: "run.started" });
			if (id === "between") await writer.append({ type: "model.turn_started" });
			if (id === "cancel") await writer.append({ type: "run.cancellation_requested" });
			if (id === "torn") await fs.appendFile(join(root, "runs", id, "events.jsonl"), Buffer.from([123, 34, 0xe7, 0x95]));
		}
		await pause();
	`);
	await writer.ready;
	const ids = ["empty", "between", "torn", "cancel"];
	const file = (id: string) => join(root, "runs", id, "events.jsonl");
	const prefix = new Map(await Promise.all(ids.map(async id => {
		const bytes = id === "empty" ? Buffer.alloc(0) : await readFile(file(id));
		return [id, id === "torn" ? bytes.subarray(0, -4) : bytes] as const;
	})));
	writer.kill();
	assert.deepEqual(await writer.exit, [null, "SIGKILL"]);
	const recoverers = [0, 1].map(() => archiveProcess(t, root, "await pause(); await RunArchiveStore.open(root);"));
	await Promise.all(recoverers.map(child => child.ready));
	recoverers.forEach(child => child.go());
	for (const child of recoverers) assert.deepEqual(await child.exit, [0, null]);
	const store = await RunArchiveStore.open(root);
	const before = await Promise.all(ids.map(id => readFile(file(id))));
	for (const [i, id] of ids.entries()) {
		const records = await store.readArchive(id);
		const types = id === "empty" ? [] : ["run.started"];
		if (id === "between") types.push("model.turn_started");
		if (id === "cancel") types.push("run.cancellation_requested");
		assert.deepEqual(records.map(record => record.type), [...types, "run.settled"]);
		assert.equal(records.at(-1)?.settled_state, "interrupted");
		assert.equal(records.at(-1)?.reason, `recovered_unsealed_run torn_tail_bytes=${id === "torn" ? 4 : 0}`);
		assert.deepEqual(before[i]!.subarray(0, prefix.get(id)!.length), prefix.get(id));
		await assert.rejects(store.beginRun(id), ArchiveIdentityError);
	}
	await RunArchiveStore.open(root);
	assert.deepEqual(await Promise.all(ids.map(id => readFile(file(id)))), before);
});

test("killed in-place tail repair is repeatable before and after truncate, during append, and before the seal", { timeout: 30000 }, async (t) => {
	for (const point of ["before truncate", "after truncate", "partial append", "after append", "before seal"]) {
		const root = join(await workspace(), "memory");
		const store = await RunArchiveStore.open(root);
		const directory = join(root, "runs", "old");
		await mkdir(directory);
		const path = join(directory, "events.jsonl");
		const first = JSON.stringify({ schema: "run-archive-record/v1", run_id: "old", sequence: 0,
			previous_hash: null, record: { type: "fixture-private-record" } }) + "\n";
		await writeFile(path, first + "torn", { mode: 0o600 });
		const child = archiveProcess(t, root, `
			const open = fs.open, rename = fs.rename;
			fs.open = async (...args) => {
				const handle = await open(...args);
				if (args[0] !== join(root, "runs", "old", "events.jsonl")) return handle;
				const truncate = handle.truncate.bind(handle), write = handle.write.bind(handle);
				handle.truncate = async size => {
					if ("${point}" === "before truncate") await pause();
					await truncate(size);
					if ("${point}" === "after truncate") await pause();
				};
				handle.write = async (bytes, start, length, position) => {
					if ("${point}" === "partial append") {
						await write(bytes, start, Math.min(length, 15), position);
						await pause();
					}
					const result = await write(bytes, start, length, position);
					if ("${point}" === "after append") await pause();
					return result;
				};
				return handle;
			};
			fs.rename = async (from, to) => {
				if ("${point}" === "before seal" && to === join(root, "runs", "old", "manifest.json")) await pause();
				await rename(from, to);
			};
			syncBuiltinESMExports();
			await RunArchiveStore.open(root);
		`);
		await child.ready;
		assert.ok(!readdirSync(directory).includes("events.jsonl.pending"));
		const ownerDir = join(root, "runs.owners", "old");
		for (const name of readdirSync(ownerDir)) {
			assert.ok(!(await readFile(join(ownerDir, name))).includes("fixture-private-record"));
		}
		child.kill();
		assert.deepEqual(await child.exit, [null, "SIGKILL"]);
		if (point === "after truncate") {
			const journal = join(ownerDir, "tail-repair.json");
			const original = await readFile(journal);
			const wrongCount = { ...JSON.parse(original.toString("utf8")), tornBytes: 5 };
			for (const damaged of ["{", JSON.stringify(wrongCount)]) {
				await writeFile(journal, damaged);
				await assert.rejects(store.recoverRun("old"), ArchiveIntegrityError);
				assert.equal(await readFile(path, "utf8"), first);
			}
			await writeFile(journal, original);
		}
		await RunArchiveStore.open(root);
		assert.deepEqual(await store.readArchive("old"), [{ type: "fixture-private-record" },
			{ type: "run.settled", settled_state: "interrupted", reason: "recovered_unsealed_run torn_tail_bytes=4" },
		]);
		assert.deepEqual(readdirSync(ownerDir), ["lock"]);
	}
});

test("non-root recovery respects write access and preserves the original private events inode", { timeout: 15000 }, async (t) => {
	const child = archiveProcess(t, "", `
		const { default: assert } = await import("node:assert/strict");
		if (process.getuid() === 0) {
			process.setgroups([]);
			process.setgid(65534);
			process.setuid(65534);
		}
		assert.notEqual(process.getuid(), 0);
		const directory = await fs.mkdtemp("/tmp/pan-archive-access-");
		try {
			const store = await RunArchiveStore.open(directory);
			for (const mode of [0o400, 0o600]) {
				const id = String(mode), run = join(directory, "runs", id), events = join(run, "events.jsonl");
				await fs.mkdir(run);
				const prefix = JSON.stringify({schema:"run-archive-record/v1",run_id:id,sequence:0,previous_hash:null,
					record:{type:"private fixture"}}) + "\\n";
				await fs.writeFile(events, prefix + "torn", {mode});
				const alias = join(directory, "file-" + id);
				await fs.link(events, alias);
				const before = await fs.stat(events);
				if (mode === 0o400) {
					await assert.rejects(store.recoverRun(id), {code:"EACCES"});
					await assert.rejects(RunArchiveStore.open(directory), {code:"EACCES"});
					assert.equal(await fs.readFile(events, "utf8"), prefix + "torn");
					assert.deepEqual(await fs.readdir(run), ["events.jsonl"]);
				} else {
					await store.recoverRun(id);
					assert.deepEqual((await store.readArchive(id)).map(r=>r.type), ["private fixture", "run.settled"]);
					assert.ok((await fs.readFile(alias,"utf8")).startsWith(prefix));
					assert.deepEqual(await fs.readFile(events), await fs.readFile(alias));
				}
				const after = await fs.stat(events);
				for (const key of ["dev","ino","uid","gid","mode","nlink"]) assert.equal(after[key],before[key],key);
				assert.equal(after.mode & 0o777, mode);
			}
			if (process.platform === "darwin") {
				const {execFileSync} = await import("node:child_process");
				const run = join(directory, "runs", "acl"), events = join(run, "events.jsonl");
				await fs.mkdir(run);
				await fs.writeFile(events, "torn", {mode:0o600});
				execFileSync("/bin/chmod", ["+a", "everyone deny write", events]);
				try {
					await assert.rejects(store.recoverRun("acl"), e => ["EACCES","EPERM"].includes(e.code));
					assert.equal(await fs.readFile(events,"utf8"),"torn");
					assert.deepEqual(await fs.readdir(run), ["events.jsonl"]);
				} finally { execFileSync("/bin/chmod", ["-N", events]); }
			}
		} finally { await fs.rm(directory, {recursive:true,force:true}); }
		await pause();
	`);
	await child.ready;
	child.go();
	assert.deepEqual(await child.exit, [0, null]);
});

test("recovering a complete final JSON record without LF preserves its bytes and any durable settlement", async () => {
	const root = join(await workspace(), "memory");
	const store = await RunArchiveStore.open(root);
	for (const [id, record] of [["regular", { type: "complete" }], ["settled", { type: "run.settled",
		settled_state: "cancelled", reason: "operator" }]] as const) {
		const dir = join(root, "runs", id);
		await mkdir(dir);
		const path = join(dir, "events.jsonl");
		const line = JSON.stringify({ schema: "run-archive-record/v1", sequence: 0, run_id: id, previous_hash: null, record });
		await writeFile(path, line);
		const manifest = await store.recoverRun(id);
		const records = await store.readArchive(id);
		assert.deepEqual(records[0], record);
		assert.ok((await readFile(path, "utf8")).startsWith(line + "\n"));
		assert.equal(manifest.settled_reason, id === "regular" ? "recovered_unsealed_run torn_tail_bytes=0" : "operator");
		assert.equal(records.filter(record => record.type === "run.settled").length, 1);
	}
});

test("sealed legacy history opens under a read-only root without allocating owner files", async () => {
	const root = join(await workspace(), "memory");
	const dir = join(root, "runs", "old");
	await mkdir(dir, { recursive: true });
	const line = JSON.stringify({ schema: "run-archive-record/v1", sequence: 0, previous_hash: null, run_id: "old",
		record: { type: "run.settled", settled_state: "terminal", reason: "done" } });
	const events = line + "\n";
	await writeFile(join(dir, "events.jsonl"), events);
	await writeFile(join(dir, "manifest.json"), JSON.stringify({ schema: "run-archive-manifest/v1", run_id: "old",
		record_count: 1, head_hash: "sha256:" + sha256(line), events_sha256: sha256(events), settled_state: "terminal", settled_reason: "done" }));
	await chmod(root, 0o555);
	try {
		const store = await RunArchiveStore.open(root);
		assert.deepEqual((await store.readArchive("old")).map(record => record.reason), ["done"]);
		assert.deepEqual(readdirSync(root), ["runs"]);
	} finally {
		await chmod(root, 0o700);
	}
});

test("a session whose first observation callback fails releases its unsealed archive", async () => {
	const directory = await workspace();
	const observations: SessionObservation[] = [];
	observations.push = () => { throw Error("fixture observation failed"); };
	const session = await sessionWithMemory(directory, fauxAdapter().adapter, observations);
	try {
		await assert.rejects(session.runTask("test"), /fixture observation failed/);
		const store = await RunArchiveStore.open(join(directory, "memory"));
		const [only] = await store.listRuns();
		assert.equal(only?.settledState, "interrupted");
	} finally {
		await session.close();
	}
});

test("legacy roots recover without sidecars; malformed durable records and I/O errors survive recovery", async () => {
	const root = join(await workspace(), "memory");
	const store = await RunArchiveStore.open(root);
	const path = (id: string, name = "") => join(root, "runs", id, name);
	await mkdir(path("legacy"));
	const prefix = JSON.stringify({ schema: "run-archive-record/v1", sequence: 0, run_id: "legacy", previous_hash: null, record: { type: "old" } }) + "\n";
	await writeFile(path("legacy", "events.jsonl"), prefix);
	await mkdir(path("broken"));
	await writeFile(path("broken", "events.jsonl"), "invalid complete record\n");
	await RunArchiveStore.open(root);
	assert.deepEqual((await store.readArchive("legacy")).map(record => record.type), ["old", "run.settled"]);
	await assert.rejects(store.recoverRun("broken"), ArchiveIntegrityError);
	assert.equal(await readFile(path("broken", "events.jsonl"), "utf8"), "invalid complete record\n");
	await mkdir(path("io"));
	await mkdir(path("io", "events.jsonl"));
	await assert.rejects(store.recoverRun("io"), { code: "EISDIR" });
	await assert.rejects(readFile(path("io", "manifest.json")), { code: "ENOENT" });
	await mkdir(path("dangling"));
	await symlink("missing-manifest", path("dangling", "manifest.json"));
	await assert.rejects(store.readManifest("dangling"), ArchiveIntegrityError);
	await assert.rejects(store.recoverRun("dangling"), ArchiveSealedError);
});

// C-MEM-03: sealed archives refuse every application-owned write interface in
// all four settled states, byte-identical afterwards. Enumerated interfaces:
// beginRun (identity), writer.append, writer.settle, store.recoverRun; no
// overwrite/delete interface exists on the store or writer.
test("sealed archives refuse append, re-settle, identity reuse, and recovery writes in all four states", async () => {
	const directory = await workspace();
	const root = join(directory, "memory");
	const store = await RunArchiveStore.open(root);

	const states: Array<["terminal" | "cancelled" | "failed" | "interrupted", string]> = [
		["terminal", "run-sealed-terminal"],
		["cancelled", "run-sealed-cancelled"],
		["failed", "run-sealed-failed"],
		["interrupted", "run-sealed-interrupted"],
	];
	for (const [state, runId] of states) {
		const writer = await store.beginRun(runId);
		await writer.append({ type: "run.started", runId, task: `settle as ${state}` });
		await writer.settle(state, "test settlement");
		const eventsPath = join(root, "runs", runId, "events.jsonl");
		const manifestPath = join(root, "runs", runId, "manifest.json");
		const before = sha256(await readFile(eventsPath, "utf8")) + sha256(await readFile(manifestPath, "utf8"));

		await assert.rejects(writer.append({ type: "late.record" }), ArchiveSealedError);
		await assert.rejects(writer.settle("failed", "re-settle"), ArchiveSealedError);
		await assert.rejects(store.beginRun(runId), ArchiveIdentityError);
		await assert.rejects(store.recoverRun(runId), ArchiveSealedError);

		const after = sha256(await readFile(eventsPath, "utf8")) + sha256(await readFile(manifestPath, "utf8"));
		assert.equal(after, before, `${state} archive bytes must be identical after refused writes`);
	}
	// No overwrite or delete path exists on any archive interface.
	const storeSurface = store as unknown as Record<string, unknown>;
	assert.equal(typeof storeSurface.overwriteArchive, "undefined");
	assert.equal(typeof storeSurface.deleteArchive, "undefined");
});

// C-MEM-04: byte-level tamper classes are all detected; pristine verifies.
test("integrity verification detects modified, deleted, reordered, and injected records", async () => {
	const directory = await workspace();
	const root = join(directory, "memory");
	const store = await RunArchiveStore.open(root);
	const writer = await store.beginRun("run-tamper-target");
	await writer.append({ type: "run.started", runId: writer.runId, task: "tamper target" });
	await writer.append({ type: "model.turn_started", runId: writer.runId, turn: 1 });
	await writer.append({ type: "model.turn_settled", runId: writer.runId, turn: 1 });
	await writer.settle("terminal", "complete");
	const eventsPath = join(root, "runs", writer.runId, "events.jsonl");
	const pristine = await readFile(eventsPath, "utf8");
	const manifest = await store.readManifest(writer.runId);

	// pristine verifies clean
	verifyArchiveBytes(pristine, manifest);
	const records = await store.readArchive(writer.runId);
	assert.equal(records.length, 4);

	const lines = pristine.split("\n").filter((line) => line.length > 0);
	const tampered: Record<string, string> = {
		modified: lines.map((line, index) => (index === 1 ? line.replace("turn_started", "turn_starded") : line)).join("\n") + "\n",
		deleted: [...lines.slice(0, 1), ...lines.slice(2)].join("\n") + "\n",
		reordered: [lines[0] ?? "", lines[2] ?? "", lines[1] ?? "", ...lines.slice(3)].join("\n") + "\n",
		injected:
			[...lines.slice(0, 1), JSON.stringify({ schema: "run-archive-record/v1", sequence: 1, run_id: writer.runId, previous_hash: null, record: { type: "injected" } }), ...lines.slice(1)].join(
				"\n",
			) + "\n",
	};
	for (const [name, body] of Object.entries(tampered)) {
		assert.throws(() => verifyArchiveBytes(body, manifest), ArchiveIntegrityError, `tamper class ${name}`);
	}
});

// C-MEM-05: list/inspect/replay make zero Provider exchanges and zero tool
// effects, including for corrupted input (typed failure, no crash).
test("list, inspect, and replay are zero-effect; corrupted input fails typed", async () => {
	const directory = await workspace();
	await writeFile(join(directory, "sentinel.txt"), "keep\n", "utf8");
	const { adapter, faux } = fauxAdapter();
	faux.setResponses([panResponse("archived answer")]);
	const observations: SessionObservation[] = [];
	const session = await sessionWithMemory(directory, adapter, observations);
	let runId = "";
	try {
		const result = await session.runTask("answer and archive");
		runId = result.runId;
		assert.equal(result.status, "completed");
	} finally {
		await session.close();
	}
	const callsAfterRun = faux.state.callCount;
	assert.equal(callsAfterRun, 1);

	const store = await RunArchiveStore.open(join(directory, "memory"));
	const runs = await store.listRuns();
	assert.equal(runs.length, 1);
	const records = await store.readArchive(runId);
	assert.ok(records.length > 0);
	assert.equal(faux.state.callCount, callsAfterRun);
	assert.equal(await readFile(join(directory, "sentinel.txt"), "utf8"), "keep\n");

	// corrupted input: typed failure, still zero effects
	const eventsPath = join(directory, "memory", "runs", runId, "events.jsonl");
	const corrupted = (await readFile(eventsPath, "utf8")).replace("run.started", "run.STArted");
	await writeFile(eventsPath, corrupted, "utf8");
	await assert.rejects(store.readArchive(runId), ArchiveIntegrityError);
	assert.equal(faux.state.callCount, callsAfterRun);
	assert.equal(await readFile(join(directory, "sentinel.txt"), "utf8"), "keep\n");
});

// C-MEM-05 (TUI surface): :runs and :replay render archived runs with zero
// Provider calls; a tampered archive surfaces a typed ARCHIVE_ERROR line.
test("TUI :runs and :replay render archives with zero Provider calls and typed corruption errors", async () => {
	const directory = await workspace();
	const { adapter, faux } = fauxAdapter();
	faux.setResponses([panResponse("replayable answer")]);
	const observations: SessionObservation[] = [];
	const archiveStore = await RunArchiveStore.open(join(directory, "memory"));
	const trustedLocal = createPanTrustedLocalTools(directory);
	const session = new GeneralAgentSession({ authorization: { approval: async request => ({ requestId: request.requestId, decision: "allow-once" }) },
		kernel: "native",
		adapter,
		tools: trustedLocal.tools,
		systemPrompt: GENERAL_AGENT_SYSTEM_PROMPT,
		memory: { archiveStore, runbook: async () => ({ content: "test runbook", revision: TEST_RUNBOOK_REVISION }) },
		onObservation: (observation) => {
			observations.push(observation);
		},

	});
	const input = new PassThrough();
	const output = new PassThrough();
	let text = "";
	output.setEncoding("utf8");
	let runId = "";
	output.on("data", (chunk: string) => {
		text += chunk;
		if (chunk.includes("RUN_SUMMARY")) {
			runId = /run=([0-9a-f-]+)/.exec(chunk)?.[1] ?? "";
			setImmediate(() => input.write(":runs\n"));
		} else if (chunk.includes("ARCHIVE run=")) {
			setImmediate(() => input.write(`:replay ${runId}\n`));
		} else if (chunk.includes("SETTLED state=terminal")) {
			setImmediate(() => input.write(":exit\n"));
		} else if (chunk.includes("[y/N]> ")) {
			setImmediate(() => input.write("y\n"));
		} else if (chunk.endsWith("Task> ")) {
			setImmediate(() => input.write("first task\n"));
		}
	});
	const exitCode = await runTui({
		session,
		provider: adapter.providerId,
		model: adapter.modelId,
		thinking: adapter.reasoningLevel,
		workspace: directory,
		archiveStore,
		input,
		output,
	});
	assert.equal(exitCode, 0);
	assert.equal(faux.state.callCount, 1);
	assert.match(text, /ARCHIVE run=.* sealed=true state=terminal/);
	assert.match(text, /REPLAY run=.* \(archived; zero effects\)/);
	assert.match(text, /SETTLED state=terminal/);
	assert.match(text, /TASK first task/);
});

// C-MEM-06: every declared event kind survives archival/replay with canonical
// semantics; credential canaries never enter archive bytes; restricted
// reasoning renders nowhere.
test("archive preserves every declared event kind and excludes credential canaries and restricted reasoning", async () => {
	const directory = await workspace();
	const { adapter, faux } = fauxAdapter();
	faux.setResponses([
		panResponse(panCall("bash", { command: "printf probe" }, { id: "tool-1" }), {
			stopReason: "tool_calls",
			responseId: "response-tool",
		}),
		panResponse(
			[{ type: "text", text: "final public answer", privateReasoning: "RESTRICTED_REASONING_CANARY" } as never],
			{ stopReason: "stop" },
		),
	]);
	const observations: SessionObservation[] = [];
	process.env.DEEPSEEK_API_KEY = "TEST_CREDENTIAL_CANARY_NEVER_ARCHIVED";
	let session: GeneralAgentSession | undefined;
	try {
		session = await sessionWithMemory(directory, adapter, observations);
		const result = await session.runTask("exercise every event kind");
		assert.equal(result.status, "completed");
	} finally {
		if (session) await session.close();
		delete process.env.DEEPSEEK_API_KEY;
	}
	const body = archiveBytes(directory);
	assert.doesNotMatch(body, /TEST_CREDENTIAL_CANARY_NEVER_ARCHIVED/);
	assert.doesNotMatch(body, /RESTRICTED_REASONING_CANARY/);
	const rendered = observations.map((observation) => JSON.stringify(observation)).join("\n");
	assert.doesNotMatch(rendered, /RESTRICTED_REASONING_CANARY/);

	const store = await RunArchiveStore.open(join(directory, "memory"));
	const [runEntry] = await store.listRuns();
	assert.ok(runEntry);
	const records = await store.readArchive(runEntry.runId);
	const kinds = records.map((record) => String(record.type));
	for (const required of [
		"run.started",
		"model.turn_started",
		"model.turn_settled",
		"tool.started",
		"tool.settled",
		"run.terminal",
		"run.settled",
	]) {
		assert.ok(kinds.includes(required), `archive must contain ${required}`);
	}
	// Canonical semantics survive replay: key fields are intact.
	const settled = records.find((record) => record.type === "model.turn_settled") as
		| { responseId?: string; usage?: { totalTokens?: number } }
		| undefined;
	assert.ok(settled);
	const toolSettled = records.find((record) => record.type === "tool.settled") as
		| { toolName?: string; text?: string }
		| undefined;
	assert.equal(toolSettled?.toolName, "bash");
	assert.match(toolSettled?.text ?? "", /probe/);
});

// C-MEM-07: ledger admission validates sealed references and supersession is
// the only mutation; no update/delete path exists.
test("retrospective ledger enforces sealed reference integrity and supersession-only mutation", async () => {
	const directory = await workspace();
	const root = join(directory, "memory");
	const store = await RunArchiveStore.open(root);
	const ledger = await RetrospectiveLedger.open(root);
	const sealedHeadHash = async (runId: string): Promise<string | null> => {
		try {
			return (await store.readManifest(runId)).head_hash;
		} catch {
			return null;
		}
	};

	const writer = await store.beginRun("run-for-ledger");
	await writer.append({ type: "run.started", runId: writer.runId, task: "ledger target" });

	// unsealed reference rejected
	await assert.rejects(
		ledger.append(
			{ runId: writer.runId, archiveHeadHash: "sha256:whatever", kind: "note", body: "too early" },
			sealedHeadHash,
		),
		LedgerReferenceError,
	);
	const manifest = await writer.settle("terminal", "done");
	const note = await ledger.append(
		{ runId: writer.runId, archiveHeadHash: manifest.head_hash ?? "", kind: "note", body: "first interpretation" },
		sealedHeadHash,
	);
	// nonexistent archive and mismatched hash rejected
	await assert.rejects(
		ledger.append(
			{ runId: "no-such-run", archiveHeadHash: "sha256:x", kind: "note", body: "ghost" },
			sealedHeadHash,
		),
		LedgerReferenceError,
	);
	await assert.rejects(
		ledger.append(
			{ runId: writer.runId, archiveHeadHash: "sha256:forged", kind: "note", body: "wrong hash" },
			sealedHeadHash,
		),
		LedgerReferenceError,
	);
	// supersession-only correction
	const correction = await ledger.append(
		{
			runId: writer.runId,
			archiveHeadHash: manifest.head_hash ?? "",
			kind: "correction",
			body: "revised interpretation",
			supersedes: note.entry_id,
		},
		sealedHeadHash,
	);
	assert.equal(correction.supersedes, note.entry_id);
	const entries = await ledger.list();
	assert.equal(entries.length, 2);
	assert.equal(entries[0]?.body, "first interpretation");
	assert.equal(entries[1]?.supersedes, note.entry_id);
	// superseding a missing entry or superseding on a note is rejected
	await assert.rejects(
		ledger.append(
			{
				runId: writer.runId,
				archiveHeadHash: manifest.head_hash ?? "",
				kind: "correction",
				body: "orphan",
				supersedes: "retro-missing",
			},
			sealedHeadHash,
		),
		LedgerReferenceError,
	);
	const surface = ledger as unknown as Record<string, unknown>;
	assert.equal(typeof surface.update, "undefined");
	assert.equal(typeof surface.delete, "undefined");
});

// C-MEM-08: ledger entries are not trajectory and are never auto-promoted.
test("ledger entries are rejected as archive trajectory and the fact register is untouched", async () => {
	const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
	const factsPath = join(repoRoot, "docs", "evidence", "verified-project-facts.md");
	const factsBefore = readFileSync(factsPath);
	const directory = await workspace();
	const root = join(directory, "memory");
	const store = await RunArchiveStore.open(root);
	const ledger = await RetrospectiveLedger.open(root);
	const writer = await store.beginRun("run-distinct-types");
	await writer.append({ type: "run.started", runId: writer.runId, task: "typing" });
	const manifest = await writer.settle("terminal", "done");
	await ledger.append(
		{ runId: writer.runId, archiveHeadHash: manifest.head_hash ?? "", kind: "note", body: "interpretation" },
		async () => manifest.head_hash,
	);
	const [entry] = await ledger.list();
	assert.ok(entry);
	// A ledger line is not a run-archive record.
	assert.throws(
		() =>
			verifyArchiveBytes(`${JSON.stringify(entry)}\n`, {
				schema: "run-archive-manifest/v1",
				run_id: writer.runId,
				record_count: 1,
				head_hash: null,
				events_sha256: sha256(`${JSON.stringify(entry)}\n`),
				settled_state: "terminal",
				settled_reason: "x",
			}),
		ArchiveIntegrityError,
	);
	// Injecting a ledger line into a sealed archive fails integrity.
	const eventsPath = join(root, "runs", writer.runId, "events.jsonl");
	const sealedBody = await readFile(eventsPath, "utf8");
	await writeFile(eventsPath, `${sealedBody}${JSON.stringify(entry)}\n`, "utf8");
	await assert.rejects(store.readArchive(writer.runId), ArchiveIntegrityError);

	// Current invariant: these memory operations never promote interpretations.
	// The #25 revision-to-base freeze is reproduced by scripts/history-replay/.
	assert.deepEqual(readFileSync(factsPath), factsBefore, "memory operations must not mutate the fact register");
});

// C-MEM-09: every run records the exact Runbook revision in force at its
// creation; edits and reverts produce/restore revision identities; sealed
// archives keep resolving their originally recorded revision.
test("runbook revision binding survives later edits and reverts", async () => {
	const directory = await workspace();
	const runbookPath = join(directory, "RUNBOOK.md");
	const v0 = await editRunbook(runbookPath, "Runbook v0 guidance.\n");
	const { adapter, faux } = fauxAdapter();
	faux.setResponses([panResponse("one"), panResponse("two"), panResponse("three")]);

	const store = await RunArchiveStore.open(join(directory, "memory"));
	const trustedLocal = createPanTrustedLocalTools(directory);
	const session = new GeneralAgentSession({ authorization: { approval: async request => ({ requestId: request.requestId, decision: "allow-once" }) },
		kernel: "native",
		adapter,
		tools: trustedLocal.tools,
		systemPrompt: GENERAL_AGENT_SYSTEM_PROMPT,
		memory: { archiveStore: store, runbook: () => loadRunbook(runbookPath) },
		onObservation: () => {},

	});
	let runV0 = "";
	let runV1 = "";
	let runReverted = "";
	let v1Revision = "";
	try {
		runV0 = (await session.runTask("first")).runId;
		const v1 = await editRunbook(runbookPath, "Runbook v1 revised guidance.\n");
		assert.notEqual(v1.revision, v0.revision);
		v1Revision = v1.revision;
		runV1 = (await session.runTask("second")).runId;
		const reverted = await editRunbook(runbookPath, "Runbook v0 guidance.\n");
		assert.equal(reverted.revision, v0.revision);
		runReverted = (await session.runTask("third")).runId;
	} finally {
		await session.close();
	}

	const revisionOf = async (runId: string): Promise<string> => {
		const records = await store.readArchive(runId);
		const started = records[0] as { runbook_revision?: string };
		assert.ok(started.runbook_revision);
		return started.runbook_revision;
	};
	// Every run recorded the exact revision in force at its creation.
	assert.equal(await revisionOf(runV0), v0.revision);
	assert.equal(await revisionOf(runV1), v1Revision);
	assert.equal(await revisionOf(runReverted), v0.revision);
	// The file currently holds reverted v0 content; runV1's sealed record still
	// resolves to v1 — a later mutation never rewrites an old run's meaning.
	assert.equal((await loadRunbook(runbookPath)).revision, v0.revision);
	assert.equal(await revisionOf(runV1), v1Revision);
});

// CLI contract: default and explicit archives must be disjoint from the workspace.
test("CLI rejects overlapping default and explicit archives before Adapter construction", async () => {
	const output = new PassThrough();
	let text = "";
	output.setEncoding("utf8");
	output.on("data", (chunk: string) => {
		text += chunk;
	});
	let adapterConstructions = 0;
	const createNativeAdapter = (): never => {
		adapterConstructions += 1;
		throw new Error("Adapter must not be constructed for invalid CLI input");
	};
	const home = await workspace();
	const missing = await runCli(["--kernel", "native", "--workspace", home], { output, createNativeAdapter, home });
	assert.equal(missing, 2);
	assert.match(text, /disjoint/);

	const directory = await workspace();
	const nested = await runCli(["--kernel", "native", "--workspace", directory, "--memory-root", join(directory, "memory")], {
		output,
		createNativeAdapter,
	});
	assert.equal(nested, 2);
	assert.match(text, /disjoint/);
	assert.equal(adapterConstructions, 0);
});


// C-MEM-05 repair (Verdict #25 rejection): a sealed archive whose manifest is
// corrupted to invalid JSON — or is otherwise unreadable as a manifest — must
// produce typed ArchiveIntegrityError at readArchive/listRuns, must not make
// the memory root fail at startup, and must never receive recovery writes.
test("corrupted sealed manifest fails typed at read surfaces without blocking startup", async () => {
	const directory = await workspace();
	const root = join(directory, "memory");
	const store = await RunArchiveStore.open(root);

	const healthy = await store.beginRun("run-healthy");
	await healthy.append({ type: "run.started", runId: healthy.runId, task: "healthy" });
	await healthy.settle("terminal", "done");
	const corrupted = await store.beginRun("run-corrupted-manifest");
	await corrupted.append({ type: "run.started", runId: corrupted.runId, task: "will be corrupted" });
	await corrupted.settle("terminal", "done");
	await writeFile(
		join(root, "runs", corrupted.runId, "manifest.json"),
		"{ not json !!!",
		"utf8",
	);

	// Startup tolerates the corruption: open succeeds and recovers nothing.
	const reopened = await RunArchiveStore.open(root);
	// Read surfaces fail typed.
	await assert.rejects(reopened.readManifest(corrupted.runId), ArchiveIntegrityError);
	await assert.rejects(reopened.readArchive(corrupted.runId), ArchiveIntegrityError);
	await assert.rejects(reopened.listRuns(), ArchiveIntegrityError);
	// The corrupted archive remains sealed to writers.
	await assert.rejects(reopened.recoverRun(corrupted.runId), ArchiveSealedError);
	// Healthy archives are unaffected.
	const records = await reopened.readArchive(healthy.runId);
	assert.ok(records.length > 0);

	// A valid-JSON but wrong-shape manifest is also a typed failure.
	const writer = await reopened.beginRun("run-wrong-schema-manifest");
	await writer.append({ type: "run.started", runId: writer.runId, task: "shape" });
	await writer.settle("terminal", "done");
	await writeFile(
		join(root, "runs", writer.runId, "manifest.json"),
		'{"schema":"something-else","run_id":"run-wrong-schema-manifest"}\n',
		"utf8",
	);
	await assert.rejects(reopened.readManifest(writer.runId), ArchiveIntegrityError);
	await assert.rejects(reopened.readArchive(writer.runId), ArchiveIntegrityError);
});

// IC-2: :runs renders typed archive failures like :replay does.
test("TUI :runs renders a typed ARCHIVE_ERROR for a corrupted manifest with zero Provider calls", async () => {
	const directory = await workspace();
	const root = join(directory, "memory");
	const store = await RunArchiveStore.open(root);
	const writer = await store.beginRun("run-corrupt-for-tui");
	await writer.append({ type: "run.started", runId: writer.runId, task: "x" });
	await writer.settle("terminal", "done");
	await writeFile(join(root, "runs", writer.runId, "manifest.json"), "not json at all", "utf8");

	const { adapter, faux } = fauxAdapter();
	const archiveStore = await RunArchiveStore.open(root);
	const trustedLocal = createPanTrustedLocalTools(directory);
	const session = new GeneralAgentSession({ authorization: { approval: async request => ({ requestId: request.requestId, decision: "allow-once" }) },
		kernel: "native",
		adapter,
		tools: trustedLocal.tools,
		systemPrompt: GENERAL_AGENT_SYSTEM_PROMPT,
		memory: {
			archiveStore,
			runbook: async () => ({ content: "test runbook", revision: TEST_RUNBOOK_REVISION }),
		},
		onObservation: () => {},

	});
	const input = new PassThrough();
	const output = new PassThrough();
	let text = "";
	output.setEncoding("utf8");
	output.on("data", (chunk: string) => {
		text += chunk;
		if (chunk.includes("[y/N]> ")) setImmediate(() => input.write("y\n"));
		else if (chunk.endsWith("Task> ")) {
			setImmediate(() => input.write(text.includes("ARCHIVE_ERROR") ? ":exit\n" : ":runs\n"));
		}
	});
	const exitCode = await runTui({
		session,
		provider: adapter.providerId,
		model: adapter.modelId,
		thinking: adapter.reasoningLevel,
		workspace: directory,
		archiveStore,
		input,
		output,
	});
	assert.equal(exitCode, 0);
	assert.equal(faux.state.callCount, 0);
	assert.match(text, /ARCHIVE_ERROR .*manifest is not valid JSON/);
});
