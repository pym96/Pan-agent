import type { AgentToolDefinition } from "../protocol/agent-tool.ts";
import { assertJsonObject, UNAVAILABLE, type Availability, type ResponseIdentity, type ToolCall } from "../protocol/canonical-protocol.ts";

export type WireRecord = Record<string, unknown>;

export interface WireToolCallAccumulator {
	readonly index: number;
	id: string;
	type?: "function";
	name: string;
	arguments: string;
}

export interface IdentityAccumulator {
	id?: string;
	model?: string;
	fingerprint?: string;
	created?: number;
}

export function isRecord(value: unknown): value is WireRecord {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function encodeToolDefinitions(tools: readonly AgentToolDefinition[]): WireRecord[] {
	return tools.map((tool) => ({
		type: "function",
		function: {
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
		},
	}));
}

/** Shared chat-completion wire grammar. Adapters supply their own protocol error identity. */
type RejectField = (detail: string) => never;

export async function readBodyBytes(reject: RejectField, body: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of body) {
		if (!(chunk instanceof Uint8Array)) reject("transport_chunk_invalid");
		chunks.push(chunk);
		size += chunk.byteLength;
	}
	const combined = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return combined;
}

export async function* readSseEvents(reject: RejectField, body: AsyncIterable<Uint8Array>): AsyncIterable<string> {
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let buffer = "";
	let dataLines: string[] = [];
	const events: string[] = [];
	const processLine = (rawLine: string): void => {
		const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
		if (line.length === 0) {
			if (dataLines.length > 0) events.push(dataLines.join("\n"));
			dataLines = [];
			return;
		}
		if (line.startsWith(":")) return;
		if (!line.startsWith("data:")) reject("sse_field_unsupported");
		const value = line.slice(5);
		dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
	};
	for await (const chunk of body) {
		if (!(chunk instanceof Uint8Array)) reject("transport_chunk_invalid");
		try {
			buffer += decoder.decode(chunk, { stream: true });
		} catch {
			reject("sse_invalid_utf8");
		}
		let newline = buffer.indexOf("\n");
		while (newline !== -1) {
			processLine(buffer.slice(0, newline));
			buffer = buffer.slice(newline + 1);
			while (events.length) yield events.shift()!;
			newline = buffer.indexOf("\n");
		}
	}
	try {
		buffer += decoder.decode();
	} catch {
		reject("sse_invalid_utf8");
	}
	if (buffer.length > 0) processLine(buffer);
	if (dataLines.length > 0) events.push(dataLines.join("\n"));
	for (const event of events) yield event;
}

function reported(value: string | undefined): Availability<string> {
	return value === undefined ? UNAVAILABLE : { status: "reported", value };
}

export function responseIdentityOf(provider: string, accumulator: IdentityAccumulator = {}): ResponseIdentity {
	return {
		provider: { status: "reported", value: provider },
		model: reported(accumulator.model),
		responseId: reported(accumulator.id),
		backendFingerprint: reported(accumulator.fingerprint),
	};
}

export function observeIdentity(reject: RejectField, accumulator: IdentityAccumulator, envelope: WireRecord): void {
	const fields = [
		["id", "id"],
		["model", "model"],
		["system_fingerprint", "fingerprint"],
	] as const;
	for (const [wireName, localName] of fields) {
		const value = envelope[wireName];
		if (value === undefined || value === null) continue;
		if (typeof value !== "string" || value.length === 0) reject(`${wireName}_invalid`);
		const prior = accumulator[localName];
		if (prior !== undefined && prior !== value) reject(`${wireName}_inconsistent`);
		accumulator[localName] = value;
	}
	const created = envelope.created;
	if (created === undefined || created === null) return;
	if (typeof created !== "number" || !Number.isInteger(created) || created < 0) reject("created_invalid");
	if (accumulator.created !== undefined && accumulator.created !== created) reject("created_inconsistent");
	accumulator.created = created;
}

export function appendToolCall(
	reject: RejectField,
	accumulators: Map<number, WireToolCallAccumulator>,
	raw: unknown,
): void {
	if (!isRecord(raw)) reject("tool_call_delta_invalid");
	const index = raw.index;
	if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
		reject("tool_call_index_invalid");
	}
	const accumulator = accumulators.get(index) ?? { index, id: "", name: "", arguments: "" };
	const id = raw.id;
	if (id !== undefined && id !== null) {
		if (typeof id !== "string") reject("tool_call_id_invalid");
		accumulator.id += id;
	}
	const type = raw.type;
	if (type !== undefined && type !== null) {
		if (type !== "function") reject("tool_call_type_invalid");
		accumulator.type = "function";
	}
	const fn = raw.function;
	if (fn !== undefined && fn !== null) {
		if (!isRecord(fn)) reject("tool_call_function_invalid");
		if (fn.name !== undefined && fn.name !== null) {
			if (typeof fn.name !== "string") reject("tool_call_name_invalid");
			accumulator.name += fn.name;
		}
		if (fn.arguments !== undefined && fn.arguments !== null) {
			if (typeof fn.arguments !== "string") reject("tool_call_arguments_invalid");
			accumulator.arguments += fn.arguments;
		}
	}
	accumulators.set(index, accumulator);
}

export function completeToolCalls(reject: RejectField, accumulators: Map<number, WireToolCallAccumulator>): ToolCall[] {
	const ordered = [...accumulators.values()].sort((left, right) => left.index - right.index);
	for (let index = 0; index < ordered.length; index += 1) {
		if (ordered[index]?.index !== index) reject("tool_call_index_gap");
	}
	return ordered.map((item) => {
		if (!item.id || item.type !== "function" || !item.name || !item.arguments) {
			reject("tool_call_incomplete");
		}
		let argumentsValue: unknown;
		try {
			argumentsValue = JSON.parse(item.arguments);
		} catch {
			reject("tool_call_arguments_json_invalid");
		}
		try {
			assertJsonObject(argumentsValue, "tool_call.arguments");
		} catch {
			reject("tool_call_arguments_object_required");
		}
		return { type: "tool_call", id: item.id, name: item.name, arguments: argumentsValue };
	});
}
