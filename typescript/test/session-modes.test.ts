import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCliArgs } from "../src/cli.ts";
import { SessionAuthorization, type ApprovalRequest } from "../src/runtime/authorization.ts";
import { createPanTrustedLocalTools } from "../src/tools/pan-trusted-local-tools.ts";
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenUrl } from "../src/tools/open-url.ts";
import { createWebFetch } from "../src/tools/web-fetch.ts";
import { FauxModelAdapter } from "../src/providers/faux/faux-model-adapter.ts";
import { GeneralAgentSession, RunArchiveStore } from "../src/index.ts";
import { ToolActivity } from "../src/tui/tool-activity.ts";
import { call, response } from "./pan-fixture.ts";

test("explicit launch policy is mutually exclusive with legacy delegation", () => {
 const parse = (...args:string[]) => parseCliArgs(["--kernel", "native", ...args]);
 assert.equal(parse().mode, "adaptive");
 for (const mode of ["strict", "adaptive", "auto", "full-access"]) {
  const selected = parse("--mode",mode);
  assert.equal(selected.mode, mode);
  assert.equal(selected.nativeSandbox, mode !== "full-access");
  for(const flags of [["--mode",mode],["--trusted-local"],["--session-auto"],["--session-tasks","test"],["--sandbox-root","/tmp/foo"],["--native-sandbox","--native-grant","http://127.0.0.1:8080"]])
   assert.throws(()=>parse("--mode",mode,...flags));
 }
 for(const mode of ["AUTO","FULL","", "trusted-local","--workspace"])assert.throws(()=>parse("--mode",mode));
 assert.throws(()=>parse("--mode","full-access","--native-sandbox"));
 assert.equal(parse("--trusted-local").mode,undefined);
 assert.equal(parse("--native-sandbox","--native-offline").nativeOffline,true);
});

test("strict approves each call. Host automatic approval never leaks to auto or adaptive", async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),"pan-mode-")));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 writeFileSync(join(root,"file.txt"),"demo");
 writeFileSync(join(root,".env"),"synthetic");
 for(const mode of ["strict","adaptive","auto","full-access"] as const){
  const requests: ApprovalRequest[]=[];
  const auth = new SessionAuthorization({mode,approval:async r=>{ requests.push(r);return {requestId:r.requestId,decision:"allow-once"}; }});
  const tools=createPanTrustedLocalTools(root).tools;
  const invoke=(name:string,args:Record<string,string>)=>auth.wrap(tools.find(t=>t.name===name)!,()=>"run").execute({toolCallId:"id",arguments:args,signal:new AbortController().signal});
  await invoke("read",{path:"file.txt"});
  await invoke("read",{path:".env"});
  await invoke("bash",{command:"pwd"});
  assert.deepEqual(requests.map(r=>r.reason),[...(mode==="strict"?["ordinary_workspace_file"]:[]),"protected_path",...(mode==="full-access"?[]:["shell_host_authority"])]);
  auth.close();
 }
});


const steam = "https://store.steampowered.com/search/?tags=4231%2C4236&os=mac";
const native = "native-macos-public";
function browserCall(url:string, id="c", signal=new AbortController().signal) {
 return {arguments:{url},toolCallId:id,signal};
}

test("host handoff rejects invalid targets even on direct invocation and rejects extra fields",async()=>{
 const tool=createOpenUrl("/",()=>native,async()=>assert.fail());
 for(const url of ["", "example.com", "foo:payload", "file:///etc/passwd", "https:example.com", "http:///example.com",
  "http://localhost", "http://printer.local","http://0x7f000001","http://127.1","http://10.0.0.1","http://192.168.1.1",
  "http://[::1]","http://[::ffff:7f00:1]","http://169.254.1.2","http://[fe80::1]","http://2130706433","https://svc.internal",
  "https://example.com/%0a","https://example.com/#\u001b","https://example.com/%ff","https://example.com/%zz",
  "https://example.com:0","https://127.0.0.1.example.com@localhost","https://user:secret@example.com/",
  "https://example.com\\@evil.org", "https://%65xample.com", "http://@example.com","https://example.com/?\u202e"]){
  assert.equal(tool.validate({url}).ok,false,url);
  assert.equal((await tool.execute(browserCall(url))).failure?.code,"invalid_input",url);
 }
 assert.equal(tool.validate({url:steam,application:"helper"}).ok,false);
 assert.equal((await tool.execute(browserCall(steam))).failure?.code,"approval_invalidated");
});

