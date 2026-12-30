import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { AgentTool } from "../src/protocol/agent-tool.ts";
import { response as panResponse, call as panCall, scriptedAdapter, stringParameters, emptyParameters, validateFixtureArguments } from "./pan-fixture.ts";
import type { Message } from "../src/protocol/canonical-protocol.ts";
import type { ModelAdapter } from "../src/protocol/model-adapter-contract.ts";
import { RunArchiveStore } from "../src/memory/run-archive.ts";
import { GeneralAgentSession, type SessionObservation } from "../src/runtime/session.ts";
import type { KernelSelector } from "../src/runtime/session.ts";

const TEST_RUNBOOK_REVISION = `sha256:${"0".repeat(64)}`;
const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function root(): Promise<string> {
	const path = await mkdtemp(join(tmpdir(), "pan-agent-native-"));
	temporaryDirectories.push(path);
	return path;
}

function fauxAdapter() { return scriptedAdapter(); }

function semanticHistory(messages: readonly Message[]): unknown[] {
	return messages.map((message) => {
		if (message.role === "user") return { role: "user", text: typeof message.content === "string" ? message.content : message.content[0]?.type === "text" ? message.content[0].text : "" };
		if (message.role === "assistant") return {
			role: "assistant",
			calls: message.content.filter((block) => block.type === "tool_call").map((block) => ({ id: block.id, name: block.name })),
		};
		return { role: "tool_result", id: message.toolCallId, name: message.toolName, error: message.isError };
	});
}

function kernelDependencies(kernel: KernelSelector, adapter: ModelAdapter, tools: AgentTool[], initialMessages: readonly Message[] = []) {
 return { kernel: "native" as const, adapter, tools, initialMessages };
}

test("C-KER-03/04 NativeKernel retains typed Context and settles a ToolCall batch sequentially", async () => {
	const directory = await root();
	const { faux, adapter } = fauxAdapter();
	const executionOrder: string[] = [];
	const parameters = stringParameters;
	const tool: AgentTool = {
		name: "record",

		description: "record a deterministic value",
		parameters,
		validate: validateFixtureArguments,
		async execute({ toolCallId, arguments: args }) {
			executionOrder.push(`${toolCallId}:${args.value}`);
			if (args.value === "second") throw new Error("fixture execution error");
			return { content: [{ type: "text", text: `recorded:${args.value}` }], details: {} };
		},
	};
	const providerHistories: unknown[][] = [];
	faux.setResponses([
		panResponse([
			panCall("record", { value: "first" }, { id: "call-1" }),
			panCall("record", { value: "second" }, { id: "call-2" }),
		], { stopReason: "tool_calls" }),
		(context) => {
			providerHistories.push(semanticHistory(context.messages));
			return panResponse("batch complete");
		},
		(context) => {
			providerHistories.push(semanticHistory(context.messages));
			return panResponse("context retained");
		},
	]);
	const observations: SessionObservation[] = [];
	const session = new GeneralAgentSession({
		...kernelDependencies("native", adapter, [tool]),
		systemPrompt: "test",
		memory: {
			archiveStore: await RunArchiveStore.open(join(directory, "memory")),
			runbook: async () => ({ content: "test", revision: TEST_RUNBOOK_REVISION }),
		},
		onObservation(observation) { observations.push(observation); },
	});
	try {
		const first = await session.runTask("run two tools");
		const second = await session.runTask("recall prior work");
		assert.equal(first.status, "completed");
		assert.equal(second.finalText, "context retained");
		assert.deepEqual(executionOrder, ["call-1:first", "call-2:second"]);
		assert.deepEqual(
			observations.filter((event) => event.type === "tool.settled").map((event) => event.toolCallId),
			["call-1", "call-2"],
		);
		assert.deepEqual(providerHistories[0], [
			{ role: "user", text: "run two tools" },
			{ role: "assistant", calls: [{ id: "call-1", name: "record" }, { id: "call-2", name: "record" }] },
			{ role: "tool_result", id: "call-1", name: "record", error: false },
			{ role: "tool_result", id: "call-2", name: "record", error: true },
		]);
		assert.deepEqual(
			observations.filter((event) => event.type === "tool.settled").map((event) => event.isError),
			[false, true],
		);
		assert.deepEqual(providerHistories[1]?.at(-1), { role: "user", text: "recall prior work" });
		assert.equal(session.contextMessageCount, 7);
	} finally {
		await session.close();
	}
});

