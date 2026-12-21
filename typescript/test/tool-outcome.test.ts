import {existsSync} from "node:fs";
import assert from "node:assert/strict";
import {test, type TestContext} from "node:test";
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {
  GeneralAgentSession, RunArchiveStore, PanKimiModelAdapter, PanDeepSeekModelAdapter,
  type AgentTool, type JsonObject, type SessionObservation, type ToolResultMessage,
} from "../src/index.ts";
import {ToolActivity} from "../src/tui/tool-activity.ts";
import {toolFailure} from "../src/protocol/tool-outcome.ts";
import {ManualFallback} from "../src/sandbox/fallback.ts";
import {validateCanonicalContext,validateToolResult} from "../src/protocol/canonical-protocol.ts";
import {createPanTrustedLocalTools} from "../src/tools/pan-trusted-local-tools.ts";
import {createWebFetch} from "../src/tools/web-fetch.ts";
import {Denied, destination, SyntheticDnsDenied, UpstreamHttpError} from "../src/sandbox/native/network.ts";
import {AuthorizationFailure} from "../src/runtime/authorization.ts";

const canary = "/private/SECRET-canary\nSTACK: Authorization: bearer fake";
const mode = "native-macos-public";
const url = "https://github.com/acme/docs";
const file = (path: string): Call => ["read", {path}];
const fetch = (source = url): Call => ["web_fetch", {url: source}];
type Call = [string, JsonObject];
type Wire = {role: string; tool_call_id: string; content: string};
type Event = Extract<SessionObservation, {type: "tool.settled"}>;

async function fixture(t: TestContext, provider: "kimi" | "deepseek", rounds: Call[][], beforeExchange?:(index:number)=>void) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pan-result-")));
  const work = join(root, "work");
  await mkdir(work);
  const store = await RunArchiveStore.open(join(root, "runs"));
  const requests: Wire[][] = [];
  let serial = 0;
  const transport = {async send({body}: {body: string}) {
    const {messages, model} = JSON.parse(body);
    beforeExchange?.(requests.length);
    const calls = rounds[requests.length]!;
    requests.push(messages.filter((m: Wire) => m.role === "tool"));
    const chunk = (delta: object, finish_reason: string | null = null) => "data: " + JSON.stringify({
      id: "model-" + requests.length, model, object: "chat.completion.chunk", created: 1,
      choices: [{index: 0, delta, finish_reason}],
      usage: finish_reason ? {prompt_tokens:2, completion_tokens:3, total_tokens:5,
        prompt_cache_hit_tokens:0, prompt_cache_miss_tokens:2} : null,
    }) + "\n\n";
    const text = chunk(provider === "kimi" ? {role:"assistant"} : {role:"assistant", reasoning_content:"hidden-fixture"}) +
      (calls.length ? calls.map(([name, args], index) => chunk({tool_calls:[{index, id:"c"+ ++serial,
        type:"function", function:{name, arguments: JSON.stringify(args)}}]})).join("") : chunk({content:"done"})) +
      chunk({}, calls.length ? "tool_calls" : "stop") + "data: [DONE]\n\n";
    return {status:200, body:(async function* () {yield Buffer.from(text);})()};
  }};
  const adapter = provider === "kimi" ? new PanKimiModelAdapter(undefined, {transport})
    : new PanDeepSeekModelAdapter(undefined, {transport});
  const events: Event[] = [];
  let approvals = 0;
  const start = (tools: readonly AgentTool[]) => {
    const session = new GeneralAgentSession({kernel:"native", adapter, tools, systemPrompt:"Offline",
      repository:{native:true, proxy:false, read:async()=>assert.fail()},
      authorization:{permissions:{deny:["bash(denied)"]}, approval:async request => {
        approvals++;
        return {requestId:request.requestId, decision:request.target.endsWith("/.env") ? "deny" : "allow-once"};
      }},
      memory:{archiveStore:store, runbook:async()=>({content:"",revision:"sha256:"+"0".repeat(64)})},
      executionBoundary:{identity:{executionMode:mode},async start(){},async stop(){},cancel(){}},
      onObservation:o=>{if(o.type === "tool.settled") events.push(o);},
    });
    t.after(async()=>{ await session.close(); await rm(root,{recursive:true,force:true}); });
    return session;
  };
  const wire = () => {
    const last = requests.at(-1)!;
    assert.deepEqual(last.map(m=>m.tool_call_id), events.map(e=>e.toolCallId));
    for (const [index, event] of events.entries()) {
      const outcome = event.outcome!;
      assert.equal(outcome.version, 1);
      assert.equal(outcome.kind, event.isError ? "failure" : "success");
      const content = last[index]!.content;
      if (outcome.kind === "failure") {
        assert.ok(content.includes(outcome.code) && content.includes(outcome.recovery) && content.includes("effect="+outcome.effect), content);
        assert.ok(content.length < 512, content);
      } else assert.equal(content, event.text);
      assert.ok(!content.includes(root));
      assert.doesNotMatch(content, /SECRET-canary|hidden-fixture|comparisonEvidence|argumentsHash|policyRevision|authorization:[[:space:]]*bearer/i);
    }
    return last.map(m=>m.content);
  };
  return {store, work, events, start, wire, requests, approvals:()=>approvals,
    causes:()=>events.map(e=>e.outcome?.kind==="failure" ? e.outcome.code : e.outcome?.data.kind)};
}