test("host handoff uses exact URL data, isolated from shell trust and protected from duplicate dispatch",async()=>{
 for(const mode of ["adaptive","auto","full-access"] as const){
  const approvals:string[]=[],launches:string[]=[];
  const auth=new SessionAuthorization({mode,approval:async request=>{
   approvals.push(request.target);
   return {requestId:request.requestId,decision:"allow-once"};
  }});
  const tool=auth.wrap(createOpenUrl("/",()=>mode==="full-access"?mode:native,async(file,args,options)=>{
   assert.equal(file,process.platform==="darwin"?"/usr/bin/open":"/usr/bin/gio");
   assert.equal(options.shell,false);
   assert.equal(options.cwd,"/");
   assert.equal(options.env.PATH,"/usr/bin:/bin");
   for(const key of ["BROWSER","NODE_OPTIONS","DEEPSEEK_API_KEY","LD_PRELOAD"]) assert.equal(options.env[key],undefined);
   launches.push(args.at(-1)!);
   assert.equal(args.length,process.platform==="darwin"?1:2);
  }),()=>"run");
  const links=[steam,"https://example.org/?q=$(id);x=1&lang=en"];
  for(const url of links){
   const result=await tool.execute(browserCall(url,url===steam?"a":"b"));
   assert.ok(!result.isError);
   assert.ok(!JSON.stringify(result).includes(url));
   assert.equal((await tool.execute(browserCall(url,"repeated"))).failure?.code,"approval_invalidated");
  }
  assert.deepEqual(launches,links);
  assert.deepEqual(approvals,mode==="full-access"?[]:links);
 }
});

test("denial, strict, fallback, stale policy and cancellation stop execution",async()=>{
 for(const scenario of ["deny","strict","settings","id","abort","fallback","revoke","no-channel","trust-shell","offline"]){
  let launches=0,prompts=0,boundary=scenario==="offline"?"native-linux-offline":native;
  const controller=new AbortController();
  const auth=new SessionAuthorization({mode:scenario==="strict"?"strict":scenario==="settings"?"full-access":"auto",
   permissions:{deny:scenario==="settings"?["open_url"]:[]},
   approval:scenario==="no-channel"?undefined:async request=>{
    prompts++;
    if(scenario==="abort")controller.abort();
    if(scenario==="revoke")auth.revoke();
    if(scenario==="fallback")boundary="host-fallback";
    return {requestId:scenario==="id"?"stale":request.requestId,
     decision:scenario==="deny"?"deny":scenario==="trust-shell"?"trust-shell":"allow-once"};
   }});
  const tool=auth.wrap(createOpenUrl("/",()=>boundary,async()=>launches++),()=>"run");
  const result=await tool.execute(browserCall(steam,"once",controller.signal));
  assert.equal(result.failure?.effect,"none",scenario);
  assert.equal(launches,0,scenario);
  assert.equal(prompts,["strict","settings","no-channel","offline"].includes(scenario)?0:1,scenario);
 }
});

test("launcher failure is uncertain, secret-free and never retried",async()=>{
 let attempts=0;
 const tool=new SessionAuthorization({mode:"full-access"}).wrap(createOpenUrl("/",()=>"full-access",async()=>{
  attempts++;throw Error("private canary");
 }),()=>"run");
 const result=await tool.execute(browserCall(steam));
 assert.equal(result.failure?.effect,"unknown");
 assert.equal(result.failure?.code,"browser_failed");
 assert.doesNotMatch(JSON.stringify(result),/canary|steampowered/);
 assert.ok((await tool.execute(browserCall(steam,"again"))).isError);
 assert.equal(attempts,1);
});

test("ordinary file creation is bound to the correct backend, independent of protected siblings",async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),"pan-policy-")));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 writeFileSync(join(root,"secret"),"before");
 for(const mode of ["full-access","auto"] as const){
  const tool=createPanTrustedLocalTools(root,{},undefined,undefined,mode==="auto"?()=>"verified":undefined).tools.find(tool=>tool.name==="write")!;
  const auth=new SessionAuthorization({mode,protectedPaths:["secret"]});
  const invoke=(path:string)=>auth.wrap(tool,()=>"run").execute({arguments:{path,content:"ok"},signal:new AbortController().signal,toolCallId:"write"});
  assert.equal((await invoke(mode+".ts")).isError,false);
  for(const path of ["secret",".env","key.pem","id_rsa","../not-workspace"])
    assert.equal((await invoke(path)).isError,true,path);
 }
});

