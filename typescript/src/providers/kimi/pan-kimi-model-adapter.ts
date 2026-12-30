import { inspectPng, maxPngBytes } from "../../protocol/png.ts";
/** #53 Pan-owned Kimi Code ModelAdapter: canonical Context in, one assembled canonical outcome out.
 *  OpenAI-compatible streaming chat completions on the frozen official endpoint.
 *  Legacy remains stateless; K3 continuation is private and exact-message-bound. No raw error detail. */
import {
	appendToolCall, completeToolCalls, encodeToolDefinitions, isRecord, observeIdentity,
	readBodyBytes, readSseEvents, responseIdentityOf, type IdentityAccumulator, type WireRecord, type WireToolCallAccumulator,
} from "../chat-completion-wire.ts";
import { modelToolError } from "../../protocol/tool-outcome.ts";
import { validateAgentToolDefinitions } from "../../protocol/agent-tool.ts";
import {
	CanonicalProtocolError,
	UNAVAILABLE,
	validateCanonicalContext,
	validateModelOutcome,
	type AssistantMessage,
	type JsonValue,
	type Message,
	type ModelFailure,
	type ModelFailureCategory,
	type ModelOutcome,
	type ModelResponse,
	type ResponseIdentity,
	type ToolCall,
	type Usage,
} from "../../protocol/canonical-protocol.ts";
import { DEFAULT_KIMI_PROFILE, KIMI_K3_MODEL_ID, validateKimiProfile, type KimiProfile } from "./kimi-profile.ts";
import { KimiContinuation, type KimiRequestLineage } from "./kimi-continuation.ts";
import {
	KimiFetchTransport,
	KimiTransportConfigurationError,
	abortableKimiBody,
	type KimiTransport,
	type KimiTransportRequest,
	type KimiTransportResponse,
} from "./kimi-transport.ts";
import type { ModelAdapter, ModelExchangeRequest } from "../../protocol/model-adapter-contract.ts";

/** Frozen status→category table. The provider error body is never read into detail. */
export const KIMI_HTTP_FAILURE_TABLE = Object.freeze({
	400: { category: "provider", retryable: false, detail: "kimi_http_400" },
	401: { category: "authentication", retryable: false, detail: "kimi_http_401_authentication" },
	403: { category: "authentication", retryable: false, detail: "kimi_http_403_forbidden" },
	404: { category: "provider", retryable: false, detail: "kimi_http_404" },
	422: { category: "provider", retryable: false, detail: "kimi_http_422" },
	429: { category: "rate_limit", retryable: true, detail: "kimi_http_429_rate_limit" },
	500: { category: "provider", retryable: true, detail: "kimi_http_500" },
	502: { category: "provider", retryable: true, detail: "kimi_http_502" },
	503: { category: "provider", retryable: true, detail: "kimi_http_503" },
} satisfies Readonly<Record<number, { category: ModelFailureCategory; retryable: boolean; detail: string }>>);

import { newKimiStructure, observeReasoning, type KimiStructure } from "./kimi-structure.ts";

class KimiProtocolError extends Error {
	readonly code: string;

	constructor(code: string) {
		super(code);
		this.name = "KimiProtocolError";
		this.code = code;
	}
}

function protocol(code: string): never {
	throw new KimiProtocolError(code);
}

function rejectWireField(detail: string): never {
	return protocol(`kimi_${detail}`);
}

function failure(
	category: ModelFailureCategory,
	detail: string,
	retryable: boolean,
	identity: ResponseIdentity = responseIdentityOf("kimi-code"),
	usage: Usage = UNAVAILABLE,
): ModelFailure {
	return { kind: "failure", category, detail, retryable, identity, usage };
}

function safeCode(error: unknown): string {
	if (error instanceof KimiProtocolError || error instanceof CanonicalProtocolError) return error.code;
	return "kimi_protocol_failure";
}

function encodeSingleText(
	content: readonly ({ readonly type: "text"; readonly text: string } | { readonly type: "image" })[],
	code: string,
): string {
	if (content.some((item) => item.type === "image")) protocol("kimi_image_input_unsupported");
	const text = content.filter((item): item is { readonly type: "text"; readonly text: string } => item.type === "text");
	if (text.length !== 1) protocol(code);
	return text[0]?.text ?? "";
}