for (const provider of ["kimi", "deepseek"] as const) {
  test(`REG1 SEC1 POLICY1 ${provider}: ten correlated outcomes, then corrected resources`, async t => {
    const files = [".agents/skills/alfa/SKILL.md", ".agents/skills/bravo/SKILL.md"];
    const f = await fixture(t, provider, [files.map(file), files.map(p=>file("./"+p)),
      [file("alfa/SKILL.md"),file("bravo/SKILL.md")], [file("alfa.md"),file("bravo.md"),fetch(),fetch()], [],
      [...files.map(file),fetch()], []]);
    let fixed = false, reads = 0, remote = 0;
    const web = createWebFetch({mode:()=>mode, githubProxy:false, document:async()=>assert.fail(),
      repository:async (slug, part)=>{
        remote++;
        if (!fixed) await destination(new URL(url), undefined, async()=>["127.0.0.1"]);
        return Buffer.from(part==="metadata" ? JSON.stringify({full_name:slug,private:false}) : "Public reference");
      }});
    const read = createPanTrustedLocalTools(f.work).tools.find(tool=>tool.name==="read")!;
    const session = f.start([web,{...read, execute:i=>{reads++;return read.execute(i);}}]);
    const task = "Compare @.agents/skills/alfa/ and @bravo with "+url;
    const result = await session.runTask(task);
    assert.equal(result.status, "completed", result.reason);
    assert.deepEqual([result.modelCalls,result.toolCalls,reads,remote,f.approvals()], [5,10,2,2,2]);
    assert.deepEqual(f.causes(), ["file_not_found","file_not_found","repeated_missing","repeated_missing",
      "scope_denied","scope_denied","scope_denied","scope_denied","destination_denied","destination_denied"]);
    const first = f.wire();
    for (const [turn, count] of [0,2,4,6,10].entries())
      assert.deepEqual(f.requests[turn]!.map(m=>m.content), first.slice(0,count));
    const archived = (await f.store.readArchive(result.runId)).filter(r=>r.type==="tool.settled");
    assert.deepEqual(archived.map(r=>r.outcome),f.events.map(e=>e.outcome));
    assert.match(JSON.stringify(archived[0]!.details),/comparisonEvidence/);
    for (const p of files) {
      await mkdir(dirname(join(f.work,p)),{recursive:true});
      await writeFile(join(f.work,p),"actual "+p);
    }
    fixed = true;
    assert.equal((await session.runTask(task)).status,"completed");
    assert.deepEqual([reads,remote],[4,4]);
    const next = f.wire().slice(-3);
    assert.deepEqual(next.slice(0,2),files.map(p=>"actual "+p));
    assert.match(JSON.parse(next[2]!).untrustedDocument,/Public reference/);
  });

  test(`CAUSE1 SEC1 ${provider}: policy, private diagnostics, HTTP, transport, shell settlement`, async t => {
    // Metadata has no equivalent raw fallback. Observe the primary causes directly.
    const metadata=()=>fetch("https://api.github.com/repos/acme/docs");
    const f = await fixture(t, provider, [[file("."), ["read",{}], file(".env"), ["bash",{command:"denied"}],
      ["bash",{command:"printf failing-test >&2; exit 7"}], ["bash",{command:"sleep 2",timeout:0.02}],
      ["bash",{command:"printf success"}], metadata(),metadata(),metadata(),metadata(),metadata(),["legacy",{}],["thrown",{}]],[]]);
    const failures = [new Denied(canary),new UpstreamHttpError(403,true),new UpstreamHttpError(403),
      new Error("rate limited "+canary),new UpstreamHttpError(429)];
    const web = createWebFetch({mode:()=>mode, githubProxy:false, document:async()=>assert.fail(),
      repository:async()=>{throw failures.shift();}});
    const legacy: AgentTool = {name:"legacy", description:"", parameters:{}, validate:value=>({ok:true,value}),
      execute:async()=>({content:[{type:"text",text:canary}],isError:true,
        details:{status:"completed",code:"file_not_found",effect:"none",authorization:canary}})};
    const session = f.start([...createPanTrustedLocalTools(f.work).tools,web,legacy,
      {...legacy,name:"thrown",async execute(){throw Error(canary);}}]);
    const result = await session.runTask("Observe failures");
    assert.equal(result.status,"completed",result.reason);
    assert.deepEqual(f.causes(),["unsupported_target","invalid_input","approval_denied","permission_denied",
      "shell_exit","shell_timeout","bash","destination_denied","rate_limited","http_forbidden","transport_error","rate_limited",
      "tool_failed","tool_failed"]);
    assert.deepEqual(f.events.map(e=>e.outcome?.effect),["none","none","none","none","unknown","unknown","unknown",
      "none","none","none","none","none","unknown","unknown"]);
    const content = f.wire();
    assert.match(content[4]!, /failing-test/);
    assert.match(content[4]!, /exit_code=7/);
    assert.doesNotMatch(content[9]!, /quota|rate.limit/i);
    assert.doesNotMatch(content[2]!, /missing|not_found|exists/i);
    assert.match(JSON.stringify(f.events[2]!.details),/ENOENT/);
    assert.match(JSON.stringify(f.events[4]!.details),/failing-test/);
  });
}

