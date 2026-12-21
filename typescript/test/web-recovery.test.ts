import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { createWebFetch } from "../src/tools/web-fetch.ts";
import { fetchPublicDocument, UpstreamHttpError } from "../src/sandbox/native/network.ts";

const mode = () => "native-macos-public";
const url = "https://docs.example.org/path?x=2&x=1";
const api = "https://api.github.com/repos/example/docs";
const run = (tool: ReturnType<typeof createWebFetch>, target = url, signal = new AbortController().signal) =>
  tool.execute({arguments:{url:target}, signal, toolCallId:"source"});

test("ROUTE1 distinguishes exclusively synthetic DNS from literal and mixed denials", async () => {
  const answers = [["198.18.0.1","198.19.0.1"], ["198.19.0.1","10.0.0.1"], ["1.1.1.1","127.0.0.1"]];
  const tool = createWebFetch({mode, githubProxy:false, repository:async()=>assert.fail(),
    document:(source, signal)=>fetchPublicDocument(source, signal, async()=>answers.shift()!)});
  assert.equal((await run(tool)).failure?.code,"synthetic_dns");
  for (const target of [url, url, "https://198.18.0.2/"])
    assert.equal((await run(tool,target)).failure?.code,"destination_denied");
  assert.equal(answers.length,0);
});

test("RETRY1 one retry for an eligible public read, no extra successful-page reads", async () => {
  for (const source of [url, api+"/readme"]) {
    let attempts=0;
    const read = () => {
      if (++attempts===1) throw new UpstreamHttpError(503);
      return "public evidence";
    };
    const tool=createWebFetch({mode, githubProxy:false, repository:async()=>Buffer.from(read()),
      document:async target=>({text:read(),finalUrl:target.href})});
    const signal=new AbortController().signal;
    const result=await run(tool,source,signal);
    assert.equal(attempts,2);
    assert.match(JSON.stringify(result.content), /public evidence/);
    assert.match(JSON.stringify(await run(tool,source,signal)), /Already read/);
    assert.equal(attempts,2);
  }
});

const reset = () => Object.assign(Error("hidden path and headers"), {code:"ECONNRESET"});
const flush = () => new Promise<void>(resolve=>setImmediate(resolve));
function clock(t: import("node:test").TestContext) {
  t.mock.timers.enable({apis:["setTimeout","Date"],now:Date.UTC(2026,11,20)});
  t.mock.method(performance,"now",()=>Date.now());
  return async (ms: number) => { t.mock.timers.tick(ms); await flush(); };
}

test("BOUND1 deadline, abort and late settlement cannot schedule a third attempt or seed a page", async t => {
  const advance=clock(t);
  const signals: AbortSignal[]=[];
  const late: Array<(page:{text:string; finalUrl:string})=>void>=[];
  const tool=createWebFetch({mode,githubProxy:false,repository:async()=>assert.fail(),
    document:async (_,signal)=>{
      signals.push(signal);
      if (signals.length <= 2) return new Promise(resolve=>late.push(resolve));
      return {text:"fresh",finalUrl:url};
    }});
  const caller=new AbortController();
  const pending=run(tool,url,caller.signal);
  await advance(7499);
  assert.equal(signals[0]!.aborted,false);
  await advance(1);
  assert.equal(signals[0]!.aborted,true);
  await advance(99);
  assert.equal(signals.length,1);
  await advance(1);
  assert.equal(signals.length,2);
  await advance(7400);
  const result=await pending;
  assert.equal(result.failure?.code,"transport_timeout");
  assert.match(JSON.stringify(result.details),/timeout/);
  assert.equal(signals[1]!.aborted,true);
  for (const finish of late)finish({text:"stale",finalUrl:url});
  await advance(15_000);
  assert.equal(signals.length,2);
  assert.match(JSON.stringify(await run(tool,url,caller.signal)),/fresh/);
});