function encodeAssistant(message: AssistantMessage, reasoning?: string): WireRecord {
	const textBlocks = message.content.filter((item) => item.type === "text");
	if (textBlocks.length > 1) protocol("kimi_assistant_text_blocks_unsupported");
	const calls = message.content.filter((item): item is ToolCall => item.type === "tool_call");
	const encoded: WireRecord = {
		role: "assistant",
		content: textBlocks[0]?.text ?? "",
	};
	if (reasoning !== undefined) encoded.reasoning_content = reasoning;
	if (calls.length > 0) {
		encoded.tool_calls = calls.map((call) => ({
			id: call.id,
			type: "function",
			function: { name: call.name, arguments: JSON.stringify(call.arguments) },
		}));
	}
	return encoded;
}

function encodeMessages(systemPrompt: string, messages: readonly Message[], continuation?: KimiContinuation, request?: ModelExchangeRequest): WireRecord[] {
	const encoded: WireRecord[] = [{ role: "system", content: systemPrompt }];
	for (const [index, message] of messages.entries()) {
		if (message.role === "user") {
			const [question, image] = message.content;
            if (message.content.length === 2 && question?.type === "text" && image?.type === "image") {
                if (image.mediaType !== "image/png" || image.data.length > Math.ceil(maxPngBytes/3)*4)
                    protocol("kimi_image_input_invalid");
                const bytes = Buffer.from(image.data, "base64");
                if (bytes.toString("base64") !== image.data) protocol("kimi_image_input_invalid");
                try { inspectPng(bytes); } catch { protocol("kimi_image_input_invalid"); }
                encoded.push({role:"user", content:[{type:"text",text:question.text},
                    {type:"image_url",image_url:{url:"data:image/png;base64,"+image.data}}]});
            } else encoded.push({ role: "user", content: encodeSingleText(message.content, "kimi_user_text_blocks_unsupported") });
			continue;
		}
		if (message.role === "assistant") {
			let reasoning: string | undefined;
			try { reasoning = continuation?.resolve(message, index, request!); }
			catch { protocol("kimi_continuation_unavailable"); }
			encoded.push(encodeAssistant(message, reasoning));
			continue;
		}
		encoded.push({
			role: "tool",
			tool_call_id: message.toolCallId,
			content: message.isError ? modelToolError(message) : encodeSingleText(message.content, "kimi_tool_result_text_blocks_unsupported"),
		});
	}
	return encoded;
}

function buildRequest(profile: KimiProfile, request: ModelExchangeRequest, continuation?: KimiContinuation): KimiTransportRequest {
	const body: WireRecord = {
		model: profile.modelId,
		messages: encodeMessages(request.context.systemPrompt, request.context.messages, continuation, request),
		stream: true,
		stream_options: { include_usage: true },
	};
	if (profile.modelId === KIMI_K3_MODEL_ID) body.reasoning_effort = profile.thinkingLevel;
	if (request.isolated && request.maxOutputTokens) body.max_tokens = request.maxOutputTokens;
	if (request.context.tools.length > 0) body.tools = encodeToolDefinitions(request.context.tools);
	return {
		method: "POST",
		path: "/chat/completions",
		headers: { accept: "text/event-stream", "content-type": "application/json" },
		body: JSON.stringify(body),
		signal: request.signal,
	};
}

function appendOptionalString(target: { value: string; observed: boolean }, value: unknown, code: string): void {
	if (value === undefined || value === null) return;
	if (typeof value !== "string") protocol(code);
	target.observed = true;
	target.value += value;
}

/** Usage is optional on this path: a missing or absent usage object stays unavailable, never fabricated. */
function parseUsage(raw: unknown): Usage {
	if (raw === undefined || raw === null) return UNAVAILABLE;
	if (!isRecord(raw)) protocol("kimi_usage_invalid");
	const integer = (name: string): number => {
		const value = raw[name];
		if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
			protocol(`kimi_usage_${name}_invalid`);
		}
		return value;
	};
	return {
		status: "reported",
		value: {
			input: integer("prompt_tokens"),
			output: integer("completion_tokens"),
			cacheRead: 0,
			totalTokens: integer("total_tokens"),
		},
	};
}