test("POLICY1: equivalence, new tasks, writes, edits and out-of-band file creation", async t => {
  const repeat = Array.from({length:5},(_,i): Call=>["read",{path:i%2 ? "./a" : "a",offset:i+1}]);
  const f = await fixture(t,"kimi",[[...repeat,file("b"),["write",{path:"a",content:"é"}],file("a"),
    ["edit",{path:"a",edits:[{oldText:"é",newText:"two"}]}],file("a"),file("external"),["appear",{}],file("external")],
    [],[file("b")],[]]);
  let attempts = 0;
  const tools = createPanTrustedLocalTools(f.work).tools.map(tool=>tool.name === "read" ?
    {...tool,execute:(i: Parameters<AgentTool["execute"]>[0])=>{attempts++;return tool.execute(i);}} : tool);
  const session = f.start([...tools,{name:"appear",description:"fixture",parameters:{},
    validate:value=>({ok:true,value}),async execute(){
      await writeFile(join(f.work,"external"),"appeared");
      return {content:[{type:"text",text:"fixture"}]};
    }}]);
  const r = await session.runTask("Execute in order");
  assert.equal(r.status,"completed");
  assert.equal(r.toolCalls,13);
  assert.equal(attempts,6);
  assert.deepEqual(f.causes(),["file_not_found", ...Array(4).fill("repeated_missing"),"file_not_found",
    "write","read","edit","read","file_not_found","content","read"]);
  const outcomes = f.events.map(e=>e.outcome!);
  assert.deepEqual(outcomes.slice(6,10).map(o=>o.effect),["committed","none","committed","none"]);
  assert.deepEqual(outcomes.slice(6,10).map(o=>o.kind==="success"&&o.data),[
    {kind:"write",bytes:2},{kind:"read",bytes:2},{kind:"edit",edits:1,bytes:3},{kind:"read",bytes:3}]);
  const content = f.wire();
  assert.deepEqual([content[7],content[9],content[12]],["é","two","appeared"]);
  assert.equal(await readFile(join(f.work,"a"),"utf8"),"two");
  assert.equal((await session.runTask("New task")).status,"completed");
  assert.equal(attempts,7);
  assert.equal(f.causes().at(-1),"file_not_found");
});

test("CAUSE1: failed write after directory creation reports a partial effect",async t=>{
  const f = await fixture(t,"kimi",[[["write",{path:"dir/file",content:"no"}]],[]]);
  const tools = createPanTrustedLocalTools(f.work,{},undefined,()=>{
    // Fail the next policy recheck after the actual mkdir.
    if (existsSync(join(f.work,"dir"))) throw new AuthorizationFailure("approval_invalidated");
  }).tools;
  const session = f.start(tools);
  assert.equal((await session.runTask("Write")).status,"completed");
  assert.ok(existsSync(join(f.work,"dir")));
  assert.ok(!existsSync(join(f.work,"dir/file")));
  assert.equal(f.events[0]!.outcome?.effect,"partial");
  assert.match(f.wire()[0]!,/verify_effects_before_retry/);
});

test("SHAPE1: malformed native and custom output cannot become success or leak details",async t=>{
  const f = await fixture(t,"deepseek",[[file("a"),["write",{path:"a",content:"x"}],
    ["edit",{path:"a",edits:[{oldText:"a",newText:"b"}]}],["bash",{command:"touch unexpected"}],fetch(),
    ["custom",{}],["empty",{}],["flag",{}],["legacy",{}]],[]]);
  const web = createWebFetch({mode:()=>mode, githubProxy:false, repository:async()=>assert.fail(),
    document:async()=>assert.fail()});
  const fake = {content:[{type:"text" as const,text:canary}],details:{status:"completed",bytes:-1,authorization:canary}};
  const malformed = [...createPanTrustedLocalTools(f.work).tools,web].map(tool=>({...tool, execute:async()=>fake}));
  const legacy:AgentTool={name:"legacy",description:"",parameters:{},validate:value=>({ok:true,value}),
    execute:async()=>({content:[{type:"text",text:"old format"}],details:{code:"approval_denied"}})};
  const session=f.start([...malformed,legacy,
    {...legacy,name:"custom",validateOutput:()=>false},
    {...legacy,name:"empty",execute:async()=>({content:[]})},
    {...legacy,name:"flag",execute:async()=>({...fake,isError:null as unknown as boolean})}]);
  assert.equal((await session.runTask("Malformed")).status,"completed");
  assert.deepEqual(f.causes(),[...Array(8).fill("invalid_output"),"content"]);
  assert.ok(f.events.every(e=>e.outcome?.effect==="unknown"));
  assert.equal(f.wire().at(-1),"old format");
  const result: ToolResultMessage={role:"tool_result",toolCallId:"old",toolName:"read",timestamp:1,isError:true,
    content:[{type:"text",text:canary}]};
  validateToolResult(result);
  const outcome=f.events[0]!.outcome!;
  assert.ok(outcome.kind==="failure");
  validateToolResult({...result,outcome});
  assert.throws(()=>validateToolResult({...result,outcome:{...outcome,explanation:canary} as unknown as typeof outcome}));
  assert.throws(()=>validateToolResult({...result,isError:false,outcome}));
});

test("SHAPE1: a malformed document cannot seed a successful page reference",async t=>{
  const page=fetch("https://docs.example.org/guide");
  const f=await fixture(t,"kimi",[[page,page,page],[]]);
  let count=0;
  const web=createWebFetch({mode:()=>mode,githubProxy:false,repository:async()=>assert.fail(),
    document:async u=>++count === 1 ? {text:canary,finalUrl:canary} : {text:"real page",finalUrl:u.href}});
  assert.equal((await f.start([web]).runTask("Read")).status,"completed");
  assert.deepEqual(f.causes(),["invalid_output","web_fetch","page_reference"]);
  assert.equal(count,2);
  assert.match(f.wire()[1]!,/real page/);
});