test("strict rejects shell trust and requires consent before every web read",async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),"pan-strict-")));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 let prompts=0,reads=0;
 const auth=new SessionAuthorization({mode:"strict",approval:async r=>{
  prompts++;return {requestId:r.requestId,decision:r.tool==="bash"?"trust-shell":"deny"};
 }});
 const web=auth.wrap(createWebFetch({mode:()=>native,document:async()=>{reads++;throw Error();},repository:async()=>assert.fail(),githubProxy:false}),()=>"run");
 const bash=auth.wrap(createPanTrustedLocalTools(root).tools.find(t=>t.name==="bash")!,()=>"run");
 for(let i=0;i<2;i++){
  assert.equal((await web.execute(browserCall(steam))).failure?.code,"approval_denied");
  assert.equal((await bash.execute({arguments:{command:"pwd"},toolCallId:"s",signal:new AbortController().signal})).failure?.code,"approval_invalidated");
 }
 assert.deepEqual([prompts,reads,auth.shellTrusted],[4,0,false]);
});


test("tool profiles, comparison confinement and redacted launcher replay follow each active execution boundary",async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),"pan-boundary-")));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const archiveStore=await RunArchiveStore.open(join(root,"archives"));
 for(const boundary of ["full-access",native,"native-linux-public","host-fallback","native-linux-offline","sandbox"]){
  const full = boundary==="full-access";
  const browser = full || boundary.endsWith("-public");
  const marker="https://example.com/?source=private-query-canary";
  const invoke=(id:string)=>response(call("open_url",{url:marker},{id}),{stopReason:"tool_calls"});
  const adapter=new FauxModelAdapter([invoke("one"),response("done"),invoke("two"),response("done"),
   response("read only"),response("read only"),response("ordinary")]);
  let starts=0,approvals=0;
  const mode=full?"full-access":"adaptive";
  const tools=[...createPanTrustedLocalTools(root).tools,
   createWebFetch({mode:()=>boundary,document:async()=>assert.fail(),repository:async()=>assert.fail(),githubProxy:false}),
   createOpenUrl(root,()=>boundary,async()=>{starts++;})];
  const session=new GeneralAgentSession({kernel:"native",adapter,tools,systemPrompt:"Fixture",
   authorization:{mode,approval:async r=>{approvals++;return {requestId:r.requestId,decision:"allow-once"};}},
   trustedLocalWorkspace:full?root:undefined,
   executionBoundary:full?undefined:{identity:{executionMode:boundary},async start(){},async stop(){},cancel(){}},
   repository:{native:!full,proxy:false,read:async()=>assert.fail()},
   memory:{archiveStore,runbook:async()=>({content:"",revision:"sha256:"+"a".repeat(64)})}});
  try{
   for(const task of ["Find me a page and open it","帮我打开 "+steam]){
    const run=await session.runTask(task);
    assert.equal(run.status,"completed",boundary);
    const records=await archiveStore.readArchive(run.runId);
    assert.doesNotMatch(JSON.stringify(records),/private-query-canary/);
    const view=ToolActivity.replay(records,run.runId);
    assert.match(view.settledSummary,browser?/Launcher accepted.*unverified/:/1 failed/);
   }
   assert.equal(starts,browser?2:0);
   assert.equal(approvals,browser&&!full?2:0);
   const names=(index:number)=>adapter.state.requests[index]!.context.tools.map(t=>t.name);
   for(const i of [0,2]){
    assert.equal(names(i).includes("open_url"),browser);
    assert.equal(names(i).includes("web_fetch"),browser);
   }
   if(browser){
    await session.runTask("Which license does https://github.com/cli/cli use?");
    await session.runTask("Compare @notes.md with https://github.com/cli/cli");
    assert.deepEqual(names(4),["web_fetch"]);
    assert.deepEqual(names(5),["read","web_fetch"]);
    await session.runTask("Zeige die Website im Browser");
    assert.equal(names(6).includes("open_url"),!full);
   }
  }finally{await session.close();}
 }
});