async function assembleSuccessfulResponse(response: KimiTransportResponse, request: ModelExchangeRequest, k3: boolean, structure: KimiStructure): Promise<{ outcome: ModelOutcome; reasoning?: string }> {
	const events = readSseEvents(rejectWireField, abortableKimiBody(response.body, request.signal));
	const identity = {} as IdentityAccumulator;
	const content = { value: "", observed: false };
	const reasoning = { value: "", observed: false };
	let usageTail = false;
	const calls = new Map<number, WireToolCallAccumulator>();
	let finishReason: string | undefined;
	let usage: Usage = UNAVAILABLE;
	let doneCount = 0;

	for await (const event of events) {
        structure.events++; structure.stage="sse";
		if (event === "[DONE]") {
			doneCount += 1; structure.done=doneCount;
			if (doneCount > 1) protocol("kimi_sse_done_duplicate");
			continue;
		}
		if (doneCount > 0) protocol("kimi_sse_data_after_done");
		if (finishReason !== undefined && !k3) protocol("kimi_sse_data_after_terminal");
		let decoded: unknown;
		try {
			structure.stage="json"; decoded = JSON.parse(event);
		} catch {
			protocol("kimi_sse_json_invalid");
		}
		structure.stage="envelope";
		if (!isRecord(decoded) || decoded.object !== "chat.completion.chunk") {
			protocol("kimi_sse_envelope_invalid");
		}
		if (decoded.usage !== undefined && decoded.usage !== null) structure.usagePresent++;
		observeIdentity(rejectWireField, identity, decoded);
		const choices = decoded.choices;
        if (k3 && finishReason !== undefined) {
            if (usageTail || !Array.isArray(choices) || choices.length !== 0 || decoded.usage == null) protocol("kimi_sse_data_after_terminal");
            const trailing = parseUsage(decoded.usage);
            if (usage.status === "reported" && JSON.stringify(usage) !== JSON.stringify(trailing)) protocol("kimi_usage_inconsistent");
            usage = trailing; structure.usageParsed=usage.status==="reported"; usageTail = true; continue;
        }
		if (!Array.isArray(choices) || choices.length !== 1 || !isRecord(choices[0])) {
			protocol("kimi_sse_choices_invalid");
		}
		const choice = choices[0];
		if (choice.index !== 0 || !isRecord(choice.delta)) protocol("kimi_sse_choice_invalid");
		const delta = choice.delta; structure.stage="delta"; structure.deltas++; observeReasoning(structure,delta);
		if (delta.role !== undefined && delta.role !== null && delta.role !== "assistant") {
			protocol("kimi_sse_role_invalid");
		}
		appendOptionalString(content, delta.content, "kimi_sse_content_invalid");
		if (typeof delta.content === "string" && delta.content && !request.signal.aborted) {
			try { request.onProgress?.({ type: "text_delta", text: delta.content }); } catch { /* A display sink cannot change the assembled outcome. */ }
		}
		if (k3) { appendOptionalString(reasoning, delta.reasoning_content, "kimi_reasoning_invalid"); structure.assembledReasoning=reasoning.observed; }
        else if (delta.reasoning_content !== undefined && delta.reasoning_content !== null) protocol("kimi_reasoning_field_unsupported");
		if (delta.tool_calls !== undefined && delta.tool_calls !== null) {
			if (!Array.isArray(delta.tool_calls)) protocol("kimi_sse_tool_calls_invalid");
			for (const rawCall of delta.tool_calls) { structure.toolFragments++; appendToolCall(rejectWireField, calls, rawCall); structure.assembledTools=calls.size; }
		}
		const rawFinish = choice.finish_reason;
		if (rawFinish !== undefined && rawFinish !== null) {
			structure.stage="terminal"; structure.finish=typeof rawFinish === "string" && ["stop", "length", "tool_calls", "content_filter"].includes(rawFinish) ? rawFinish as KimiStructure["finish"] : "invalid";
			if (typeof rawFinish !== "string" || !["stop", "length", "tool_calls", "content_filter"].includes(rawFinish)) protocol("kimi_finish_reason_unknown");
			finishReason = rawFinish;
			usage = parseUsage(decoded.usage); structure.usageParsed=usage.status==="reported";
		} else if (decoded.usage !== undefined && decoded.usage !== null) {
			protocol("kimi_usage_before_terminal");
		}
	}
	structure.stage="terminal";
	if (doneCount !== 1) protocol("kimi_sse_done_missing");
	if (finishReason === undefined) protocol("kimi_sse_terminal_missing");
	if (identity.created === undefined) protocol("kimi_created_missing");
	const responseIdentity = responseIdentityOf("kimi-code", identity);
	if (finishReason === "content_filter") {
		return { outcome: failure("provider", "kimi_content_filtered", false, responseIdentity, usage) };
	}
	structure.stage="tools"; const toolCalls = completeToolCalls(rejectWireField, calls); structure.completeTools=toolCalls.length;
	// Kimi/Kosong chat completions admits tools independently of optional reasoning.
	// Missing/null remains absent; observed strings (including empty) round-trip privately.
	if (finishReason === "tool_calls" && toolCalls.length === 0) protocol("kimi_tool_calls_missing");
	if (finishReason !== "tool_calls" && toolCalls.length > 0) protocol("kimi_partial_tool_call_not_admitted");
	if (finishReason === "stop" && (!content.observed || content.value.length === 0)) {
		protocol("kimi_final_content_missing");
	}
	const messageContent: ModelResponse["message"]["content"] = [
		...(content.observed ? [{ type: "text" as const, text: content.value }] : []),
		...toolCalls,
	];
	const stopReason = finishReason as ModelResponse["stopReason"];
	const outcome: ModelResponse = {
		kind: "response",
		message: { role: "assistant", content: messageContent, timestamp: identity.created * 1000 },
		stopReason,
		usage,
		identity: responseIdentity,
	};
	return { outcome, ...(reasoning.observed ? { reasoning: reasoning.value } : {}) };
}