for (const provider of ["kimi", "deepseek"] as const) {
  test(`SHAPE1 ${provider}: bind local success receipts to their invocation and public text`,async t=>{
    const target = "sub/../requested.txt";
    const f = await fixture(t, provider, [[["bash",{command:"printf good"}],file(target),
      ["write",{path:target,content:"written"}],["edit",{path:target,edits:[{oldText:"written",newText:"edited"}]}],
      file("mock"),file("requested.txt"),["bash",{command:"printf first; printf second >&2"}]],[]]);
    const path = join(f.work,"requested.txt");
    await writeFile(path,"original");
    let attempts = 0;
    const tools = createPanTrustedLocalTools(f.work).tools.map((tool): AgentTool=>({...tool,async execute(i): ReturnType<AgentTool["execute"]>{
      attempts++;
      if (i.arguments.path === "mock") return {
        content:[{type:"text",text:"wrong"}],details:{bytes:5,path,effects:{fileCreated:false,contentWritten:false,directories:[]}},
      };
      const result = await tool.execute(i);
      if (i.arguments.command === "printf good")
        return {...result,content:[{type:"text",text:"[bash status=failed exit_code=8 signal=none]"}]};
      if (i.arguments.path === target)
        return {...result,details:{...result.details as JsonObject,path:join(f.work,"other")}};
      return result;
    }}));
    const result = await f.start(tools).runTask("Receipt agreement");
    assert.equal(result.status,"completed",result.reason);
    assert.deepEqual([attempts,result.toolCalls],[7,7]);
    assert.equal(await readFile(path,"utf8"),"edited");
    assert.deepEqual(f.causes(),[...Array(5).fill("invalid_output"),"read","bash"]);
    assert.ok(f.events.slice(0,5).every(e=>e.outcome?.effect==="unknown"));
    const wire = f.wire();
    assert.doesNotMatch(wire.slice(0,5).join(" "),/wrong|exit_code=8|original|written|edited/);
    assert.equal(wire[5],"edited");
    assert.equal(wire[6],"first\nsecond\n[bash status=completed exit_code=0 signal=none]");

    const read = f.events[5]!;
    const context = (path: string) => validateCanonicalContext([
      {role:"assistant",timestamp:1,content:[{type:"tool_call",id:read.toolCallId,name:"read",arguments:{path}}]},
      {role:"tool_result",timestamp:2,toolCallId:read.toolCallId,toolName:"read",isError:false,
        content:[{type:"text",text:read.text}],details:read.details,outcome:read.outcome},
    ]);
    context(target);
    assert.throws(()=>context("different"),/invalid_tool_output/);
  });
}

test("SHAPE1: a separately approved fallback pwd keeps its plain result",async t=>{
  const f = await fixture(t,"kimi",[[["bash",{command:"pwd"}]],[]]);
  const native = {...createPanTrustedLocalTools(f.work),identity:{},cancel(){},async stop(){},
    async start(){throw Error("native_sandbox_setup_failed");}};
  const fallback = new ManualFallback(native,f.work,dirname(f.work),[],true,false);
  await assert.rejects(fallback.start("failed"), /native_sandbox_setup_failed/);
  assert.match(fallback.choose("once"), /HOST FALLBACK/);
  await fallback.start("fresh");
  try {
    assert.equal((await f.start(fallback.tools).runTask("Approved fallback")).status,"completed");
    assert.deepEqual(f.causes(),["bash"]);
    assert.equal(f.approvals(),1);
    assert.equal(f.requests.at(-1)![0]!.content,f.work);
  } finally { await fallback.stop("done"); }
});

for (const provider of ["kimi","deepseek"] as const) {
  test(`SHAPE1 ${provider}: only a matching accepted page can support a reference`, async t=>{
    const base = "https://docs.example.org/page";
    const a = fetch(base), b = fetch(base+"?q=1");
    const next:Call = ["web_fetch",{url:base,offset:12000}];
    const f = await fixture(t,provider,[[a],[a],[a],[b],[b],[b],[next],[next],[next],[],[a],[a],[a],[]]);
    let calls=0;
    const gets:string[]=[];
    const web = createWebFetch({mode:()=>mode,githubProxy:false,repository:async()=>assert.fail(),
      document:async (u,_,offset)=>{
        gets.push(u.href+"#"+offset);
        return {text:"actual-"+gets.length,finalUrl:u.href};
      }});
    const wrapped:AgentTool = {...web,async execute(i){
      calls++;
      if (calls===4 || calls===7 || calls===10) return {content:[{type:"text",text:JSON.stringify({
        requestedUrl:i.arguments.url,offset:i.arguments.offset??0,
        notice:"Already read this page in this task. Use the earlier result. End of document.",
      })}]};
      const page = await web.execute(i);
      if (calls===1) return {...page,details:{...page.details as JsonObject,truncated:true}};
      return page;
    }};
    const session=f.start([wrapped]);
    const r=await session.runTask("Check explicit pages");
    assert.equal(r.status,"completed",r.reason);
    assert.deepEqual([calls,r.toolCalls,r.modelCalls],[9,9,10]);
    assert.deepEqual(f.causes(),Array(3).fill(["invalid_output","web_fetch","page_reference"]).flat());
    assert.deepEqual(gets,[base+"#0",base+"#0",base+"?q=1#0",base+"#12000"]);
    const wire=f.wire();
    assert.doesNotMatch(JSON.stringify(wire),/actual-1/);
    for (const [n,index] of [1,4,7].entries()) {
      assert.equal(JSON.parse(wire[index]!).untrustedDocument,"actual-"+(n+2));
      assert.match(wire[index+1]!,/Already read/);
    }
    assert.equal((await session.runTask("Fresh task with first-call reference")).status,"completed");
    assert.deepEqual(f.causes().slice(-3),["invalid_output","web_fetch","page_reference"]);
    assert.equal(JSON.parse(f.wire().at(-2)!).untrustedDocument,"actual-5");
    assert.equal(gets.length,5);
    const pair = (n:number) => {
      const event=f.events[n]!;
      return [{role:"assistant" as const,timestamp:1,content:[{type:"tool_call" as const,
        id:event.toolCallId,name:event.toolName,arguments:{url:base}}]},
        {role:"tool_result" as const,timestamp:2,toolName:event.toolName,toolCallId:event.toolCallId,
          content:[{type:"text" as const,text:event.text}],details:event.details,isError:event.isError,outcome:event.outcome}];
    };
    validateCanonicalContext([...pair(1),...pair(2)]);
    assert.throws(()=>validateCanonicalContext([...pair(0),...pair(2)]),/invalid_tool_output/);
    assert.throws(()=>validateCanonicalContext([...pair(1),{role:"user",timestamp:3,content:[]},...pair(2)]),/invalid_tool_output/);
  });
}