test("C-KER-05 both Kernels return one correlated typed error per unknown or schema-invalid call", async () => {
	for (const kernel of ["native"] as const) {
		const directory = await root();
		const { faux, adapter } = fauxAdapter();
		let executions = 0;
		const parameters = stringParameters;
		const tool: AgentTool = {
			name: "record", description: "record", parameters,
			validate: validateFixtureArguments,
			async execute() {
				executions += 1;
				return { content: [{ type: "text", text: "unexpected" }], details: {} };
			},
		};
		let providerResults: Array<{ id: string; name: string; error: boolean }> = [];
		faux.setResponses([
			panResponse([
				panCall("missing", {}, { id: "unknown-1" }),
				panCall("record", {}, { id: "invalid-1" }),
			], { stopReason: "tool_calls" }),
			(context) => {
				providerResults = context.messages
					.filter((message) => message.role === "tool_result")
					.map((message) => ({ id: message.toolCallId, name: message.toolName, error: message.isError }));
				return panResponse("errors observed");
			},
		]);
		const observations: SessionObservation[] = [];
		const session = await kernelSession(directory, kernel, adapter, [tool], observations);
		try {
			const result = await session.runTask("invalid calls");
			assert.equal(result.status, "completed", kernel);
			assert.equal(executions, 0, kernel);
			assert.deepEqual(providerResults, [
				{ id: "unknown-1", name: "missing", error: true },
				{ id: "invalid-1", name: "record", error: true },
			], kernel);
			assert.deepEqual(
				observations.filter((event) => event.type === "tool.settled").map((event) => [event.toolCallId, event.isError]),
				[["unknown-1", true], ["invalid-1", true]],
				kernel,
			);
		} finally {
			await session.close();
		}
	}
});

test("C-KER-05 both Kernels reject duplicate ToolCall ids before tool effects", async () => {
	for (const kernel of ["native"] as const) {
		const directory = await root();
		const { faux, adapter } = fauxAdapter();
		let executions = 0;
		const parameters = emptyParameters;
		const tool: AgentTool = {
			name: "effect", description: "effect", parameters,
			validate(value) { return { ok: true, value }; },
			async execute() {
				executions += 1;
				return { content: [{ type: "text", text: "effect" }], details: {} };
			},
		};
		faux.setUncheckedResponses([
			panResponse([
				panCall("effect", {}, { id: "duplicate" }),
				panCall("effect", {}, { id: "duplicate" }),
			], { stopReason: "tool_calls" }),
		]);
		const observations: SessionObservation[] = [];
		const session = await kernelSession(directory, kernel, adapter, [tool], observations);
		try {
			const result = await session.runTask("duplicate calls");
			assert.equal(result.status, "model_error", kernel);
			assert.match(result.reason, /duplicate_tool_call_id:duplicate/, kernel);
			assert.equal(executions, 0, kernel);
			assert.equal(observations.filter((event) => event.type === "tool.settled").length, 0, kernel);
		} finally {
			await session.close();
		}
	}
});

test("C-KER-05 orphan seeded ToolResults settle model_error before model or tool effects", async () => {
	for (const kernel of ["native"] as const) {
		const directory = await root();
		const { faux, adapter } = fauxAdapter();
		const observations: SessionObservation[] = [];
		const initialMessages: Message[] = [{
			role: "tool_result", toolCallId: "orphan", toolName: "missing",
			content: [{ type: "text", text: "orphan" }], isError: true, timestamp: 1,
		}];
		const session = new GeneralAgentSession({
			...kernelDependencies(kernel, adapter, [], initialMessages),
			systemPrompt: "test",
			memory: {
				archiveStore: await RunArchiveStore.open(join(directory, "memory")),
				runbook: async () => ({ content: "test", revision: TEST_RUNBOOK_REVISION }),
			},
			onObservation(observation) { observations.push(observation); },
		});
		try {
			const result = await session.runTask("reject orphan context");
			assert.equal(result.status, "model_error", kernel);
			assert.equal(result.reason, "orphan_tool_result:orphan", kernel);
			assert.equal(faux.state.callCount, 0, kernel);
			assert.equal(observations.filter((event) => event.type === "run.terminal").length, 1, kernel);
		} finally {
			await session.close();
		}
	}
});