/** Status-only classification: the provider error body is never parsed into detail. */
async function classifyHttpFailure(response: KimiTransportResponse, signal: AbortSignal, diagnostics = false): Promise<ModelFailure> {
    if (diagnostics && (response.status === 401 || response.status === 403)) {
        const mapped = KIMI_HTTP_FAILURE_TABLE[response.status];
        try { void Promise.resolve(response.body[Symbol.asyncIterator]().return?.()).catch(() => {}); } catch { /* Do not wait on an untrusted error body. */ }
        return failure(mapped.category, mapped.detail, false);
    }
	try {
		const bytes = await readBodyBytes(rejectWireField, abortableKimiBody(response.body, signal));
        if (diagnostics) {
            // Only recognized machine codes leave this scope; never provider text.
            try {
                const parsed = JSON.parse(new TextDecoder().decode(bytes));
                if (["insufficient_quota", "quota_exceeded"].includes(parsed?.error?.code)) return failure("rate_limit", "kimi_quota_exhausted", false);
            } catch { /* Status still evidences rate limiting, not confirmed exhaustion. */ }
        }
	} catch (error) {
		if (isAbort(error, signal)) throw error;
        if (!diagnostics) throw error;
        // A broken body cannot erase the observed HTTP status.
	}
	const mapped = KIMI_HTTP_FAILURE_TABLE[response.status as keyof typeof KIMI_HTTP_FAILURE_TABLE];
	if (mapped) return failure(mapped.category, mapped.detail, mapped.retryable);
	return failure("provider", `kimi_http_${response.status}`, response.status >= 500);
}

function diagnosticTransportFailure(error: unknown): ModelFailure {
    const e = error as { code?: unknown; cause?: { code?: unknown }; name?: unknown } | null;
    const code = e?.code ?? e?.cause?.code;
    if (["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"].includes(String(code))) {
        return failure("transport", "kimi_network_" + String(code).toLowerCase(), true);
    }
    if (e?.name === "TimeoutError") return failure("transport", "kimi_transport_timeout", true);
    return failure("unknown", "kimi_transport_unknown", false);
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
	return signal.aborted || (error instanceof DOMException && error.name === "AbortError");
}

export interface PanKimiModelAdapterOptions {
	readonly transport?: KimiTransport;
	/** Evaluation opt-in; legacy classification remains unchanged. */
	readonly diagnostics?: boolean;
	/** Opt-in metadata-only observer; failures in the sink never change protocol behavior. */
	readonly onStructure?: (value: Readonly<KimiStructure>) => void;
}

/** One canonical exchange per call. K3 state belongs to this adapter and exact session/message lineage. */
export class PanKimiModelAdapter implements ModelAdapter {
	readonly providerId = "kimi-code";
	readonly modelId: KimiProfile["modelId"];
	readonly reasoningLevel: string;
	#continuation = new KimiContinuation();
	#closed = false;
	#active = false;
	#controller?: AbortController;
	private readonly profile: KimiProfile;
	private readonly transport: KimiTransport;
	private readonly diagnostics: boolean;
	private readonly onStructure?: (value: Readonly<KimiStructure>) => void;

	constructor(profile: KimiProfile = DEFAULT_KIMI_PROFILE, options: PanKimiModelAdapterOptions = {}) {
		validateKimiProfile(profile);
		this.profile = Object.freeze({ ...profile });
		this.reasoningLevel = profile.modelId === KIMI_K3_MODEL_ID ? profile.thinkingLevel : "off";
		this.modelId = profile.modelId;
		this.diagnostics = options.diagnostics === true;
		this.onStructure = options.onStructure;
		this.transport = options.transport ?? new KimiFetchTransport();
	}