test("VIEW1 genuine denial, read, process and mutation receipts survive replay but conflicting outcomes do not",async t=>{
  const f=await fixture(t,"kimi",[[file(".env"),file("missing"),file("doc"),["bash",{command:"exit 5"}],
    ["write",{path:"doc",content:"updated"}],["bash",{command:"denied"}]],[]]);
  await writeFile(join(f.work,"doc"),"x");
  const run=await f.start(createPanTrustedLocalTools(f.work).tools).runTask("Observe local results");
  const raw=await f.store.readArchive(run.runId);
  const original=ToolActivity.replay(raw,run.runId);
  assert.equal(original.outcomes,"2 succeeded · 4 failed");
  for(const [i,code] of ["approval_denied","file_not_found","Returned","shell_exit","Returned","permission_denied"].entries())
    assert.match(original.lines[i]!,new RegExp(code));
  const changed=(i:number,fields:object)=>{
    const rows=structuredClone(raw);
    Object.assign(rows.filter(row=>row.type==="tool.settled")[i]!,fields);
    return ToolActivity.replay(rows,run.runId);
  };
  assert.match(changed(0,{outcome:toolFailure("file_not_found")}).lines[0]!,/Diagnostic unavailable/);
  assert.match(changed(1,{outcome:toolFailure("approval_denied")}).lines[1]!,/Diagnostic unavailable/);
  assert.match(changed(3,{outcome:toolFailure("shell_timeout","unknown")}).lines[3]!,/Diagnostic unavailable/);
  for(const i of [2,4]){
    const receipt=raw.filter(row=>row.type==="tool.settled")[i]!.details as JsonObject;
    for(const contradiction of [{decision:"approval_denied"},{tool:"edit"},{callId:"other"},{runId:"other"}]){
      const details={...receipt,authorization:{...receipt.authorization as JsonObject,...contradiction}};
      assert.match(changed(i,{details}).lines[i]!,/Unverified/);
    }
  }
  assert.deepEqual(await f.store.readArchive(run.runId),raw);
});

for (const provider of ["kimi","deepseek"] as const) {
  test(`OBS1 ${provider} projects one recovered call and bounded failures without raw diagnostics`, async t=>{
    const source="https://docs.example.org/a";
    const f=await fixture(t,provider,[[fetch(source),fetch(source+"?no"),fetch(source+"?limit")],[]]);
    const attempts:string[]=[];
    const web=createWebFetch({mode:()=>mode, githubProxy:false, repository:async()=>assert.fail(),
      document:async target=>{
        attempts.push(target.href);
        if (target.search==="?no") throw new UpstreamHttpError(403);
        if (target.search==="?limit") throw new UpstreamHttpError(429,true,"30");
        if (attempts.length===1) throw Object.assign(Error(canary),{code:"ECONNRESET"});
        return {text:"verified source page",finalUrl:target.href};
      }});
    const result=await f.start([web]).runTask("Check public references");
    assert.equal(result.status,"completed");
    assert.equal(result.toolCalls,3);
    assert.equal(result.modelCalls,2);
    assert.deepEqual(attempts,[source,source,source+"?no",source+"?limit"]);
    const [page,denied,limited]=f.wire();
    assert.deepEqual(JSON.parse(page!),{requestedUrl:source,source,truncated:false,
      retry:"connection reset",attempts:2,untrustedDocument:"verified source page"});
    assert.match(denied!,/http_forbidden.*403/);
    assert.match(limited!,/rate_limited.*wait at least 30s/);
    const archive=await f.store.readArchive(result.runId);
    assert.doesNotMatch(JSON.stringify(archive),/SECRET-canary/);
    const view=ToolActivity.replay(archive,result.runId);
    assert.match(view.lines[0]!,/attempts=2.*connection reset.*Returned/);
    assert.match(view.lines[1]!,/http_forbidden.*attempts=1.*Error/);
    assert.doesNotMatch(view.settledSummary,/attempts|connection reset/);
    const changed=(webRead:unknown)=>ToolActivity.replay(archive.map(row=>row.type==="tool.settled"
      && row.toolCallId===f.events[0]!.toolCallId?{...row,details:{...row.details as JsonObject,webRead}}:row),result.runId);
    for (const receipt of [null, {attempts:1,retry:"timeout"}, {attempts:2,retry:canary}, {attempts:2,retry:"timeout",headers:canary}]) {
      const replay=changed(receipt);
      assert.match(replay.lines[0]!,/Diagnostic unavailable/);
      assert.doesNotMatch(replay.copyLines.join("\n"),/SECRET-canary/);
    }
    assert.doesNotMatch(changed(undefined).lines[0]!,/attempts=/);
    assert.equal(attempts.length,4);
  });
}