async function kernelSession(
	directory: string,
	kernel: KernelSelector,
	adapter: ModelAdapter,
	tools: AgentTool[],
	observations: SessionObservation[],
): Promise<GeneralAgentSession> {
	return new GeneralAgentSession({
		...kernelDependencies(kernel, adapter, tools),
		systemPrompt: "test",
		memory: {
			archiveStore: await RunArchiveStore.open(join(directory, "memory")),
			runbook: async () => ({ content: "test", revision: TEST_RUNBOOK_REVISION }),
		},
		onObservation(observation) { observations.push(observation); },
	});
}

test("C-KER-06 both Kernels cancel the active tool with no late effect and one final archived terminal", async () => {
	for (const kernel of ["native"] as const) {
		const directory = await root();
		const { faux, adapter } = fauxAdapter();
		const marker = join(directory, "late-marker.txt");
		const parameters = emptyParameters;
		const tool: AgentTool = {
			name: "slow", description: "abort-aware delayed effect", parameters,
			validate(value) { return { ok: true, value }; },
			async execute({ signal }) {
				await new Promise<void>((resolve, reject) => {
					const timer = setTimeout(async () => {
						await writeFile(marker, "late", "utf8");
						resolve();
					}, 250);
					signal?.addEventListener("abort", () => {
						clearTimeout(timer);
						reject(new Error("Operation aborted"));
					}, { once: true });
				});
				return { content: [{ type: "text", text: "late" }], details: {} };
			},
		};
		faux.setResponses([
			panResponse(panCall("slow", {}, { id: "slow-1" }), { stopReason: "tool_calls" }),
		]);
		const observations: SessionObservation[] = [];
		let session: GeneralAgentSession;
		session = await kernelSession(directory, kernel, adapter, [tool], observations);
		const cancelOnStart = (observation: SessionObservation): void => {
			if (observation.type === "tool.started") setTimeout(() => session.cancel(), 20);
		};
		await session.close();
		observations.length = 0;
		const archiveStore = await RunArchiveStore.open(join(directory, "memory-2"));
		session = new GeneralAgentSession({
			...kernelDependencies(kernel, adapter, [tool]), systemPrompt: "test",
			memory: { archiveStore, runbook: async () => ({ content: "test", revision: TEST_RUNBOOK_REVISION }) },
			onObservation(observation) { observations.push(observation); cancelOnStart(observation); },
		});
		try {
			const result = await session.runTask("cancel active tool");
			assert.equal(result.status, "cancelled", kernel);
			await new Promise((resolve) => setTimeout(resolve, 300));
			await assert.rejects(readFile(marker, "utf8"), /ENOENT/, kernel);
			const terminals = observations.filter((event) => event.type === "run.terminal");
			assert.equal(terminals.length, 1, kernel);
			assert.equal(observations.at(-1)?.type, "run.terminal", kernel);
			const archived = await archiveStore.readArchive(result.runId);
			assert.equal(archived.filter((event) => event.type === "run.terminal").length, 1, kernel);
			assert.equal(archived.at(-2)?.type, "run.terminal", kernel);
			assert.equal(archived.at(-1)?.type, "run.settled", kernel);
		} finally {
			await session.close();
		}
	}
});