test("BOUND1 retry rechecks scope, cancellation and remaining budget during wait", async t => {
  const advance=clock(t);
  for (const stop of ["abort","scope","budget"]) {
    const caller=new AbortController();
    let reads=0, current=mode();
    const tool=createWebFetch({mode:()=>current,githubProxy:false,repository:async()=>assert.fail(),
      document:async()=>{reads++;throw reset();}});
    const pending=run(tool,url,caller.signal);
    await flush();
    if(stop==="abort")caller.abort();
    if(stop==="scope")current="native-macos-offline";
    await advance(stop==="budget" ? 15_000 : 100);
    const failed=await pending;
    assert.equal(failed.failure?.code,stop==="abort"?"cancelled":stop==="budget"?"transport_timeout":"destination_denied");
    assert.equal(reads,1);
    await advance(15_000);
    assert.equal(reads,1);
  }
});

test("RETRY1 respects Retry-After seconds and dates, blocks early repeats, ignores arbitrary strings", async t => {
  const advance=clock(t);
  for (const date of [true,false]){
    const started=Date.now();
    const timings:number[]=[];
    const tool=createWebFetch({mode,githubProxy:false,repository:async()=>assert.fail(),
      document:async()=>{
        timings.push(Date.now()-started);
        if (timings.length===1)throw new UpstreamHttpError(429,true,date?new Date(started+1000).toUTCString():"1");
        return {text:"allowed",finalUrl:url};
      }});
    const pending=run(tool);
    await flush();
    await advance(999);
    assert.deepEqual(timings,[0]);
    await advance(1);
    assert.match(JSON.stringify(await pending),/allowed/);
    assert.deepEqual(timings,[0,1000]);
  }
  const signal=new AbortController().signal;
  let reads=0;
  const tool=createWebFetch({mode,githubProxy:false,repository:async()=>assert.fail(),
    document:async()=>{reads++;throw new UpstreamHttpError(429,true,reads===1?"45":"SECRET");}});
  const first=await run(tool,url,signal);
  assert.equal(first.failure?.code,"rate_limited");
  assert.match(JSON.stringify(first.details),/"waitSeconds":45/);
  await advance(44_999);
  assert.match(JSON.stringify(await run(tool,url,signal)),/"attempts":0/);
  assert.equal(reads,1);
  await advance(1);
  assert.doesNotMatch(JSON.stringify(await run(tool,url,signal)),/SECRET/);
  assert.equal(reads,2);
});

test("RETRY1 pre-response resets recover, unknown failures and responses cannot replay", async t => {
  const advance=clock(t);
  for (const fault of [reset(), new UpstreamHttpError(502),new UpstreamHttpError(504),Object.assign(Error(),{code:"ETIMEDOUT"})]) {
    let attempts=0;
    const tool=createWebFetch({mode,githubProxy:false,repository:async()=>assert.fail(),
      document:async source=>{
        assert.equal(source.href,url);
        if(++attempts===1)throw fault;
        return {text:"restored",finalUrl:source.href};
      }});
    const pending=run(tool);
    await flush();
    await advance(100);
    assert.match(JSON.stringify(await pending),/restored/);
    assert.equal(attempts,2);
  }
  for(const fault of [Error("timeout ECONNRESET HTTP 503"),new UpstreamHttpError(403),new UpstreamHttpError(429),
    new UpstreamHttpError(503,false,"bad"),Object.assign(Error(),{code:"CERT_HAS_EXPIRED"}),reset()]){
    let attempts=0;
    const tool=createWebFetch({mode,githubProxy:false,repository:async()=>assert.fail(),
      document:async (_url,_signal,_offset,observe)=>{
        attempts++;
        if("code" in fault && fault.code==="ECONNRESET")observe!("response");
        throw fault;
      }});
    const failed=await run(tool);
    assert.ok(failed.isError);
    assert.equal(attempts,1);
  }
});