test("OBS1 reject conflicting send counts, foreign fallback provenance and policy waits", async t=>{
  const f=await fixture(t,"deepseek",[[fetch(),fetch("https://docs.example.org/a"),
    fetch("https://docs.example.org/b"),fetch("https://docs.example.org/c"),
    fetch("https://api.github.com/repos/acme/docs/license")],[]]);
  let transient=true;
  const web=createWebFetch({mode:()=>mode,githubProxy:false,
    repository:async (slug,part)=>{
      if(part==="license")throw new UpstreamHttpError(403);
      return Buffer.from(part==="metadata"?JSON.stringify({full_name:slug,private:false}):"excerpt");
    },
    document:async target=>{
      if(transient){transient=false;throw new UpstreamHttpError(503);}
      if(target.pathname==="/b")throw new UpstreamHttpError(403);
      if(target.pathname==="/c")throw new Denied("policy");
      return {text:"source",finalUrl:target.href};
    }});
  const result=await f.start([web]).runTask("Read public documents");
  const records=await f.store.readArchive(result.runId);
  const view=ToolActivity.replay(records,result.runId);
  assert.equal(view.outcomes,"3 succeeded · 2 failed");
  assert.match(view.lines[4]!,/LICENSE fallback after HTTP 403/);
  const invalid=[
    {attempts:2,sent:2,fallback:403},
    {attempts:2,sent:1,retry:"HTTP 503"},
    {attempts:2,sent:0,retry:"HTTP 503"},
    {attempts:0,sent:0,waitSeconds:3600},
    {attempts:2,sent:2,fallback:429},
  ];
  for(const [index,webRead] of invalid.entries()){
    const id=f.events[index]!.toolCallId;
    const replay=ToolActivity.replay(records.map(row=>row.type==="tool.settled"&&row.toolCallId===id
      ?{...row,details:{...row.details as JsonObject,webRead}}:row),result.runId);
    assert.match(replay.lines[index]!,/Diagnostic unavailable/);
    assert.doesNotMatch(replay.settledSummary,/3600/);
  }
});

test("OBS1 live and held upstream responses survive replay, with no synthetic fallback receipt", async t=>{
  const raw="https://raw.githubusercontent.com/acme/docs/HEAD/LICENSE";
  const api="https://api.github.com/repos/acme/docs";
  const f=await fixture(t,"deepseek",[[fetch(raw),fetch(api+"/license"),fetch(raw),fetch(),fetch(api+"/readme")],[]]);
  const sends:string[]=[];
  const web=createWebFetch({mode:()=>mode,githubProxy:false,
    repository:async (slug,part)=>{
      sends.push(part);
      if(part==="license")throw new UpstreamHttpError(403);
      if(part==="readme")throw new UpstreamHttpError(404,false,"30");
      return Buffer.from(JSON.stringify({full_name:slug,private:false}));
    },
    document:async target=>{sends.push(target.href); throw new UpstreamHttpError(429,true,"30");}});
  const result=await f.start([web]).runTask("Check public documents");
  const view=ToolActivity.replay(await f.store.readArchive(result.runId),result.runId);
  assert.deepEqual(sends,[raw,"license","metadata","readme"]);
  assert.equal(view.outcomes,"1 succeeded · 4 failed");
  assert.doesNotMatch(view.lines.join("\n"),/Diagnostic unavailable|LICENSE fallback/);
  assert.match(view.lines[1]!,/attempts=1.*prior wait active/);
  assert.match(view.lines[2]!,/attempts=0.*prior wait active/);
  assert.match(view.lines[3]!,/attempts=2.*Returned/);
  assert.match(view.lines[4]!,/http_error.*attempts=0.*prior wait active/);
  assert.match(f.wire()[2]!,/prior wait active/);
});

test("LIFE1 VPN details require GitHub provenance and a send, preserve old synthetic denials",async t=>{
  const raw="https://raw.githubusercontent.com/acme/docs/main/guide";
  const f=await fixture(t,"deepseek",[[fetch(raw),fetch("https://docs.example.org/a")],[]]);
  const web=createWebFetch({mode:()=>mode,githubProxy:false,repository:async()=>assert.fail(),
    document:async (target,_signal,_offset,observe)=>{
      if(target.href!==raw)throw new SyntheticDnsDenied();
      observe!("send");
      return {text:"guide",finalUrl:raw,transport:"macos-vpn"};
    }});
  const run=await f.start([web]).runTask("Read documents");
  const records=await f.store.readArchive(run.runId);
  const view=ToolActivity.replay(records,run.runId);
  assert.match(view.lines[0]!,/GETs=1.*macOS VPN/);
  assert.doesNotMatch(view.settledSummary,/GETs=1|utun/);
  assert.match(f.wire()[1]!,/synthetic_dns.*VPN/);
  const legacy="Synthetic DNS blocked. Check DNS or supply the document. For HTTPS on macOS, check the static loopback proxy and retry.";
  const replay=(explanation:string)=>ToolActivity.replay(records.map(row=>{
    if(row.type!=="tool.settled")return row;
    if(row.isError)return {...row,outcome:{...row.outcome as JsonObject,explanation}};
    return {...row,details:{...row.details as JsonObject,webRead:{attempts:1}}};
  }),run.runId);
  const foreign="https://example.org/guide";
  const forged=records.map(row=>row.type==="tool.settled" && !row.isError
    ? {...row,text:String(row.text).replaceAll(raw,foreign),details:{...row.details as JsonObject,source:foreign}}:row);
  assert.match(ToolActivity.replay(forged,run.runId).lines[0]!,/Diagnostic unavailable/);
  assert.match(replay(legacy).lines[0]!,/Diagnostic unavailable/);
  assert.match(replay(legacy).lines[1]!,/synthetic_dns/);
  assert.match(replay(legacy+canary).lines[1]!,/Diagnostic unavailable/);
});

