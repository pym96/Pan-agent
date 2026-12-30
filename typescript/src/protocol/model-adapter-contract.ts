import type { AgentToolDefinition } from "./agent-tool.ts";
import type { Message, ModelOutcome } from "./canonical-protocol.ts";

export interface ModelContext {
	readonly systemPrompt: string;
	readonly messages: readonly Message[];
	readonly tools: readonly AgentToolDefinition[];
}

/** Provisional public text only; never a completed message or executable action. */
export interface ModelTextDelta { readonly type: "text_delta"; readonly text: string }
export type ModelProgressSink = (delta: ModelTextDelta) => void;

export interface ModelExchangeRequest {
    /** One independent exchange. Do not retain or consult conversation state. */
    readonly isolated?: true;
    readonly maxOutputTokens?: number;
	readonly onProgress?: ModelProgressSink;
	readonly sessionId: string;
	readonly context: ModelContext;
	readonly signal: AbortSignal;
}

/**
 * The sole model seam used by NativeKernel.
 *
 * An Adapter accepts semantic Context and returns one fully assembled semantic
 * outcome. Authentication, HTTP, streaming assembly, and Provider envelopes
 * stay inside concrete adapters and never cross this interface.
 */
export interface ModelAdapter {
	readonly providerId: string;
	readonly modelId: string;
	readonly reasoningLevel: string;
	/** Absent means unsupported. Private state never belongs in public observations. */
	readonly checkpoint?: {
		readonly format: string;
		exportState(): Promise<unknown>;
		importState(state: unknown): Promise<void>;
	};
	/** Independent adapter with the same deployment and transport, no shared continuation. */
    forkIsolated?(): ModelAdapter;
	exchange(request: ModelExchangeRequest): Promise<ModelOutcome>;
}
