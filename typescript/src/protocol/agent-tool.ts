import { assertJsonObject, assertJsonValue, CanonicalProtocolError, type JsonObject, type JsonValue, type ToolOutcome, type ToolOutputKind } from "./canonical-protocol.ts";

export interface AgentToolDefinition {
	readonly name: string;
	readonly description: string;
	readonly parameters: JsonObject;
}

export type ToolValidation<TArguments extends JsonObject> =
	| { readonly ok: true; readonly value: TArguments }
	| { readonly ok: false; readonly error: string; readonly scopeDenied?: boolean };

export interface AgentToolInvocation<TArguments extends JsonObject> {
	readonly toolCallId: string;
	readonly arguments: TArguments;
	readonly signal: AbortSignal;
	/** Native callers validate the final, possibly wrapped output before recording progress. */
	readonly deferOutput?: boolean;
	/** Session-only authority for literal document comparisons. */
	readonly allowedSources?: ReadonlySet<string>;
}

export interface AgentToolExecutionResult<TDetails extends JsonValue | undefined = JsonValue | undefined> {
	readonly content: readonly (
		| { readonly type: "text"; readonly text: string }
		| { readonly type: "image"; readonly data: string; readonly mediaType: string }
	)[];
	readonly isError?: boolean;
	readonly failure?: Extract<ToolOutcome, {kind: "failure"}>;
	readonly details?: TDetails;
}

/** Validation is explicit and completes before NativeKernel may invoke execute. */
export interface AgentTool<
	TArguments extends JsonObject = JsonObject,
	TDetails extends JsonValue | undefined = JsonValue | undefined,
> extends AgentToolDefinition {
	readonly outputKind?: ToolOutputKind;
	validateOutput?(result: AgentToolExecutionResult<TDetails>, args: TArguments, invocation: AgentToolInvocation<TArguments>): boolean;
	/** A read producer can recheck its own negative observation without reading contents. */
	unchangedMissingRead?(invocation: AgentToolInvocation<TArguments>): boolean;
	validate(argumentsValue: JsonObject): ToolValidation<TArguments>;
	execute(invocation: AgentToolInvocation<TArguments>): Promise<AgentToolExecutionResult<TDetails>>;
}

export function validateAgentTools(tools: readonly AgentTool[]): void {
	validateAgentToolDefinitions(tools);
	for (const tool of tools) {
		if (typeof tool.validate !== "function") throw new CanonicalProtocolError(`tool_validator_missing:${tool.name}`);
		if (typeof tool.execute !== "function") throw new CanonicalProtocolError(`tool_execute_missing:${tool.name}`);
	}
}

export function validateAgentToolDefinitions(tools: readonly AgentToolDefinition[]): void {
	const names = new Set<string>();
	for (const tool of tools) {
		if (typeof tool.name !== "string" || tool.name.trim().length === 0) {
			throw new CanonicalProtocolError("tool_name_empty");
		}
		if (names.has(tool.name)) throw new CanonicalProtocolError(`duplicate_tool_name:${tool.name}`);
		names.add(tool.name);
		if (typeof tool.description !== "string") throw new CanonicalProtocolError(`tool_description_invalid:${tool.name}`);
		assertJsonObject(tool.parameters, `tool_schema:${tool.name}`);
	}
}

export function describeAgentTool(tool: AgentTool): AgentToolDefinition {
	assertJsonValue(tool.parameters, `tool_schema:${tool.name}`);
	return { name: tool.name, description: tool.description, parameters: tool.parameters };
}