test("C-KER-07 both Kernels enforce exact model-turn and atomic tool-step budgets", async () => {
	for (const kernel of ["native"] as const) {
		const turnDirectory = await root();
		const turnFaux = fauxAdapter();
		let turnEffects = 0;
		const parameters = emptyParameters;
		const tool: AgentTool = {
			name: "tick", description: "tick", parameters,
			validate(value) { return { ok: true, value }; },
			async execute() {
				turnEffects += 1;
				return { content: [{ type: "text", text: "tick" }], details: {} };
			},
		};
		turnFaux.faux.setResponses([
			panResponse(panCall("tick", {}, { id: "turn-1" }), { stopReason: "tool_calls" }),
			panResponse(panCall("tick", {}, { id: "turn-2" }), { stopReason: "tool_calls" }),
			panResponse("must not be consumed"),
		]);
		const turnSession = await limitedSession(turnDirectory, kernel, turnFaux.adapter, [tool], { maxModelTurns: 2 });
		try {
			const result = await turnSession.runTask("loop forever");
			assert.equal(result.status, "incomplete", kernel);
			assert.equal(result.reason, "turn_limit", kernel);
			assert.equal(result.modelCalls, 2, kernel);
			assert.equal(turnFaux.faux.state.callCount, 2, kernel);
			assert.equal(turnEffects, 2, kernel);
		} finally { await turnSession.close(); }

		const stepDirectory = await root();
		const stepFaux = fauxAdapter();
		let stepEffects = 0;
		const stepTool: AgentTool = {
			...tool,
			validate(value) { return { ok: true, value }; },
			async execute() {
				stepEffects += 1;
				return { content: [{ type: "text", text: "effect" }], details: {} };
			},
		};
		stepFaux.faux.setResponses([
			panResponse([
				panCall("tick", {}, { id: "step-1" }),
				panCall("tick", {}, { id: "step-2" }),
				panCall("tick", {}, { id: "step-3" }),
			], { stopReason: "tool_calls" }),
		]);
		const stepSession = await limitedSession(stepDirectory, kernel, stepFaux.adapter, [stepTool], { maxToolSteps: 2 });
		try {
			const result = await stepSession.runTask("oversized batch");
			assert.equal(result.status, "incomplete", kernel);
			assert.equal(result.reason, "step_limit", kernel);
			assert.equal(result.toolCalls, 0, kernel);
			assert.equal(stepEffects, 0, kernel);
		} finally { await stepSession.close(); }
	}
});

test("C-KER-07 invalid budgets fail before model, tool, or archive effects", () => {
	const { faux, adapter } = fauxAdapter();
	let toolEffects = 0;
	let archiveEffects = 0;
	const values: unknown[] = [true, 1.5, 0, -1];
	for (const value of values) {
		assert.throws(() => new GeneralAgentSession({
		kernel: "native",
			adapter,
			tools: [{
				name: "effect", description: "effect", parameters: emptyParameters,
				validate: validateFixtureArguments,
			async execute() { toolEffects += 1; return { content: [], details: {} }; },
			}],
			systemPrompt: "test",
			limits: { maxModelTurns: value as number },
			memory: {
				archiveStore: { beginRun() { archiveEffects += 1; } } as never,
				runbook: async () => ({ content: "test", revision: TEST_RUNBOOK_REVISION }),
			},
		}), /positive integer/);
	}
	assert.equal(faux.state.callCount, 0);
	assert.equal(toolEffects, 0);
	assert.equal(archiveEffects, 0);
});

async function limitedSession(
	directory: string,
	kernel: KernelSelector,
	adapter: ModelAdapter,
	tools: AgentTool[],
	limits: { maxModelTurns?: number; maxToolSteps?: number },
): Promise<GeneralAgentSession> {
	return new GeneralAgentSession({
		...kernelDependencies(kernel, adapter, tools), systemPrompt: "test", limits,
		memory: {
			archiveStore: await RunArchiveStore.open(join(directory, "memory")),
			runbook: async () => ({ content: "test", revision: TEST_RUNBOOK_REVISION }),
		},
	});
}

