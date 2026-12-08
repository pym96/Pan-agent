/**
 * Run Archive — the WorkOrder #25 raw-trajectory memory lane.
 *
 * One archive per run: an append-only `events.jsonl` hash chain plus a
 * `manifest.json` seal written at settlement. A sealed archive is read-only
 * through every application-owned write interface; byte-level tampering is
 * detectable by integrity verification. After a writer dies or closes, recovery
 * seals its durable settlement or appends a distinct interrupted settlement.
 * Its identity is never reused.
 *
 * Application-owned write interfaces (exhaustive enumeration):
 *   1. `RunArchiveStore.beginRun(...)` — creates a new archive; refuses an
 *      existing run identity.
 *   2. `RunArchiveWriter.append(...)` — appends while active; refuses after
 *      sealing.
 *   3. `RunArchiveWriter.settle(...)` — seals once; refuses a second seal.
 *   4. `RunArchiveStore.recoverRun(...)` — settles an unsealed archive as
 *      interrupted; refuses sealed archives.
 * No overwrite or delete interface exists. Recovery preserves the verified prefix.
 *
 * This is an application-level contract, not a filesystem-immutability or
 * OS-isolation claim.
 */

import { createHash, randomUUID } from "node:crypto";
import { constants, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { lstat, mkdir, open as openFile, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export const RUN_ARCHIVE_RECORD_SCHEMA = "run-archive-record/v1";
export const RUN_ARCHIVE_MANIFEST_SCHEMA = "run-archive-manifest/v1";

export type ArchiveSettledState = "terminal" | "cancelled" | "failed" | "interrupted";

export class ArchiveIdentityError extends Error {}
export class ArchiveSealedError extends Error {}
export class ArchiveBusyError extends Error {}
export class ArchiveIntegrityError extends Error {}
export class ArchiveNotFoundError extends Error {}

interface ArchiveRecordLine {
	schema: typeof RUN_ARCHIVE_RECORD_SCHEMA;
	sequence: number;
	run_id: string;
	previous_hash: string | null;
	record: Record<string, unknown>;
}

export interface RunArchiveManifest {
	readonly schema: typeof RUN_ARCHIVE_MANIFEST_SCHEMA;
	readonly run_id: string;
	readonly record_count: number;
	readonly head_hash: string | null;
	readonly events_sha256: string;
	readonly settled_state: ArchiveSettledState;
	readonly settled_reason: string;
}

export interface RunSummaryEntry {
	readonly runId: string;
	readonly sealed: boolean;
	readonly settledState?: ArchiveSettledState;
	readonly recordCount: number;
}

function canonicalJson(value: unknown): string {
	return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (value !== null && typeof value === "object") {
		const input = value as Record<string, unknown>;
		const output: Record<string, unknown> = {};
		for (const key of Object.keys(input).sort()) output[key] = sortKeys(input[key]);
		return output;
	}
	return value;
}

function sha256Hex(body: string | Buffer): string {
	return createHash("sha256").update(body).digest("hex");
}

function parseLine(line: string, lineNumber: number): ArchiveRecordLine {
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		throw new ArchiveIntegrityError(`archive line ${lineNumber} is not valid JSON`);
	}
	const record = parsed as Partial<ArchiveRecordLine>;
	if (
		record === null ||
		typeof record !== "object" ||
		record.schema !== RUN_ARCHIVE_RECORD_SCHEMA ||
		typeof record.sequence !== "number" ||
		typeof record.run_id !== "string" ||
		!("previous_hash" in record) ||
		typeof record.record !== "object" ||
		record.record === null
	) {
		throw new ArchiveIntegrityError(`archive line ${lineNumber} is not a ${RUN_ARCHIVE_RECORD_SCHEMA} record`);
	}
	return record as ArchiveRecordLine;
}

/** Verify every line's chain linkage against the file bytes and manifest. */
export function verifyArchiveBytes(eventsBody: string, manifest: RunArchiveManifest): void {
	if (manifest.schema !== RUN_ARCHIVE_MANIFEST_SCHEMA) {
		throw new ArchiveIntegrityError("archive manifest schema mismatch");
	}
	if (sha256Hex(eventsBody) !== manifest.events_sha256) {
		throw new ArchiveIntegrityError("archive events bytes diverge from the sealed manifest");
	}
	const lines = eventsBody.length === 0 ? [] : eventsBody.split("\n").filter((line) => line.length > 0);
	let previousHash: string | null = null;
	lines.forEach((line, index) => {
		const parsed = parseLine(line, index + 1);
		if (parsed.sequence !== index) {
			throw new ArchiveIntegrityError(`archive line ${index + 1} sequence ${parsed.sequence} != ${index}`);
		}
		if (parsed.run_id !== manifest.run_id) {
			throw new ArchiveIntegrityError(`archive line ${index + 1} run identity mismatch`);
		}
		if (parsed.previous_hash !== previousHash) {
			throw new ArchiveIntegrityError(`archive line ${index + 1} hash chain is broken`);
		}
		previousHash = `sha256:${sha256Hex(line)}`;
	});
	if (lines.length !== manifest.record_count) {
		throw new ArchiveIntegrityError(
			`archive record count ${lines.length} diverges from sealed ${manifest.record_count}`,
		);
	}
	if (previousHash !== manifest.head_hash) {
		throw new ArchiveIntegrityError("archive head hash diverges from the sealed manifest");
	}
}

function missing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

function ownerDirectory(runRoot: string): string {
	return join(realpathSync(dirname(runRoot)) + ".owners", basename(runRoot));
}

/** Never unlink a lock inode: every contender for an identity must see the same lock. */
function takeOwnership(runRoot: string): DatabaseSync {
	const directory = ownerDirectory(runRoot);
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
	const database = new DatabaseSync(join(directory, "lock"));
	try {
		database.exec("BEGIN EXCLUSIVE");
		return database;
	} catch (error) {
		database.close();
		if ((error as { errcode?: number }).errcode === 5) {
			throw new ArchiveBusyError(`archive ${basename(runRoot)} has an active writer`);
		}
		throw error;
	}
}

function requireUnsealed(manifestPath: string): void {
	try {
		lstatSync(manifestPath);
	} catch (error) {
		if (missing(error)) return;
		throw error;
	}
	throw new ArchiveSealedError(`archive at ${manifestPath} is sealed`);
}

async function optionalBytes(path: string): Promise<Buffer | undefined> {
	try {
		return await readFile(path);
	} catch (error) {
		if (!missing(error)) throw error;
		// A dangling symlink also reports ENOENT from readFile.
		try {
			if (!(await lstat(path)).isSymbolicLink()) return readFile(path);
		} catch (statError) {
			if (missing(statError)) return undefined;
			throw statError;
		}
		throw new ArchiveIntegrityError(`archive file is inaccessible: ${path}`);
	}
}

async function publish(path: string, contents: string, mode: number): Promise<void> {
	// While we own this run, only a previous interrupted publication can have
	// left the staging name. Replace the entry without following a link.
	const pending = path + ".pending";
	await rm(pending, { force: true });
	await writeFile(pending, contents, { flag: "wx", flush: true, mode });
	await rename(pending, path);
}

function recordBytes(runId: string, sequence: number, previousHash: string | null, record: Record<string, unknown>): string {
	return canonicalJson({ schema: RUN_ARCHIVE_RECORD_SCHEMA, sequence, run_id: runId, previous_hash: previousHash, record });
}

interface TailRepair {
	inode: string;
	prefixBytes: number;
	tornBytes: number;
	prefixHash: string;
	originalHash: string;
}

function parseRepair(bytes: Buffer, inode: string): TailRepair {
	try {
		const { checksum, ...plan } = JSON.parse(bytes.toString("utf8"));
		if (checksum === sha256Hex(canonicalJson(plan)) && plan.inode === inode && Number.isSafeInteger(plan.prefixBytes) && plan.prefixBytes >= 0 &&
			Number.isSafeInteger(plan.tornBytes) && plan.tornBytes >= 0 &&
			typeof plan.prefixHash === "string" && /^[0-9a-f]{64}$/.test(plan.prefixHash) &&
			typeof plan.originalHash === "string" && /^[0-9a-f]{64}$/.test(plan.originalHash)) return plan;
	} catch { /* Invalid persisted repair metadata must never authorize a write. */ }
	throw new ArchiveIntegrityError("invalid archive tail repair metadata");
}

function inspectPrefix(raw: Buffer, runId: string) {
	let offset = 0;
	let sequence = 0;
	let previousHash: string | null = null;
	let last: Record<string, unknown> | undefined;
	while (offset < raw.length) {
		const end = raw.indexOf(10, offset);
		const bytes = raw.subarray(offset, end === -1 ? raw.length : end);
		const line = bytes.toString("utf8");
		if (end === -1) {
			// A crash may have lost only the delimiter of an otherwise complete record.
			try { JSON.parse(line); } catch { break; }
		}
		const parsed = parseLine(line, sequence + 1);
		if (last?.type === "run.settled" || !Buffer.from(line).equals(bytes) || parsed.sequence !== sequence ||
			parsed.run_id !== runId || parsed.previous_hash !== previousHash) {
			throw new ArchiveIntegrityError(`invalid durable record at byte ${offset} in ${runId}`);
		}
		sequence++;
		previousHash = `sha256:${sha256Hex(line)}`;
		last = parsed.record;
		offset = end === -1 ? raw.length : end + 1;
	}
	return { offset, sequence, previousHash, last };
}

export class RunArchiveWriter {
	readonly runId: string;
	private readonly eventsPath: string;
	private readonly manifestPath: string;
	private sequence: number;
	private previousHash: string | null;
	private owner?: DatabaseSync;
	private sealed = false;
	private pending: Promise<void> = Promise.resolve();

	private constructor(runId: string, eventsPath: string, manifestPath: string, sequence: number, previousHash: string | null, owner: DatabaseSync) {
		this.runId = runId;
		this.eventsPath = eventsPath;
		this.manifestPath = manifestPath;
		this.sequence = sequence;
		this.previousHash = previousHash;
		this.owner = owner;
	}

	static async create(runRoot: string, runId: string): Promise<RunArchiveWriter> {
		const owner = takeOwnership(runRoot);
		try {
			await mkdir(runRoot);
			return new RunArchiveWriter(runId, join(runRoot, "events.jsonl"), join(runRoot, "manifest.json"), 0, null, owner);
		} catch (error) {
			owner.close();
			throw error;
		}
	}

	static resume(runId: string, eventsPath: string, manifestPath: string, sequence: number, previousHash: string | null): RunArchiveWriter {
		const parent = dirname(resolve(eventsPath));
		if (resolve(manifestPath) !== join(parent, "manifest.json") || basename(eventsPath) !== "events.jsonl") {
			throw new ArchiveIdentityError("resume requires the archive's own events and manifest paths");
		}
		requireUnsealed(manifestPath);
		const owner = takeOwnership(realpathSync(parent));
		try {
			requireUnsealed(manifestPath);
			return new RunArchiveWriter(runId, eventsPath, manifestPath, sequence, previousHash, owner);
		} catch (error) {
			owner.close();
			throw error;
		}
	}

	get isSealed(): boolean { return this.sealed; }

	/** Abandon an unsealed writer once its pending operations have finished. */
	async close(): Promise<void> {
		await this.pending;
		this.release();
	}

	private release(): void {
		this.owner?.close();
		this.owner = undefined;
	}

	private serialize<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.pending.then(async () => {
			if (!this.owner) throw new ArchiveSealedError(`archive ${this.runId} writer is closed`);
			try {
				requireUnsealed(this.manifestPath);
				return await operation();
			} catch (error) {
				if (error instanceof ArchiveSealedError) this.sealed = true;
				this.release();
				throw error;
			}
		});
		this.pending = result.then(() => {}, () => {});
		return result;
	}

	append(record: Record<string, unknown>): Promise<void> {
		return this.serialize(() => this.appendRecord(record));
	}

	private async appendRecord(record: Record<string, unknown>): Promise<void> {
		const line = recordBytes(this.runId, this.sequence, this.previousHash, record);
		const handle = await openFile(this.eventsPath, "a");
		try {
			await handle.appendFile(line + "\n", "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		this.previousHash = `sha256:${sha256Hex(line)}`;
		this.sequence++;
	}

	settle(state: ArchiveSettledState, reason: string): Promise<RunArchiveManifest> {
		return this.serialize(async () => {
			await this.appendRecord({ type: "run.settled", settled_state: state, reason });
			return this.seal(state, reason, sha256Hex(await readFile(this.eventsPath)));
		});
	}

	private async seal(state: ArchiveSettledState, reason: string, eventsHash: string, mode = 0o666): Promise<RunArchiveManifest> {
		const manifest: RunArchiveManifest = {
			schema: RUN_ARCHIVE_MANIFEST_SCHEMA, run_id: this.runId, record_count: this.sequence,
			head_hash: this.previousHash, events_sha256: eventsHash,
			settled_state: state, settled_reason: reason,
		};
		await publish(this.manifestPath, canonicalJson(manifest) + "\n", mode);
		this.sealed = true;
		this.release();
		return manifest;
	}

	static async recover(runRoot: string, runId: string): Promise<RunArchiveManifest> {
		await lstat(runRoot); // A nonexistent identity has no lock or recovery work.
		const eventsPath = join(runRoot, "events.jsonl");
		const writer = RunArchiveWriter.resume(runId, eventsPath, join(runRoot, "manifest.json"), 0, null);
		try {
			const planPath = join(ownerDirectory(realpathSync(runRoot)), "tail-repair.json");
			const saved = await optionalBytes(planPath);
			// Open the actual inode with write access before planning any recovery. A
			// writable parent directory does not confer permission to edit its files.
			const flags = constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK;
			const handle = await openFile(eventsPath, saved ? flags : flags | constants.O_CREAT, 0o600);
			try {
				const stat = await handle.stat({ bigint: true });
				if (!stat.isFile()) throw new ArchiveIntegrityError("archive events is not a regular file");
				const inode = `${stat.dev}:${stat.ino}`;
				const raw = await handle.readFile();
				const plan = saved ? parseRepair(saved, inode) : undefined;
				const input = plan ? raw.subarray(0, plan.prefixBytes) : raw;
				const { offset, sequence, previousHash, last } = inspectPrefix(input, runId);
				const prefix = raw.subarray(0, offset);
				if (plan && (offset !== plan.prefixBytes || sha256Hex(prefix) !== plan.prefixHash)) {
					throw new ArchiveIntegrityError("archive prefix diverges from interrupted tail repair");
				}
				const tornBytes = plan?.tornBytes ?? raw.length - offset;
				let reason = `recovered_unsealed_run torn_tail_bytes=${tornBytes}`;
				let state: ArchiveSettledState = "interrupted";
				let suffixText = offset > 0 && prefix.at(-1) !== 10 ? "\n" : "";
				writer.sequence = sequence;
				writer.previousHash = previousHash;
				if (last?.type === "run.settled") {
					if (tornBytes || typeof last.reason !== "string" ||
						!["terminal", "cancelled", "failed", "interrupted"].includes(String(last.settled_state))) {
						throw new ArchiveIntegrityError(`invalid final settlement for ${runId}`);
					}
					reason = last.reason;
					state = last.settled_state as ArchiveSettledState;
				} else {
					const line = recordBytes(runId, sequence, previousHash, { type: "run.settled", settled_state: state, reason });
					suffixText += line + "\n";
					writer.sequence++;
					writer.previousHash = `sha256:${sha256Hex(line)}`;
				}

				const suffix = Buffer.from(suffixText);
				const currentTail = raw.subarray(offset);
				if (plan && sha256Hex(raw) !== plan.originalHash && !suffix.subarray(0, currentTail.length).equals(currentTail)) {
					throw new ArchiveIntegrityError("unexpected archive bytes during interrupted tail repair");
				}
				if (!currentTail.equals(suffix)) {
					if (!plan) {
						const journal: TailRepair = { inode, prefixBytes: offset, tornBytes, prefixHash: sha256Hex(prefix), originalHash: sha256Hex(raw) };
						await publish(planPath, canonicalJson({ ...journal, checksum: sha256Hex(canonicalJson(journal)) }), 0o600);
					}
					if (currentTail.length) await handle.truncate(offset);
					let written = 0;
					while (written < suffix.length) {
						const result = await handle.write(suffix, written, suffix.length - written, offset + written);
						if (!result.bytesWritten) throw new Error("archive tail write made no progress");
						written += result.bytesWritten;
					}
				}
				await handle.sync();
				await rm(planPath, { force: true });
				const eventsHash = createHash("sha256").update(prefix).update(suffix).digest("hex");
				return await writer.seal(state, reason, eventsHash, 0o600);
			} finally {
				await handle.close();
			}
		} finally {
			writer.release();
		}
	}
}

export class RunArchiveStore {
	readonly root: string;

	private constructor(root: string) {
		this.root = root;
	}

	/** Open (creating if needed) an archive root and recover any unsealed runs. */
	static async open(root: string): Promise<RunArchiveStore> {
		const runsRoot = join(root, "runs");
		await mkdir(runsRoot, { recursive: true });
		const store = new RunArchiveStore(root);
		for (const entry of await readdir(runsRoot, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const manifestPath = join(runsRoot, entry.name, "manifest.json");
			try {
				await lstat(manifestPath);
				// Every existing seal (including a malformed one) is left untouched.
				continue;
			} catch (error) {
				if (!missing(error)) throw error;
			}
			try {
				await store.recoverRun(entry.name);
			} catch (error) {
				if (!(error instanceof ArchiveBusyError || error instanceof ArchiveSealedError ||
					error instanceof ArchiveIntegrityError)) throw error;
			}
		}
		return store;
	}

	/**
	 * Settle an unsealed archive as interrupted: verify the causal prefix,
	 * truncate torn tail bytes from a mid-write crash (their count is disclosed
	 * in the marker, never silently dropped), append the interrupted
	 * settlement, and seal.
	 */
	recoverRun(runId: string): Promise<RunArchiveManifest> {
		return RunArchiveWriter.recover(join(this.root, "runs", runId), runId);
	}

	/** Begin a new run archive; the run identity must be unique and unused. */
	async beginRun(runId: string = randomUUID()): Promise<RunArchiveWriter> {
		try {
			return await RunArchiveWriter.create(join(this.root, "runs", runId), runId);
		} catch (error) {
			if (error instanceof ArchiveBusyError || (error instanceof Error && "code" in error && error.code === "EEXIST")) {
				throw new ArchiveIdentityError(`run identity already exists: ${runId}`);
			}
			throw error;
		}
	}

	async listRuns(): Promise<RunSummaryEntry[]> {
		const runsRoot = join(this.root, "runs");
		const entries = await readdir(runsRoot, { withFileTypes: true });
		const runs: RunSummaryEntry[] = [];
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			try {
				const manifest = await this.readManifest(entry.name);
				runs.push({
					runId: entry.name,
					sealed: true,
					settledState: manifest.settled_state,
					recordCount: manifest.record_count,
				});
			} catch (error) {
				if (error instanceof ArchiveNotFoundError) {
					runs.push({ runId: entry.name, sealed: false, recordCount: 0 });
					continue;
				}
				throw error;
			}
		}
		return runs.sort((left, right) => left.runId.localeCompare(right.runId));
	}

	async readManifest(runId: string): Promise<RunArchiveManifest> {
		const body = await optionalBytes(join(this.root, "runs", runId, "manifest.json"));
		if (!body) throw new ArchiveNotFoundError(`no sealed archive for run ${runId}`);
		let manifest: unknown;
		try {
			manifest = JSON.parse(body.toString("utf8"));
		} catch {
			throw new ArchiveIntegrityError(`archive ${runId} manifest is not valid JSON`);
		}
		const candidate = manifest as Partial<RunArchiveManifest>;
		if (
			candidate === null ||
			typeof candidate !== "object" ||
			candidate.schema !== RUN_ARCHIVE_MANIFEST_SCHEMA ||
			typeof candidate.run_id !== "string" ||
			typeof candidate.record_count !== "number" ||
			!("head_hash" in candidate) ||
			typeof candidate.events_sha256 !== "string" ||
			typeof candidate.settled_state !== "string" ||
			typeof candidate.settled_reason !== "string"
		) {
			throw new ArchiveIntegrityError(`archive ${runId} manifest is not a ${RUN_ARCHIVE_MANIFEST_SCHEMA} record`);
		}
		return candidate as RunArchiveManifest;
	}

	/** Read and verify a sealed archive; any byte deviation fails typed. */
	async readArchive(runId: string): Promise<Record<string, unknown>[]> {
		const manifest = await this.readManifest(runId);
		const eventsBody = await readFile(join(this.root, "runs", runId, "events.jsonl"), "utf8");
		verifyArchiveBytes(eventsBody, manifest);
		return eventsBody
			.split("\n")
			.filter((line) => line.length > 0)
			.map((line, index) => parseLine(line, index + 1).record);
	}
}