test("RETRY1 no retry of repository overview, redirect chain or LICENSE fallback", async()=>{
  const reads:string[]=[];
  const tool=createWebFetch({mode,githubProxy:false,
    repository:async (_,part)=>{
      reads.push(part);
      throw new UpstreamHttpError(part==="license"?429:503);
    },
    document:async (target,_signal,_offset,observe)=>{
      reads.push(target.href);
      if(target.href===url){observe!("response");observe!("redirect");}
      throw new UpstreamHttpError(503);
    }});
  assert.ok((await run(tool,"https://github.com/example/docs")).isError);
  assert.ok((await run(tool,url)).isError);
  const fallback=await run(tool,api+"/license");
  assert.ok(fallback.isError);
  assert.match(JSON.stringify(fallback.details),/"fallback":429/);
  assert.deepEqual(reads,["metadata",url,"license","https://raw.githubusercontent.com/example/docs/HEAD/LICENSE"]);
});

test("ROUTE1 RETRY1 real HTTP parser, DNS revalidation and no retry past response headers", async t=>{
  // Substitute only the connection to the pinned public peer. No external network.
  const requests:string[]=[];
  const server=createServer((req,res)=>{
    requests.push(req.url!);
    if(req.url==="/partial") {
      res.writeHead(200,{"Content-Type":"text/plain","Content-Length":"300"});
      res.write("incomplete");
      setImmediate(()=>res.socket?.destroy());
    } else if(req.url==="/limit")res.writeHead(429,{"Retry-After":"32"}).end();
    else if(req.url==="/entry")res.writeHead(302,{Location:"/limit"}).end();
    else if(req.url==="/forbid")res.writeHead(403).end();
    else if(req.url==="/redirect")res.writeHead(302,{Location:"/unavailable"}).end();
    else if(req.url==="/unavailable")res.writeHead(502).end();
    else if(req.url==="/reset"&&requests.filter(p=>p==="/reset").length===1)req.socket!.destroy();
    else res.writeHead(200,{"Content-Type":"text/plain"}).end("received");
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const port=(server.address() as net.AddressInfo).port;
  const connect=net.connect;
  net.connect=((options:net.TcpNetConnectOpts)=>{
    assert.equal(options.host,"1.1.1.1");
    const socket=connect({...options,host:"127.0.0.1",port});
    Object.defineProperty(socket,"remoteAddress",{value:"1.1.1.1"});
    return socket;
  }) as typeof connect;
  syncBuiltinESMExports();
  t.after(()=>{net.connect=connect;syncBuiltinESMExports();server.closeAllConnections();server.close();});
  let dns=0;
  const tool=createWebFetch({mode,githubProxy:false,repository:async()=>assert.fail(),
    document:(target,signal,offset,observe)=>fetchPublicDocument(target,signal,async()=>{
      dns++;
      return target.pathname==="/unavailable" && dns===2?["127.0.0.1"]:["1.1.1.1"];
    },{offset,observe})});
  const get=(path:string)=>run(tool,"http://docs.example.org"+path);
  assert.equal((await get("/unavailable")).failure?.code,"destination_denied");
  assert.equal(dns,2);
  assert.match(JSON.stringify((await get("/reset")).content),/received/);
  assert.match(JSON.stringify((await get("/limit")).details),/"waitSeconds":32/);
  assert.equal((await get("/forbid")).failure?.code,"http_forbidden");
  assert.ok((await get("/partial")).isError);
  const redirect=await get("/redirect");
  assert.equal(redirect.failure?.code,"http_error");
  assert.match(JSON.stringify(redirect.details),/"redirects":1/);
  assert.deepEqual(requests,["/unavailable","/reset","/reset","/limit","/forbid","/partial","/redirect","/unavailable"]);
  for(const first of ["/entry","/limit"]){
    const signal=new AbortController().signal;
    const begin=requests.length;
    const request=(path:string)=>run(tool,"http://docs.example.org"+path,signal);
    assert.equal((await request(first)).failure?.code,"rate_limited");
    const held=await request(first==="/entry"?"/limit":"/entry");
    assert.equal(held.failure?.code,"rate_limited");
    assert.doesNotMatch(JSON.stringify(held),/docs.example.org|\/limit/);
    assert.deepEqual(requests.slice(begin),first==="/entry"?["/entry","/limit"]:["/limit","/entry"]);
    assert.match(JSON.stringify(await request("/limit?")),/received/);
  }
});

test("RETRY1 license rate limit selects the explicit raw fallback immediately", async()=>{
  const calls:string[]=[];
  const tool=createWebFetch({mode,githubProxy:false,
    repository:async(_,part)=>{calls.push(part);throw new UpstreamHttpError(429,true,"1");},
    document:async target=>{calls.push(target.href);return {text:"license",finalUrl:target.href};}});
  const result=await run(tool,api+"/license");
  assert.deepEqual(calls,["license","https://raw.githubusercontent.com/example/docs/HEAD/LICENSE"]);
  assert.match(JSON.stringify(result.content),/HTTP 429.*rate limited.*LICENSE/);
  assert.deepEqual(result.details && (result.details as {webRead:unknown}).webRead,{attempts:2,fallback:429});
});

test("RETRY1 raw and API waits stay separate across fallback and survive excessive delays", async t=>{
  const advance=clock(t);
  const raw="https://raw.githubusercontent.com/example/docs/HEAD/LICENSE";
  for (const delay of ["30","9007199254741","9".repeat(400)]) {
    const reads:string[]=[];
    const signal=new AbortController().signal;
    const tool=createWebFetch({mode,githubProxy:false,
      repository:async(_,part)=>{reads.push(part);throw new UpstreamHttpError(429,true,delay);},
      document:async source=>{
        reads.push(source.href);
        if(reads.length===2)throw new UpstreamHttpError(429,true,"1");
        return {text:"usable",finalUrl:source.href};
      }});
    const request=(target:string)=>run(tool,target,signal);
    assert.equal((await request(api+"/license")).failure?.code,"rate_limited");
    assert.equal((await request(raw)).failure?.code,"rate_limited");
    await advance(1050);
    assert.match(JSON.stringify(await request(raw)),/usable/);
    assert.equal((await request(api+"/license")).failure?.code,"rate_limited");
    assert.deepEqual(reads,["license",raw,raw]);
    await advance(28950);
    await request(api+"/license");
    assert.equal(reads.filter(r=>r==="license").length,delay==="30"?2:1);
  }
});

test("RETRY1 direct waits also guard LICENSE fallback and both directions of README and overview",async()=>{
  const raw="https://raw.githubusercontent.com/example/docs/HEAD/LICENSE", root="https://github.com/example/docs";
  const reads:string[]=[];
  const tool=createWebFetch({mode,githubProxy:false,
    repository:async(slug,part)=>{
      reads.push(part);
      if(part==="metadata")return Buffer.from(JSON.stringify({private:false,full_name:slug,description:"metadata retained"}));
      if(part==="license")throw new UpstreamHttpError(403);
      throw new UpstreamHttpError(429,true,"30");
    },document:async source=>{reads.push(source.href);throw new UpstreamHttpError(429,true,"30");}});
  const caller=new AbortController();
  await run(tool,raw,caller.signal);
  const blocked=await run(tool,api+"/license",caller.signal);
  assert.equal(blocked.failure?.code,"rate_limited");
  assert.deepEqual(reads,[raw,"license"]);
  for(const first of [root,api+"/readme"]){
    reads.length=0;
    const signal=new AbortController().signal;
    const a=await run(tool,first,signal);
    const b=await run(tool,first===root?api+"/readme":root,signal);
    assert.match(JSON.stringify(first===root?a:b),/metadata retained/);
    assert.deepEqual(reads,first===root?["metadata","readme"]:["readme","metadata"]);
  }
});