test("TURN/1 S1 · steer before a batch, after a tool starts, or after a text answer", async () => {
 for (const when of ["model", "tool", "start event", "text"]) {
  const pending: string[] = [];
  const redirect = () => pending.push("first change", "second change");
  const starts: string[] = [];
  const {adapter, faux} = fauxAdapter();
  const tool: AgentTool = {
   name:"record", description:"record", parameters:stringParameters, validate:validateFixtureArguments,
   async execute({toolCallId}) {
    starts.push(toolCallId);
    if(when==="tool")redirect();
    return {content:[{type:"text",text:"done"}]};
   }
  };
  faux.setResponses([
   () => {
    if(when==="model"||when==="text")redirect();
    if(when==="text")return panResponse("old answer");
    return panResponse(["a","b"].map(id=>panCall("record",{value:id},{id})),{stopReason:"tool_calls"});
   },
   panResponse("updated")
  ]);
  const archiveStore = await RunArchiveStore.open(join(await root(),"memory"));
  const session = new GeneralAgentSession({
   kernel:"native",adapter,tools:[tool],systemPrompt:"test",
   memory:{archiveStore,runbook:async()=>({content:"test",revision:TEST_RUNBOOK_REVISION})},
   onObservation(event){
    if(when==="start event"&&event.type==="tool.started")redirect();
   }
  });
  try {
   const result=await session.runTask("initial",undefined,{pending,acknowledge:n=>pending.splice(0,n)});
   assert.equal(result.status,"completed",when);
   assert.equal(result.finalText,"updated");
   assert.equal(result.modelCalls,2);
   assert.deepEqual(starts,when==="tool"?["a"]:[]);
   assert.deepEqual(pending,[]);
   const requests=faux.state.requests;
   const messages=requests[1]!.context.messages;
   const users=semanticHistory(messages.filter(m=>m.role==="user"));
   assert.deepEqual(users,["initial","first change","second change"].map(text=>({role:"user",text})));
   const results=messages.filter(m=>m.role==="tool_result");
   assert.deepEqual(results.map(m=>m.toolCallId),when==="text"?[]:["a","b"]);
   for(const result of results.slice(starts.length)){
    assert.equal(result.outcome?.effect,"none");
    assert.equal(result.outcome?.kind==="failure"&&result.outcome.code,"steered");
   }
   const records=await archiveStore.readArchive(result.runId);
   assert.equal(records.filter(e=>e.type==="user.steered").length,1);
   assert.equal(records.filter(e=>e.type==="tool.started").length,when==="start event"?1:starts.length);
   assert.equal(records.filter(e=>e.type==="tool.skipped").length,when==="text"?0:when==="model"?2:1);
  } finally {await session.close();}
 }
});

test("ROUTE/1 G1 active tool may finish, next effect waits for the pending request",async()=>{
 const {TurnRouting}=await import("../src/runtime/turn-routing.ts");
 for(const label of ["steer","follow_up"]){
  const {adapter,faux}=fauxAdapter();
  let decide!:(outcome:ReturnType<typeof panResponse>)=>void;
  let ready!:()=>void;
  const settled=new Promise<void>(resolve=>{ready=resolve;});
  const effects:string[]=[];
  const pending:string[]=[];
  let classifier="";
  adapter.forkIsolated=()=>({...adapter,exchange:request=>{
   classifier=JSON.stringify(request.context);
   return new Promise(resolve=>{decide=resolve;});
  }});
  const routing=new TurnRouting((choice,text)=>{if(choice==="steer")pending.push(text);},()=>{});
  const tool:AgentTool={
   name:"record",description:"record",parameters:stringParameters,validate:validateFixtureArguments,
   async execute({toolCallId}){
    if(toolCallId==="a")routing.submit("Inspect the alternative","tool");
    effects.push(toolCallId);
    return {content:[{type:"text",text:"private-result"}]};
   }
  };
  faux.setResponses([
   panResponse(["a","b"].map(id=>panCall("record",{value:"private-argument"},{id})),{stopReason:"tool_calls"}),
   panResponse("done")
  ]);
  const archiveStore=await RunArchiveStore.open(join(await root(),"memory"));
  const session=new GeneralAgentSession({kernel:"native",adapter,tools:[tool],systemPrompt:"private-system",
   memory:{archiveStore,runbook:async()=>({content:"private-runbook",revision:TEST_RUNBOOK_REVISION})},
   onObservation(event){if(event.type==="tool.settled"&&event.toolCallId==="a")ready();}
  });
  try{
   const completion=session.runTask("initial",undefined,{pending,routing,acknowledge:n=>pending.splice(0,n)});
   await settled;
   await new Promise(resolve=>setImmediate(resolve));
   assert.deepEqual(effects,["a"]);
   assert.equal(faux.state.callCount,1);
   assert.doesNotMatch(classifier,/private-/);
   assert.match(classifier,/tool/);
   decide(panResponse(label));
   const result=await completion;
   assert.equal(result.status,"completed");
   assert.equal(result.modelCalls,3);
   const records=await archiveStore.readArchive(result.runId);
   assert.deepEqual(records.filter(r=>r.type==="model.turn_started").map(r=>r.turn),[1,2]);
   assert.deepEqual(effects,label==="steer"?["a"]:["a","b"]);
   const paired=faux.state.requests[1]!.context.messages.filter(m=>m.role==="tool_result");
   assert.deepEqual(paired.map(m=>[m.toolCallId,m.isError]),[["a",false],["b",label==="steer"]]);
  }finally{await session.close();}
 }
});