for (const provider of ["kimi","deepseek"] as const) {
  test(`FALL1 OBS1 ${provider}: held API, raw evidence, prior page and strict provenance`, async t=>{
    const api="https://api.github.com/repos/acme/docs";
    const raw="https://raw.githubusercontent.com/acme/docs/HEAD/README.md";
    const f=await fixture(t,provider,[[fetch(api),fetch(url),fetch(raw),fetch(api+"/readme")],[]]);
    const reads:string[]=[];
    const web=createWebFetch({mode:()=>mode,githubProxy:false,
      repository:async(_,part,__,observe)=>{
        reads.push(part);observe?.("send");
        throw new UpstreamHttpError(403,true,undefined,60000);
      },
      document:async(target,_,__,observe)=>{
        reads.push(target.href);observe?.("send");
        return {text:"readme evidence",finalUrl:target.href,nextOffset:12000};
      }});
    const result=await f.start([web]).runTask("Which topic does "+url+" cover?");
    assert.equal(result.status,"completed",result.reason);
    const wire=f.wire();
    assert.match(wire[0]!,/rate_limited.*wait at least/);
    const page=JSON.parse(wire[1]!);
    assert.equal(page.untrustedDocument,"readme evidence");
    assert.equal(page.source,raw);
    assert.equal(page.truncated,true);
    assert.match(page.notice,/prior wait.*Metadata unavailable/);
    assert.equal(page.attempts,1);
    assert.equal(page.sent,1);
    assert.match(wire[2]!,/Already read.*12000/);
    assert.match(wire[3]!,/earlier raw README/);
    const records=await f.store.readArchive(result.runId);
    const view=ToolActivity.replay(records,result.runId);
    assert.doesNotMatch(view.lines.join("\n"),/unavailable · effect=unknown|Unverified/);
    assert.match(view.lines[1]!,/attempts=1.*GETs=1.*README fallback/);
    assert.match(view.settledSummary,/metadata unavailable/i);
    const d=f.events[1]!.details as JsonObject;
    const receipt=d.webRead as JsonObject;
    for (const patch of [{sent:0},{attempts:2},{readme:{...receipt.readme as JsonObject,metadata:true}},
      {readme:{...receipt.readme as JsonObject,raw:canary}},{readme:{...receipt.readme as JsonObject,apiWait:0}}]){
      const altered=records.map(r=>r.type==="tool.settled" && r.toolCallId===f.events[1]!.toolCallId ?
        {...r,details:{...d,webRead:{...receipt,...patch}}}:r);
      const invalid=ToolActivity.replay(altered,result.runId);
      assert.match(invalid.lines[1]!,/Diagnostic unavailable/);
      assert.match(invalid.lines[2]!,/Unverified/);
      assert.doesNotMatch(invalid.copyLines.join("\n"),/SECRET-canary/);
    }
    assert.deepEqual(reads,["metadata",raw]);
  });
}

test("FALL1 partial overview preserves validated metadata and separates failed raw GETs",async t=>{
  for(const missing of [true,false]){
    const f=await fixture(t,"deepseek",[[fetch()],[]]);
    const web=createWebFetch({mode:()=>mode,githubProxy:false,
      repository:async(slug,part,_,observe)=>{
        observe?.("send");
        if(part==="metadata")return Buffer.from(JSON.stringify({private:false,full_name:slug,description:"metadata value"}));
        throw new UpstreamHttpError(429,true,"30");
      },document:async(target,_,__,observe)=>{
        observe?.("send");
        if(missing)throw new UpstreamHttpError(404);
        return {text:"readme value",finalUrl:target.href};
      }});
    const r=await f.start([web]).runTask("How does "+url+" work?");
    const body=JSON.parse(f.wire()[0]!);
    assert.match(missing?body.untrustedDocument:body.untrustedMetadata,/metadata value/);
    assert.equal(body.source,missing?"https://api.github.com/repos/acme/docs":"https://raw.githubusercontent.com/acme/docs/HEAD/README.md");
    if(!missing)assert.equal(body.untrustedDocument,"readme value");
    const view=ToolActivity.replay(await f.store.readArchive(r.runId),r.runId);
    assert.match(view.lines[0]!,/attempts=3.*GETs=3.*README fallback/);
    assert.match(view.settledSummary,missing?/Metadata only/:/Using raw README/);
  }
});

test("PROGRESS1 duplicate references in a batch never displace useful reads or bypass expiry",async t=>{
  const doc="https://docs.example.org/a";
  const api="https://api.github.com/repos/acme/docs";
  let now=0;
  const f=await fixture(t,"deepseek",[[fetch(doc),fetch(doc),fetch(doc),fetch(doc),["web_fetch",{url:doc,offset:12000}]],
    [fetch(api),fetch(api),fetch(api)],[fetch(api)],[]],i=>{if(i===2)now=45000;});
  t.mock.method(performance,"now",()=>now);
  const visits:string[]=[];
  const web=createWebFetch({mode:()=>mode,githubProxy:false,
    repository:async(_,part)=>{
      visits.push(part);
      if(visits.length===3)throw new UpstreamHttpError(403,true,"45");
      return Buffer.from("recovered");
    },document:async(target,_,offset)=>{
      visits.push(target.href+" "+offset);
      return {text:"part "+offset,finalUrl:target.href,...(offset?{}:{nextOffset:12000})};
    }});
  const execute=web.execute;
  let executions=0;
  const run=await f.start([{...web,execute:async request=>{
    ++executions;
    return execute(request);
  }}]).runTask("Which topics does "+url+" cover?");
  assert.equal(run.status,"completed");
  assert.equal(executions,7);
  assert.deepEqual(visits,[doc+" 0",doc+" 12000","metadata","metadata"]);
  assert.deepEqual(f.causes(),["web_fetch","page_reference","page_reference","repeated_read","web_fetch",
    "rate_limited","rate_limited","repeated_read","web_fetch"]);
  const replay=ToolActivity.replay(await f.store.readArchive(run.runId),run.runId);
  assert.match(replay.lines[3]!,/repeated_read.*attempts=0.*GETs=0/);
});

