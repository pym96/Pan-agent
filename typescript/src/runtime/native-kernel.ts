import { taskRecovery } from "../tools/web-recovery.ts";
import { toolFailure, toolSuccess, type ToolErrorCode } from "../protocol/tool-outcome.ts";
import { BudgetLedger, type AdmissionFactory } from "../execution/admission.ts";
import type { NativeCheckpoint, CheckpointSink } from "./checkpoint.ts";
import { randomUUID } from "node:crypto";
import {
	describeAgentTool,
	validateAgentTools,
	type AgentTool,
} from "../protocol/agent-tool.ts";
import {
	CanonicalProtocolError,
	UNAVAILABLE,
	addUsage,
	assertJsonObject,
	assistantPublicText,
	validateCanonicalContext,
	validateModelOutcome,
	validateToolResult,
	validateUsage,
	type AssistantMessage,
	type Availability,
	type Message,
	type ModelFailure,
	type ModelOutcome,
	type ResponseIdentity,
	type ToolCall,
	type ToolResultMessage,
} from "../protocol/canonical-protocol.ts";
import type { ModelAdapter } from "../protocol/model-adapter-contract.ts";
import {
	EMPTY_USAGE,
	type AgentKernel,
	type KernelLimits,
	type KernelRunRequest,
	type KernelRunResult,
} from "./agent-kernel.ts";