	dispose(): void { this.#closed = true; this.#controller?.abort(); this.#continuation.dispose(); }

	forkIsolated(): ModelAdapter {
		return new PanKimiModelAdapter(this.profile, {transport:this.transport});
	}

	async exchange(request: ModelExchangeRequest): Promise<ModelOutcome> {
        if (this.#closed) return failure("protocol", "kimi_adapter_disposed", false);
        if (this.#active) return failure("protocol", "kimi_exchange_busy", false);
        this.#active = true;
        this.#controller = new AbortController();
        const structure=newKimiStructure();
        try { return await this.performExchange({ ...request, signal: AbortSignal.any([request.signal, this.#controller.signal]) },structure); }
        finally { this.#active = false; this.#controller = undefined;
         try { const snapshot=structuredClone(structure); Object.freeze(snapshot.reasoning); this.onStructure?.(Object.freeze(snapshot)); } catch { /* Observation cannot alter the outcome. */ }
        }
    }

    private async performExchange(request: ModelExchangeRequest, structure: KimiStructure): Promise<ModelOutcome> {
		if (request.signal.aborted) return failure("cancelled", "kimi_exchange_cancelled", false);
		let transportRequest: KimiTransportRequest;
		let lineage: KimiRequestLineage | undefined;
		try {
			if (request.sessionId.trim().length === 0) protocol("kimi_session_id_empty");
			if (typeof request.context.systemPrompt !== "string") protocol("kimi_system_prompt_invalid");
			validateCanonicalContext(request.context.messages);
			validateAgentToolDefinitions(request.context.tools);
			// Capture the exact request lineage synchronously, before encoding or yielding to transport.
			if (this.profile.modelId === KIMI_K3_MODEL_ID) lineage = this.#continuation.capture(request);
			transportRequest = buildRequest(this.profile, request, this.profile.modelId === KIMI_K3_MODEL_ID ? this.#continuation : undefined);
		} catch (error) {
			return failure("protocol", safeCode(error), false);
		}

		structure.stage="send";
		let response: KimiTransportResponse;
		try {
			let abort!: () => void;
            const cancelled = new Promise<never>((_, reject) => {
                abort = () => reject(new DOMException("Operation aborted", "AbortError"));
                request.signal.addEventListener("abort", abort, { once: true });
                if (request.signal.aborted) abort();
            });
            try { response = await Promise.race([this.transport.send(transportRequest), cancelled]); }
            finally { request.signal.removeEventListener("abort", abort); }
		} catch (error) {
			if (isAbort(error, request.signal)) return failure("cancelled", "kimi_exchange_cancelled", false);
			if (error instanceof KimiTransportConfigurationError) {
				return failure("authentication", error.code, false);
			}
			return this.diagnostics ? diagnosticTransportFailure(error) : failure("transport", "kimi_transport_failure", true);
		}
		if (request.signal.aborted) return failure("cancelled", "kimi_exchange_cancelled", false);
		structure.stage="http";
		if (response.status < 200 || response.status >= 300) {
			try {
				return await classifyHttpFailure(response, request.signal, this.diagnostics);
			} catch (error) {
				if (isAbort(error, request.signal)) return failure("cancelled", "kimi_exchange_cancelled", false);
				return this.diagnostics ? diagnosticTransportFailure(error) : failure("transport", "kimi_transport_failure", true);
			}
		}

		try {
			const { outcome, reasoning } = await assembleSuccessfulResponse(response, request, this.profile.modelId === KIMI_K3_MODEL_ID,structure);
			structure.stage="validation";
			if (request.signal.aborted) return failure("cancelled", "kimi_exchange_cancelled", false);
			if (lineage && !this.#continuation.unchanged(lineage, request)) protocol("kimi_continuation_unavailable");
			validateModelOutcome(outcome, request.context.messages);
            if (this.#closed) return failure("protocol", "kimi_adapter_disposed", false);
            if (!request.isolated && lineage && outcome.kind === "response") this.#continuation.admit(outcome.message, lineage, reasoning);
			structure.stage="complete"; return outcome;
		} catch (error) {
			if (isAbort(error, request.signal)) return failure("cancelled", "kimi_exchange_cancelled", false);
			if (error instanceof KimiProtocolError || error instanceof CanonicalProtocolError) {
				if (this.diagnostics && safeCode(error) === "kimi_sse_done_missing") return failure("transport", "kimi_stream_incomplete", true);
                return failure("protocol", safeCode(error), false);
			}
			return this.diagnostics ? diagnosticTransportFailure(error) : failure("transport", "kimi_transport_failure", true);
		}
	}
}

export function createPanKimiAdapter(
	profile: KimiProfile = DEFAULT_KIMI_PROFILE,
	options: PanKimiModelAdapterOptions = {},
): PanKimiModelAdapter {
	return new PanKimiModelAdapter(profile, options);
}