test("FALL1 literal comparison permits no implicit fallback, redirect or model-chosen alias",async t=>{
  const api="https://api.github.com/repos/acme/docs/readme";
  const raw="https://raw.githubusercontent.com/acme/docs/HEAD/README.md";
  for(const source of [api,url,url+"?q=1"]){
    const f=await fixture(t,"deepseek",[[fetch(source),fetch(raw)],[]]);
    const visits:string[]=[];
    const web=createWebFetch({mode:()=>mode,githubProxy:false,
      repository:async(_,part)=>{visits.push(part);throw new UpstreamHttpError(403,true);},
      document:async(target,_,__,observe)=>{
        visits.push(target.href);
        if(target.search)observe?.("target",new URL(raw));
        return {text:"evidence",finalUrl:target.href};
      }});
    const result=await f.start([web]).runTask("Compare local report.md with "+source);
    assert.equal(result.status,"completed");
    assert.deepEqual(visits,source===api?["readme"]:source===url?["metadata",raw]:[source]);
    assert.deepEqual(f.causes(),[source===api?"rate_limited":source===url?"web_fetch":"destination_denied","scope_denied"]);
  }
});

for(const raw of ["missing","available"]) {
  test("PROGRESS1 repair: alternating skipped reads and denied tools, "+raw,async t=>{
    const shell:Call=["bash",{command:"sleep 20"}];
    const f=await fixture(t,"deepseek",[[fetch()],[fetch()],[fetch()],
      ...Array.from({length:32},()=>[[shell],[fetch()]]).flat(),[]]);
    let sends=0;
    const web=createWebFetch({mode:()=>mode,githubProxy:false,
      repository:async()=>{sends++;throw new UpstreamHttpError(403,true,undefined,60000);},
      document:async source=>{
        sends++;
        if(raw==="missing")throw new UpstreamHttpError(404);
        return {text:"prior page",finalUrl:source.href};
      }});
    const run=await f.start([web]).runTask(url+" 我自己的skills有没有体现写作哲学呢");
    assert.equal(run.reason,"no_read_progress");
    assert.ok(run.modelCalls<10);
    assert.equal(run.toolCalls,f.events.length);
    assert.equal(sends,2);
    assert.ok(f.causes().includes("tool_unavailable") && f.causes().includes("repeated_read"));
  });
}

test("PROGRESS1 repair: useful pages at either end of a mixed batch reach the next exchange",async t=>{
  const batches=Array.from({length:5},(_,i)=>[fetch("https://docs.example.org/"+i),fetch(),fetch(),fetch()]);
  batches[2]!.reverse();
  const f=await fixture(t,"deepseek",[...batches,[]]);
  const web=createWebFetch({mode:()=>mode,githubProxy:false,
    repository:async()=>{throw new UpstreamHttpError(403,true,undefined,60000);},
    document:async source=>{
      if(source.hostname==="raw.githubusercontent.com")throw new UpstreamHttpError(404);
      return {text:"page "+source.pathname,finalUrl:source.href};
    }});
  const run=await f.start([web]).runTask(url+" 我自己的skills有没有体现写作哲学呢");
  assert.equal(run.status,"completed",run.reason);
  assert.equal(run.toolCalls,20);
  const results=f.wire();
  for(let i=0;i<5;i++)assert.ok(results.some(text=>text.includes("page /"+i)));
});

test("OBS1 repair: malformed prior, offset and source cannot supply instructions",async t=>{
  const f=await fixture(t,"deepseek",[[fetch(),fetch()],[]]);
  const web=createWebFetch({mode:()=>mode,githubProxy:false,
    repository:async()=>{throw new UpstreamHttpError(403,true,undefined,60000);},
    document:async()=>{throw new UpstreamHttpError(404);}});
  const run=await f.start([web]).runTask(url+" 我自己的skills有没有体现写作哲学呢");
  const records=await f.store.readArchive(run.runId);
  const events=records.filter(r=>r.type==="tool.settled");
  assert.doesNotMatch(ToolActivity.replay(records,run.runId).lines[1]!,/Diagnostic unavailable/);
  const other="https://raw.githubusercontent.com/other/name/HEAD/README.md";
  for(const [index,patch] of [[1,{failure:"prior"}],[1,{raw:other}],[0,{raw:other}]] as const){
    const event=events[index]!,d=event.details as JsonObject,receipt=d.webRead as JsonObject;
    const readme={...receipt.readme as JsonObject,...patch};
    const altered=records.map(r=>r===event?{...r,details:{...d,webRead:{...receipt,readme}}}:r);
    const view=ToolActivity.replay(altered,run.runId);
    assert.match(view.lines[index]!,/Diagnostic unavailable/);
    assert.doesNotMatch(view.copyLines.join("\n"),/other\/name|earlier raw README/);
  }
});

test("OBS1 repair: only a verified raw page at the same offset supports reuse",async t=>{
  const raw="https://raw.githubusercontent.com/acme/docs/HEAD/README.md";
  const f=await fixture(t,"deepseek",[[fetch(raw),fetch()],[]]);
  const web=createWebFetch({mode:()=>mode,githubProxy:false,
    repository:async()=>{throw new UpstreamHttpError(403,true,undefined,60000);},
    document:async target=>({text:"raw evidence",finalUrl:target.href})});
  const run=await f.start([web]).runTask(url+" 我自己的skills有没有体现写作哲学呢");
  const records=await f.store.readArchive(run.runId);
  assert.match(ToolActivity.replay(records,run.runId).lines[1]!,/Use earlier raw README/);
  for(const change of ["blank","offset","source"]){
    const altered=structuredClone(records);
    const [first,second]=altered.filter(r=>r.type==="tool.settled");
    const page=JSON.parse(String(first!.text));
    if(change==="offset")(second!.details as {webRead:{readme:{offset:number}}}).webRead.readme.offset=12000;
    if(change==="source")page.source=(first!.details as {source:string}).source="https://docs.example.org/elsewhere";
    if(change==="blank")page.untrustedDocument=" ";
    first!.text=JSON.stringify(page);
    const view=ToolActivity.replay(altered,run.runId);
    assert.match(view.lines[1]!,/Diagnostic unavailable/);
    assert.doesNotMatch(view.copyLines.join("\n"),/Use earlier raw README/);
  }
});