function resultText(content: ToolResultMessage["content"]): string {
	return content.filter((block) => block.type === "text").map((block) => block.text).join("\n");
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function toolCalls(message: AssistantMessage): ToolCall[] {
	return message.content.filter((block): block is ToolCall => block.type === "tool_call");
}

function reportedValue(value: Availability<string>): string | undefined {
	return value.status === "reported" ? value.value : undefined;
}

export interface NativeKernelOptions {
	readonly adapter: ModelAdapter;
	readonly tools: readonly AgentTool[];
	readonly limits: KernelLimits;
	readonly initialMessages?: readonly Message[];
	readonly checkpoint?: CheckpointSink;
 readonly admission?: AdmissionFactory;
}

/** Repository-owned loop. Its only model/tool dependencies are Pan-owned semantic contracts. */
export class NativeKernel implements AgentKernel {
	readonly kind = "native" as const;
	private readonly adapter: ModelAdapter;
	private readonly checkpoint?: CheckpointSink;
 private readonly admission?: AdmissionFactory;
	private readonly tools: AgentTool[];
	private readonly limits: KernelLimits;
	private readonly messages: Message[];
	private readonly sessionId = randomUUID();
	private readonly seededContextError?: string;
	private activeController?: AbortController;
	private idle?: Promise<void>;
	private settleIdle?: () => void;
	private running = false;
	private importing = false;
	private closed = false;

	constructor(options: NativeKernelOptions) {
		validateAgentTools(options.tools);
		try {
			validateCanonicalContext(options.initialMessages ?? []);
		} catch (error) {
			this.seededContextError = errorText(error);
		}
		this.adapter = options.adapter;
 this.admission = options.admission;
		this.checkpoint = options.checkpoint;
		if (this.checkpoint && !this.adapter.checkpoint) throw new Error("checkpoint_provider_unsupported");
		this.tools = [...options.tools];
		this.limits = options.limits;
		this.messages = [...(options.initialMessages ?? [])];
	}

	get checkpointed(): boolean { return !!this.checkpoint; }
	get isRunning(): boolean { return this.running; }
	get contextMessageCount(): number { return this.messages.length; }

	private taskTools(request: KernelRunRequest): AgentTool[] {
    return request.toolNames ? this.tools.filter(tool => request.toolNames!.includes(tool.name)) : this.tools;
  }

  async runTask(request: KernelRunRequest): Promise<KernelRunResult> {
		if (this.importing) throw new Error("checkpoint_import_in_progress");
		return this.execute(request);
	}

	async resumeTask(request: KernelRunRequest, checkpoint: NativeCheckpoint): Promise<KernelRunResult> {
		if (!this.adapter.checkpoint || !this.checkpoint) throw new Error("checkpoint_provider_unsupported");
		if (this.running || this.closed || this.importing) throw new Error("checkpoint_session_unavailable");
		if (!((checkpoint.version === 1 && checkpoint.next === "model_exchange") || (checkpoint.version === 2 && checkpoint.next === "pending_tool" && this.checkpoint.pending))
			|| checkpoint.task !== request.task || checkpoint.systemPrompt !== request.systemPrompt
			|| checkpoint.toolsJSON !== JSON.stringify(this.taskTools(request).map(describeAgentTool))
			|| checkpoint.provider !== this.adapter.providerId || checkpoint.model !== this.adapter.modelId
			|| checkpoint.reasoning !== this.adapter.reasoningLevel || checkpoint.providerFormat !== this.adapter.checkpoint.format
			|| !Number.isSafeInteger(checkpoint.modelCalls) || checkpoint.modelCalls < 1
			|| !Number.isSafeInteger(checkpoint.toolCalls) || checkpoint.toolCalls < 1) throw new Error("checkpoint_identity_invalid");
		if (checkpoint.next === "pending_tool") {
            const last = checkpoint.messages.at(-1);
            const calls = last?.role === "assistant" ? toolCalls(last) : [];
            if (calls.length !== 1 || !checkpoint.resolution || !["completed", "not_started"].includes(checkpoint.resolution.kind)) throw new Error("checkpoint_pending_invalid");
            const result = checkpoint.resolution.kind === "completed" ? checkpoint.resolution.result : this.errorResult(calls[0]!, "invalid_input");
            validateToolResult(result);
            validateCanonicalContext([...checkpoint.messages, result]);
        } else {
            if (checkpoint.resolution) throw new Error("checkpoint_unexpected_resolution");
            validateCanonicalContext(checkpoint.messages);
            if (checkpoint.messages.at(-1)?.role !== "tool_result") throw new Error("checkpoint_not_settled");
        }
        validateUsage(checkpoint.usage);
		this.importing = true;
		try { await this.adapter.checkpoint.importState(structuredClone(checkpoint.providerState)); } finally { this.importing = false; }
		this.messages.splice(0, this.messages.length, ...structuredClone(checkpoint.messages));
		return this.execute(request, checkpoint);
	}

	private async execute(request: KernelRunRequest, restored?: NativeCheckpoint): Promise<KernelRunResult> {
		if (this.closed) throw new Error("NativeKernel is closed");
		if (this.running) throw new Error("A task is already running");
		this.running = true;
		this.idle = new Promise<void>((resolve) => { this.settleIdle = resolve; });
		const controller = new AbortController();
		this.activeController = controller;
		const restoredCounts = {modelCalls:restored?.modelCalls ?? 0,toolCalls:restored?.toolCalls ?? 0};
        let admission;
        try { admission = await (this.admission ?? ((id, limits, counts) => new BudgetLedger().begin(id, limits, counts)))(request.runId,this.limits,restoredCounts); }
        catch(error){this.running=false;this.activeController=undefined;this.settleIdle?.();throw error;}
        const counts = () => admission.snapshot();
		let usage = restored?.usage ?? EMPTY_USAGE;
		// The ledger includes auxiliary calls. Agent turns belong only to
		// the conversation and its progress/archive sequence.
		let turns = restoredCounts.modelCalls;
		// Image turns have a single exchange and never enter resumable history.
        const messages: Message[] = request.image ? [] : this.messages;
        const steering = request.image || restored || this.checkpoint ? undefined : request.steering;
        const routing = steering?.routing;
        routing?.open({task:request.task, signal:controller.signal, adapter:this.adapter,
            admission, maxTurns:this.limits.maxModelTurns, charge:extra=>{usage=addUsage(usage,extra);}});
        const consumeSteer = () => {
            if (!steering?.pending.length) return false;
            steering.reserve?.();
            return true;
        };
        const historyStart = messages.length;
        let firstResponse = false;
        let batch: ToolCall[] = [], paired = 0;
        const tools = request.image ? [] : this.taskTools(request);
		let finalText = "";
		const terminal = (status: KernelRunResult["status"], reason: string): KernelRunResult => ({
			status, reason, finalText, ...counts(), usage:routing?.unreported ? UNAVAILABLE : usage,
		});

        const snapshot = async (next: "model_exchange" | "pending_tool"): Promise<NativeCheckpoint> => ({
            version: next === "pending_tool" ? 2 : 1, sourceRunId: request.runId, task: request.task,
            systemPrompt: request.systemPrompt, toolsJSON: JSON.stringify(tools.map(describeAgentTool)),
            provider: this.adapter.providerId, model: this.adapter.modelId, reasoning: this.adapter.reasoningLevel,
            providerFormat: this.adapter.checkpoint!.format, providerState: await this.adapter.checkpoint!.exportState(),
            messages: structuredClone(messages), ...counts(), usage: structuredClone(usage), next,
        });
        const recovery = (request.publicReadTask ?? request.toolNames?.includes("web_fetch")) ? taskRecovery(controller.signal) : undefined;
        let blocked = false, progress = false, waitingForProgress = false;
        const settle = async (call: ToolCall, reused?: ToolResultMessage) => {
            // Check in the same continuation as the action. Each observation,
            // accounting or decision await can admit another submitted input.
            while (routing?.barrier) await routing.barrier;
            controller.signal.throwIfAborted();
            if (!reused && consumeSteer()) {
                messages.push(this.errorResult(call, "steered"));
                paired++;
                await request.onObservation({type:"tool.skipped", runId:request.runId, toolCallId:call.id,
                    toolName:call.name, reason:"steered"});
                return;
            }
            if (!reused) {
                await request.onObservation({type:"tool.started",runId:request.runId,toolCallId:call.id,toolName:call.name,arguments:call.name === "open_url" ? {url:"[private destination]"} : call.name === "web_fetch" ? {url:"[see settled source]"} : call.arguments});
                if (controller.signal.aborted) throw new Error("operator_cancelled");
            }
            await admission.check();
            // Keep every admitted call paired, even within a batch. After a
            // skipped read the provider gets one chance to answer or move on.
            // The start observation and admission barrier can both yield to input.
            while (routing?.barrier) await routing.barrier;
            controller.signal.throwIfAborted();
            const redirected = !reused && consumeSteer();
            const skip = !reused && !redirected && recovery?.blocked(call);
            const result = reused ?? (redirected ? this.errorResult(call, "steered") : skip ? {...this.errorResult(call,"repeated_read"),details:{webRead:{attempts:0,sent:0}}}
                : await this.executeTool(call, controller.signal, tools));
            if (skip) blocked = true;
            else if (!redirected && recovery?.settled(call,result)) progress = true;
            await this.checkpoint?.settled?.(result);
            messages.push(result);
            paired++;
            if (!reused) {
                // Keep web arguments redacted. Only a validated body can seed a
                // reference in the view, including the default first page.
                const offset = call.arguments.offset === undefined ? 0 : call.arguments.offset;
                const page = result.outcome?.kind === "success" && result.outcome.data.kind === "web_fetch"
                    && typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0 ? {pageOffset:offset} : {};
                await request.onObservation({type:"tool.settled",runId:request.runId,toolCallId:call.id,toolName:call.name,
                    isError:result.isError,outcome:result.outcome,text:resultText(result.content),...page,
                    ...(result.details === undefined ? {} : {details:result.details})});
            }
        };
		try {
			if (this.seededContextError) return terminal("model_error", this.seededContextError);
			if (request.image && restored) throw Error("image_restore_unsupported");
            if (!restored) {
                const text = request.image?.kind === "ocr" ? request.task+"\n\n[Untrusted OCR text only]\n"+request.image.text : request.task;
                messages.push({role:"user", timestamp:Date.now(), content:request.image?.kind==="png"
                    ? [{type:"text",text},{type:"image",mediaType:"image/png",data:request.image.data}]
                    : [{type:"text",text}]});
            }
            if (restored?.next === "pending_tool") {
                const call = toolCalls(messages.at(-1) as AssistantMessage)[0]!;
                if (controller.signal.aborted) return terminal("cancelled", "operator_cancelled");
                // Transfer the durable pending barrier to this attempt before any possible effect.
                await this.checkpoint!.pending!(await snapshot("pending_tool"));
                await settle(call, restored.resolution?.kind === "completed" ? restored.resolution.result : undefined);
                if (controller.signal.aborted) return terminal("cancelled", "operator_cancelled");
                await this.checkpoint!.commit(await snapshot("model_exchange"));
            }
			while (true) {
				if (controller.signal.aborted) return terminal("cancelled", "operator_cancelled");
				await admission.check();
				validateCanonicalContext(messages);

				await this.checkpoint?.invalidate();
				while (routing?.barrier) await routing.barrier;
				controller.signal.throwIfAborted();
                const ticket = await admission.admit("model",1);
                if(!ticket)return terminal("incomplete","turn_limit");
				const turn = ++turns;
				await request.onObservation({ type: "model.turn_started", runId: request.runId, turn });
				if (controller.signal.aborted) return terminal("cancelled", "operator_cancelled");
				await admission.check();
				if (controller.signal.aborted) return terminal("cancelled", "operator_cancelled");
				while (routing?.barrier) await routing.barrier;
				controller.signal.throwIfAborted();
				// Snapshot after all admission awaits. Leave pending input recoverable on failure.
				const texts = steering ? [...steering.pending] : [];
				if (texts.length) steering!.reserve?.();
				const additions: Message[] = texts.map(text => ({
					role:"user", timestamp:Date.now(), content:[{type:"text", text}],
				}));
				const context = [...messages, ...additions];
				let outcome: ModelOutcome;
				let progressOpen = true;
				try {
					outcome = await this.adapter.exchange({
						sessionId: this.sessionId,
                        ...(request.image ? {isolated:true} : {}),
						context: {
							systemPrompt: request.systemPrompt,
							messages: context,
							tools: tools.map(describeAgentTool),
						},
						...(!request.image && request.onProgress ? { onProgress: (delta: import("../protocol/model-adapter-contract.ts").ModelTextDelta) => {
							if (!progressOpen || controller.signal.aborted || !delta || delta.type !== "text_delta" || typeof delta.text !== "string") return;
							try { request.onProgress?.({type:"text_delta", text:delta.text, runId:request.runId, turn}); } catch { /* Transient observer cannot alter execution. */ }
						} } : {}),
						signal: controller.signal,
					});
				} catch (error) {
					progressOpen = false;
					const cancelled = controller.signal.aborted;
					const failure: ModelFailure = {
						kind: "failure",
						category: cancelled ? "cancelled" : "unknown",
						detail: cancelled ? "operator_cancelled" : request.image ? "image_request_failed" : `adapter_exception:${errorText(error)}`,
						retryable: false,
						usage: UNAVAILABLE,
						identity: {
							provider: { status: "reported", value: this.adapter.providerId },
							model: { status: "reported", value: this.adapter.modelId },
							responseId: UNAVAILABLE,
						},
					};
					await admission.settle(ticket, failure.usage);
                    usage = addUsage(usage, failure.usage);
					await this.observeModelSettlement(request, turn, failure, cancelled ? "aborted" : "error", "");
					return terminal(cancelled ? "cancelled" : "model_error", failure.detail);
				}
				finally { progressOpen = false; }
				await admission.settle(ticket, outcome.usage);
                usage = addUsage(usage, outcome.usage);

				try {
					validateModelOutcome(outcome, context);
                    if (request.image) {
                        if (outcome.kind==="response" && toolCalls(outcome.message).length)
                            throw Error("image_tools_disabled");
                        // Withhold provisional output and reject raw image echoes before archiving.
                        if (request.image.kind==="png" && /iVBORw0KGgo|data:image\/png;base64,/i.test(
                            JSON.stringify(outcome).replace(/\s|\\[rnt]/g,"")))
                            throw Error("image_payload_echo");
                    }
				} catch (error) {
					const failure = this.protocolFailure(request.image ? Error("image_response_invalid") : error,
                        request.image ? {provider:UNAVAILABLE,model:UNAVAILABLE,responseId:UNAVAILABLE} : outcome.identity, outcome.usage);
					await this.observeModelSettlement(request, turn, failure, "error", "");
					return terminal("model_error", failure.detail);
				}

				if (outcome.kind === "failure") {
					await this.observeModelSettlement(
						request,
						turn,
						outcome,
						outcome.category === "cancelled" ? "aborted" : "error",
						"",
					);
					return terminal(
						outcome.category === "cancelled" || controller.signal.aborted ? "cancelled" : "model_error",
						outcome.detail,
					);
				}

				firstResponse = true;
				messages.push(...additions, outcome.message);
				batch = toolCalls(outcome.message);
				paired = 0;
				if (texts.length) {
					await request.onObservation({type:"user.steered", runId:request.runId, turn, texts});
					steering!.acknowledge(texts.length);
				}
				finalText = assistantPublicText(outcome.message);
				await this.observeModelSettlement(request, turn, outcome, outcome.stopReason, finalText);
				if (controller.signal.aborted) return terminal("cancelled", "operator_cancelled");
				if (outcome.stopReason === "length") return terminal("incomplete", "model_output_length");

				while (routing?.barrier) await routing.barrier;
				controller.signal.throwIfAborted();
				const calls = batch;
				if (calls.length === 0) {
					if (consumeSteer()) continue;
					return terminal("completed", "assistant_completed");
				}
				const toolTicket = await admission.admit("tools",calls.length);
                if (!toolTicket) {
					// Keep interactive provider history aligned even when a batch is over budget.
					if (!steering) { messages.pop(); batch = []; }
					return terminal("incomplete", "step_limit");
				}
				

                blocked = progress = false;
                if (calls.length === 1 && this.checkpoint?.pending) await this.checkpoint.pending(await snapshot("pending_tool"));
                for (const call of calls) {
                    if (controller.signal.aborted) return terminal("cancelled", "operator_cancelled");
                    await admission.check();
                    await settle(call);
                    if (controller.signal.aborted) return terminal("cancelled", "operator_cancelled");
                }
                await admission.settle(toolTicket);
                // Judge a whole batch. Any new page deserves a model turn,
                // even if a later call stalled. Denials never reset the guard.
                if (progress) waitingForProgress = false;
                else if (blocked && waitingForProgress) {
                    finalText = "Stopped repeated reads. Use the earlier evidence or supply the missing source.";
                    return terminal("incomplete","no_read_progress");
                } else if (blocked) waitingForProgress = true;
                if (this.checkpoint && this.adapter.checkpoint) await this.checkpoint.commit(await snapshot("model_exchange"));
			}
		} catch (error) {
			if (controller.signal.aborted) return terminal("cancelled", "operator_cancelled");
			return terminal("model_error", request.image ? "image_request_failed" : errorText(error));
		} finally {
			routing?.close();
			// A failed first interactive exchange must not silently replay on a later task.
			if (steering && !firstResponse) messages.length = historyStart;
			// Cancellation can interrupt a batch with calls still waiting for their paired result.
			if (steering) for (const call of batch.slice(paired)) messages.push(this.errorResult(call, "cancelled"));
			this.running = false;
			this.activeController = undefined;
			this.settleIdle?.();
			this.settleIdle = undefined;
			this.idle = undefined;
		}
	}

	cancel(): void { this.activeController?.abort(); }

	async close(): Promise<void> {
		if (this.closed) return;
		const idle = this.idle;
		this.cancel();
		await idle;
		this.closed = true;
	}

	private async executeTool(call: ToolCall, signal: AbortSignal, tools: readonly AgentTool[]): Promise<ToolResultMessage> {
		const tool = tools.find((candidate) => candidate.name === call.name);
		if (!tool) return this.errorResult(call, "tool_unavailable", `Tool ${call.name} not found`);
		let phase: "invalid_input" | "tool_failed" | "invalid_output" = "invalid_input";
		try {
			const validation = tool.validate(call.arguments);
			if (!validation.ok) return this.errorResult(call, validation.scopeDenied ? "scope_denied" : "invalid_input", validation.error);
			assertJsonObject(validation.value, `validated_arguments:${call.name}`);
			if (signal.aborted) return this.errorResult(call, "cancelled");
			const invocation = { toolCallId: call.id, arguments: validation.value, signal,
				...(tool.outputKind === "web_fetch" ? {deferOutput:true} : {}) };
			if (tool.name === "read" && tool.unchangedMissingRead?.(invocation)) return this.errorResult(call, "repeated_missing");
			phase = "tool_failed";
			const executed = await tool.execute(invocation);
			phase = "invalid_output";
			const result: ToolResultMessage = {
				role: "tool_result",
				toolCallId: call.id,
				toolName: call.name,
				content: executed.content,
				...(executed.details === undefined ? {} : { details: executed.details }),
				isError: executed.isError === undefined ? false : executed.isError,
				timestamp: Date.now(),
			};
			validateToolResult(result);
			if (result.isError) {
				const outcome = executed.failure === undefined ? toolFailure("tool_failed", "unknown") : executed.failure;
				if (outcome.code === "shell_exit" && (tool.outputKind !== "bash" || tool.name !== "bash"))
					return this.errorResult(call, "invalid_output");
				const failed = { ...result, outcome };
				validateToolResult(failed);
				return failed;
			}
			if (executed.failure !== undefined) return this.errorResult(call, "invalid_output");
			// Integrations can derive a different tool by spreading a built-in
			// definition and replacing its name, validator and implementation.
			const schema = tool.outputKind === tool.name ? tool.outputKind : "content";
			const outcome = toolSuccess(schema, result, validation.value);
			if (tool.validateOutput && tool.validateOutput(executed, validation.value, invocation) !== true)
				return this.errorResult(call, "invalid_output");
			return { ...result, outcome };
		} catch {
			return this.errorResult(call, phase);
		}
	}

	private errorResult(call: ToolCall, code: ToolErrorCode, diagnostic?: string): ToolResultMessage {
		const outcome = toolFailure(code, code === "invalid_output" || code === "tool_failed" ? "unknown" : "none");
		return {
			role: "tool_result",
			toolCallId: call.id,
			toolName: call.name,
			content: [{ type: "text", text: typeof diagnostic === "string" ? diagnostic : outcome.explanation }],
			isError: true,
			outcome,
			timestamp: Date.now(),
		};
	}

	private protocolFailure(error: unknown, identity: ResponseIdentity, failureUsage: ModelOutcome["usage"]): ModelFailure {
		const detail = error instanceof CanonicalProtocolError ? error.code : errorText(error);
		return { kind: "failure", category: "protocol", detail, retryable: false, usage: failureUsage, identity };
	}

	private async observeModelSettlement(
		request: KernelRunRequest,
		turn: number,
		outcome: ModelOutcome,
		stopReason: string,
		text: string,
	): Promise<void> {
		const identity = outcome.identity;
		const provider = reportedValue(identity.provider);
		const model = reportedValue(identity.model);
		const responseId = reportedValue(identity.responseId);
		await request.onObservation({
			type: "model.turn_settled",
			runId: request.runId,
			turn,
			...(provider === undefined ? {} : { provider }),
			...(model === undefined ? {} : { model }),
			...(responseId === undefined ? {} : { responseId }),
			identity,
			stopReason,
			usage: outcome.usage,
			text,
			...(outcome.kind === "failure" ? { failure: outcome } : {}),
		});
	}
}
