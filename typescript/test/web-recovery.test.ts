import childProcess from "node:child_process";
import { promisify } from "node:util";
import tls from "node:tls";
import http from "node:http";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { discoverSystemProxy, parseSystemProxy } from "../src/sandbox/native/system-proxy.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { createWebFetch } from "../src/tools/web-fetch.ts";
import { fetchPublicDocument, fetchRepositoryPart, UpstreamHttpError } from "../src/sandbox/native/network.ts";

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
    if(req.url==="/repos/example/docs"){
      res.writeHead(403,{"X-RateLimit-Remaining":"0","X-RateLimit-Resource":"core",
        "X-RateLimit-Reset":String(Math.ceil(Date.now()/1000)+120),"Retry-After":"25"}).end();
    } else if(req.url==="/repos/example/conflict"){
      res.writeHead(403,{"X-RateLimit-Remaining":["0","1"],"X-RateLimit-Reset":"9999999999"}).end();
    } else if(req.url==="/partial") {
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
  // Exercise Node's header parser over that same loopback peer. Only TLS
  // establishment is stubbed so the reader can address a GitHub HTTPS URL.
  const secure=tls.connect;
  tls.connect=((options:tls.ConnectionOptions)=>{
    const socket=Object.assign(options.socket!,{authorized:true});
    process.nextTick(()=>socket.emit("secureConnect"));
    return socket;
  }) as typeof tls.connect;
  syncBuiltinESMExports();
  t.after(()=>{tls.connect=secure;syncBuiltinESMExports();});
  const signal=new AbortController().signal;
  const begin=requests.length;
  const client=createWebFetch({mode,githubProxy:false,
    repository:(slug,part,s,observe)=>fetchRepositoryPart(slug,part,s,undefined,async()=>["1.1.1.1"],undefined,observe),
    document:(target,s,offset,observe)=>fetchPublicDocument(target,s,async()=>["1.1.1.1"],{offset,observe})});
  const prefix="https://api.github.com/repos/";
  assert.equal((await run(client,prefix+"example/conflict",signal)).failure?.code,"http_forbidden");
  const limited=await run(client,api,signal);
  assert.match(JSON.stringify(limited.details),/"waitSeconds":12[01]/);
  assert.equal((await run(client,prefix+"new/repo/contents/other?ref=head",signal)).failure?.code,"rate_limited");
  assert.deepEqual(requests.slice(begin),["/repos/example/conflict","/repos/example/docs"]);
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
    assert.deepEqual(reads,first===root?["metadata","readme",rawReadme]:["readme",rawReadme,"metadata"]);
  }
});

const vpnDoc = "https://raw.githubusercontent.com/example/docs/main/SKILL.md";
const disabled = "<dictionary> {\n  FTPPassive : 1\n  HTTPEnable : 0\n  HTTPSEnable : 0\n  SOCKSEnable : 0\n}\n";
const vpnIP = "198.19.0.4";
const networkRoute = `   route to: ${vpnIP}
destination: 128.0.0.0
       mask: 128.0.0.0
    gateway: 198.18.0.1
  interface: utun7
      flags: <UP,GATEWAY,DONE,STATIC,PRCLONING>
 recvpipe  sendpipe  ssthresh  rtt,msec    rttvar  hopcount      mtu     expire
       0         0         0         0         0         0      9000         0
`;
const cachedRoute = networkRoute.replace("128.0.0.0\n       mask: 128.0.0.0",vpnIP)
  .replace("GATEWAY,DONE,STATIC,PRCLONING","GATEWAY,HOST,DONE,WASCLONED,IFSCOPE,IFREF");

// Substitute only host effects. All policy decisions, retry and redirect
// handling, and tool receipts use the production code on either CI platform.
function vpnFixture(t: import("node:test").TestContext) {
  const original = {platform:process.platform, connect:net.connect, secure:tls.connect, get:http.get, exec:childProcess.execFile};
  const platform = (value:string)=>Object.defineProperty(process,"platform",{value});
  const calls = {route:[] as string[], dial:[] as string[], tls:[] as string[], get:[] as string[]};
  const state = {mode:mode(),settings:disabled,settingsWarning:"", ips:[vpnIP,"198.18.0.5"], peer:vpnIP, port:443, authorized:true,
    route:async (_s:AbortSignal)=>networkRoute, headers:{} as Record<string,string>, status:[200], redirect:vpnDoc, stderr:""};
  platform("darwin");
  childProcess.execFile = Object.assign(()=>assert.fail(),{[promisify.custom]:async (file:string,args:string[],options:import("node:child_process").ExecFileOptions)=>{
    assert.equal(options.cwd,"/");
    assert.deepEqual(options.env,{LC_ALL:"C"});
    assert.ok(options.timeout && options.timeout<=1500 && options.maxBuffer && options.maxBuffer<=65536 && !options.shell);
    if(file==="/usr/sbin/scutil") {
      assert.deepEqual(args,["--proxy"]);
      return {stdout:state.settings,stderr:state.settingsWarning};
    }
    calls.route.push(file);
    assert.equal(file,"/sbin/route");
    assert.deepEqual(args,["-n","get",vpnIP]);
    assert.ok(options.signal);
    return {stdout:await state.route(options.signal),stderr:state.stderr};
  }}) as unknown as typeof childProcess.execFile;
  net.connect = ((options:net.TcpNetConnectOpts)=>{
    calls.dial.push(options.host!);
    assert.equal(options.host,vpnIP); assert.equal(options.port,443); assert.equal(options.family,4);
    const socket = new net.Socket();
    Object.defineProperties(socket,{remoteAddress:{value:state.peer},remotePort:{value:state.port}});
    process.nextTick(()=>socket.emit("connect"));
    return socket;
  }) as typeof net.connect;
  tls.connect = ((options:tls.ConnectionOptions)=>{
    calls.tls.push(options.servername!);
    assert.equal(options.rejectUnauthorized,true);
    assert.equal(options.ca,tls.rootCertificates);
    assert.ok(options.checkServerIdentity?.("unrelated", {subjectaltname:"DNS:unrelated"} as tls.PeerCertificate));
    const socket = Object.assign(options.socket!,{authorized:state.authorized});
    process.nextTick(()=>socket.emit("secureConnect"));
    return socket;
  }) as typeof tls.connect;
  http.get = ((opts:http.RequestOptions)=>{
    calls.get.push(opts.hostname!);
    assert.equal((opts.headers as http.OutgoingHttpHeaders).Host,opts.hostname);
    const request = new EventEmitter();
    const response = Object.assign(Readable.from([Buffer.from("evidence")]),{
      statusCode:state.status.shift()??200, headers:{"content-type":"text/plain",location:state.redirect,...state.headers}});
    process.nextTick(()=>request.emit("response",response));
    return request;
  }) as typeof http.get;
  syncBuiltinESMExports();
  t.after(()=>{
    platform(original.platform); net.connect=original.connect; tls.connect=original.secure;
    http.get=original.get; childProcess.execFile=original.exec; syncBuiltinESMExports();
  });
  const resolve=async()=>state.ips;
  let transport="";
  const tool=createWebFetch({mode:()=>state.mode,githubProxy:false,repositoryTransport:()=>transport,
    repository:async (slug,part,s,observe)=>fetchRepositoryPart(slug,part,s,await discoverSystemProxy(s),resolve,t=>transport=t,observe),
    document:async(target,s,offset,observe)=>fetchPublicDocument(target,s,resolve,{offset,observe,system:await discoverSystemProxy(s)})});
  return {calls,state,platform,read:(url=vpnDoc,signal?:AbortSignal)=>run(tool,url,signal)};
}

test("VPN1 pins the selected numeric peer on network and cached host routes before GitHub TLS",async t=>{
  const {calls,state,read}=vpnFixture(t);
  for (const target of [vpnDoc,api,"https://github.com/example/docs?tab=code"]) {
    const reply=await read(target);
    assert.equal(reply.isError,undefined,JSON.stringify(reply));
    assert.equal((reply.details as Record<string,unknown>).transport,"macos-vpn");
    assert.deepEqual((reply.details as Record<string,unknown>).webRead,{attempts:1,sent:1});
    assert.doesNotMatch(JSON.stringify(reply),/198\.19|utun/);
    state.route=async()=>cachedRoute;
  }
  assert.deepEqual(calls.dial,[vpnIP,vpnIP,vpnIP]);
  assert.equal(calls.route.length,3);
  assert.deepEqual(calls.tls,["raw.githubusercontent.com","api.github.com","github.com"]);
  assert.deepEqual(calls.get,calls.tls);
});

test("DENY1 requires disabled proxies, exact GitHub HTTPS names and exclusively synthetic IPv4",async t=>{
  const {calls,state,read,platform}=vpnFixture(t);
  state.mode="native-macos-offline";
  assert.equal((await read()).failure?.code,"permission_denied");
  state.mode=mode();
  for(const target of [url,"http://github.com/", "https://github.com./","https://evilgithub.com/",
    "https://github.com.example.org/", "https://198.19.0.4/", "https://localhost/"]) assert.ok((await read(target)).isError);
  for(const ips of [[],["127.0.0.1"],["192.168.1.1"],["198.51.100.1"],[vpnIP,"1.1.1.1"],[vpnIP,"::1"],["::ffff:"+vpnIP]]) {
    state.ips=ips;
    assert.ok((await read()).isError);
  }
  state.ips=[vpnIP];
  platform("linux"); assert.ok((await read()).isError); platform("darwin");
  for(const settings of ["","<dictionary> {\n}", disabled.slice(0,-3),disabled+"garbage",
    ...["HTTPSEnable : 1","HTTPSEnable : 0","HTTPSEnable : nonsense","HTTPEnable : 1","SOCKSEnable : 1",
      "ProxyAutoConfigEnable : 1","ProxyAutoDiscoveryEnable : 1","ExceptionsList : <array> {\n    0 : *.githubusercontent.com\n  }",
      "HTTPSProxy : 127.0.0.1","unknown : 0"].map(line=>disabled.replace("}", "  "+line+"\n}"))]) {
    state.settings=settings;
    assert.ok((await read()).isError);
  }
  assert.deepEqual(calls,{route:[],dial:[],tls:[],get:[]});
});

test("DENY1 rejects malformed, conflicting, failed and non-tunnel route reports before dialing",async t=>{
  const {calls,state,read}=vpnFixture(t);
  for(const value of ["", "interface: utun7", networkRoute.slice(0,-12),networkRoute+"  interface: en0\n",
    networkRoute.replace(vpnIP,"198.19.0.5"),networkRoute.replace("128.0.0.0","0.0.0.0"),
    ...["en0","utun","utun7x","utun7\ninterface: utun7"].map(name=>networkRoute.replace("utun7",name)),
    ...["REJECT","BLACKHOLE","DOWN","UP,UP"].map(flag=>networkRoute.replace("UP",flag))]) {
    state.route=async()=>value;
    assert.equal((await read()).failure?.code,"synthetic_dns");
  }
  state.route=async()=>{throw Error("hidden");};
  assert.equal((await read()).failure?.code,"synthetic_dns");
  state.route=async()=>networkRoute;state.stderr="warning";
  assert.equal((await read()).failure?.code,"synthetic_dns");
  assert.deepEqual(calls.dial,[]);
});

test("VPN1 peer, port and certificate failures cannot send HTTP",async t=>{
  const {calls,state,read}=vpnFixture(t);
  state.peer="198.18.0.5"; assert.ok((await read()).isError);
  state.peer=vpnIP; state.port=444; assert.ok((await read()).isError);
  state.port=443; state.authorized=false; assert.ok((await read()).isError);
  assert.equal(calls.dial.length,3);assert.equal(calls.tls.length,1);
  assert.deepEqual(calls.get,[]);
});

test("LIFE1 changes of route on redirects and retries, API 403 and abort during verification",async t=>{
  const {calls,state,read}=vpnFixture(t);
  for(const status of [302,503]){
    let checks=0;
    state.status=[status];state.route=async()=>++checks===1?networkRoute:"";
    const reply=await read();
    assert.equal(reply.failure?.code,"synthetic_dns");
    assert.equal(checks,2);
    assert.match(JSON.stringify(reply.details),/"sent":1/);
  }
  state.status=[403];state.route=async()=>cachedRoute;
  assert.equal((await read(api)).failure?.code,"http_forbidden");
  const stop=new AbortController();
  state.route=async s=>{stop.abort();assert.ok(s.aborted);return networkRoute;};
  assert.equal((await read(vpnDoc,stop.signal)).failure?.code,"cancelled");
  await flush();
  assert.equal(calls.route.length,6);assert.equal(calls.dial.length,3);assert.equal(calls.get.length,3);
});

test("DENY1 redirects cannot carry tunnel approval into another destination or changed proxy state",async t=>{
  const {state,calls,read}=vpnFixture(t);
  for (const target of [url,"https://github.com:444/","https://github.com.example.org/",
    "https://198.19.0.4/","http://github.com/","https://127.0.0.1/"]) {
    state.status=[302];state.redirect=target;
    const before=calls.route.length;
    assert.ok((await read()).isError);
    assert.equal(calls.route.length,before+1);
    assert.equal(calls.dial.length,before+1);
    assert.equal(calls.get.length,before+1);
  }
  state.status=[302];state.redirect=vpnDoc;
  state.route=async()=>{state.settings=disabled.replace("HTTPEnable : 0","ProxyAutoConfigEnable : 1");return networkRoute;};
  assert.equal((await read()).failure?.code,"synthetic_dns");
  assert.equal(calls.dial.length,7);
});

test("LIFE1 delayed route checks share the invocation deadline and cannot dial after either timeout",async t=>{
  const {calls,state,read}=vpnFixture(t);
  const advance=clock(t);
  const pending:Array<{signal:AbortSignal; done:()=>void}>=[];
  state.route=signal=>new Promise(resolve=>pending.push({signal,done:()=>resolve(networkRoute)}));
  const result=read();
  await flush();
  await advance(7500);
  assert.equal(pending[0]!.signal.aborted,true);
  await advance(100);
  await advance(7400);
  assert.equal((await result).failure?.code,"transport_timeout");
  assert.equal(pending[1]!.signal.aborted,true);
  for (const task of pending) task.done();
  await flush();
  assert.equal(calls.route.length,2);
  assert.deepEqual(calls.dial,[]);
  assert.deepEqual(calls.get,[]);
});

const proxySettings = (exceptions:string) => `<dictionary> {
  HTTPSEnable : 1
  HTTPSProxy : 127.0.0.1
  HTTPSPort : 7890
  ExceptionsList : <array> {
    0 : ${exceptions}
  }
}
`;

test("RANGE1 short IPv4 proxy exceptions match the entire named subnet only",()=>{
  for (const pattern of ["169.254/16","*.local, 169.254/16, 10.0.0.0/8, ::1, fc00::/7, 127.0.0.1"]) {
    const system=parseSystemProxy(proxySettings(pattern));
    const full=parseSystemProxy(proxySettings(pattern.replace("169.254/16","169.254.0.0/16")));
    assert.deepEqual(system.endpoint,{host:"127.0.0.1",port:7890});
    assert.equal(system.limitation,undefined);
    assert.equal(system.proxiesDisabled,undefined);
    for (const name of ["169.254.0.0","169.254.1.2","169.254.255.255"]) assert.ok(system.bypass(name),name);
    for (const name of ["169.253.255.255","169.255.0.0","github.com","api.github.com","raw.githubusercontent.com"])
      assert.equal(system.bypass(name),false,name);
    for (const name of ["machine.local","10.0.0.1","[::1]","fd00::1","127.0.0.1"])
      assert.equal(system.bypass(name),full.bypass(name),name);
  }
  const system=parseSystemProxy(proxySettings("10/8,192.168.0/24"));
  for (const name of ["10.255.255.255","192.168.0.255"]) assert.ok(system.bypass(name),name);
  for (const name of ["11.0.0.0","192.168.1.0"]) assert.equal(system.bypass(name),false,name);
});

test("RANGE1 invalid shorthand invalidates the proxy and cannot authorize a VPN dial",async t=>{
  const {state,calls,read}=vpnFixture(t);
  for (const invalid of ["169.254/15","169.254/17","169.254/016","169.254/+16","169.254/16/","169.254/",
    "169.254./16","169..254/24",".254/16","0169.254/16","169.01/16","-1.254/16","169.256/16",
    "169.0xfe/16","::ffff:169.254/16","10/0","10/08","192.168.1/16","169.254/16,"]) {
    state.settings=proxySettings("*.local,169.254/16,"+invalid);
    const system=parseSystemProxy(state.settings);
    assert.equal(system.endpoint,undefined,invalid);
    assert.equal(system.proxiesDisabled,undefined,invalid);
    assert.equal(system.limitation,"unsupported macOS proxy bypass pattern",invalid);
    assert.equal((await read()).failure?.code,"synthetic_dns",invalid);
  }
  assert.deepEqual(calls,{route:[],dial:[],tls:[],get:[]});
});

test("DENY1 scutil warnings preserve proxy CONNECT and bypass but never authorize synthetic routing",async t=>{
  const {state,calls,read}=vpnFixture(t);
  const connects:string[]=[];
  const proxy=createServer();
  proxy.on("connect",(req,socket)=>{
    connects.push(req.url!);
    socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n");
  });
  proxy.listen(0,"127.0.0.1");
  await once(proxy,"listening");
  t.after(()=>new Promise<void>(done=>proxy.close(()=>done())));
  const port=(proxy.address() as net.AddressInfo).port;
  const settings=`<dictionary> {
  HTTPSEnable : 1
  HTTPSProxy : 127.0.0.1
  HTTPSPort : ${port}
}
`;
  const publicIP="140.82.114.4";
  net.connect=((options:net.TcpNetConnectOpts):net.Socket=>{
    calls.dial.push(options.host!+":"+options.port);
    throw Error("stopped before direct connection");
  }) as typeof net.connect;
  syncBuiltinESMExports();
  for(const warning of ["","warning\n"]){
    state.settingsWarning=warning;
    state.settings=settings;
    state.ips=[publicIP];
    connects.length=0;calls.dial.length=0;
    assert.equal((await read()).failure?.code,"proxy_failed");
    assert.deepEqual(connects,[publicIP+":443"]);
    assert.deepEqual(calls.dial,[]);
    state.settings=settings.replace("}","  ExceptionsList : <array> {\n    0 : *.githubusercontent.com\n  }\n}");
    assert.equal((await read()).failure?.code,"transport_error");
    assert.deepEqual(calls.dial,[publicIP+":443"]);
    assert.deepEqual(connects,[publicIP+":443"]);
    state.ips=[vpnIP];
    assert.equal((await read()).failure?.code,"synthetic_dns");
    assert.deepEqual(calls.dial,[publicIP+":443"]);
    assert.deepEqual(connects,[publicIP+":443"]);
  }
  state.settings=disabled;
  state.settingsWarning="warning\n";
  connects.length=0;calls.dial.length=0;
  assert.equal((await read()).failure?.code,"synthetic_dns");
  assert.deepEqual(calls.dial,[]);
  assert.deepEqual(connects,[]);
  assert.deepEqual(calls.route,[]);
  assert.deepEqual(calls.get,[]);
});

const root = "https://github.com/example/docs";
const rawReadme = "https://raw.githubusercontent.com/example/docs/HEAD/README.md";

test("HEALTH1 public GitHub core quota follows actual HTTPS targets and expires monotonically",async t=>{
  const advance=clock(t);
  const {calls,state,read}=vpnFixture(t);
  const signal=new AbortController().signal;
  const other="https://api.github.com/repos/other/repo";
  state.status=[403];
  state.headers={"x-ratelimit-remaining":"0","x-ratelimit-reset":String(Date.now()/1000+35),"retry-after":"20"};
  const first=await read(api,signal);
  assert.equal(first.failure?.code,"rate_limited");
  assert.match(JSON.stringify(first.details),/"waitSeconds":35/);
  for(const href of [other,other+"/contents/a?ref=a",other+"/license",api+"?",api+"/issues/1",
      "https://API.GITHUB.COM:443/%72epos%2Fother%2Frepo",other.replace("repos","REPOS/")]){
    assert.equal((await read(href,signal)).failure?.code,"rate_limited",href);
  }
  assert.equal(calls.get.length,1);
  state.status=[302];state.redirect=other;
  assert.equal((await read(vpnDoc,signal)).failure?.code,"rate_limited");
  assert.equal(calls.get.length,2);
  for(const href of [vpnDoc,"https://api.github.com/search/repositories?q=demo","https://api.github.com/graphql"])
    assert.equal((await read(href,signal)).isError,undefined);
  assert.equal((await read(api)).isError,undefined);
  await advance(34999);
  assert.equal((await read(other,signal)).failure?.code,"rate_limited");
  await advance(1);
  assert.equal((await read(other,signal)).isError,undefined);
  assert.equal(calls.get.length,7);
});

test("HEALTH1 reject false quota hints and use a bounded hold on missing or implausible resets",async t=>{
  const advance=clock(t);
  const {state,read,calls}=vpnFixture(t);
  const other=api+"/contents/test";
  for(const [href,remaining,resource] of [[api,"1","core"],[api,"0, 1","core"],[api,"0","search"],[vpnDoc,"0","core"]] as const) {
    const signal=new AbortController().signal;
    state.status=[403];
    state.headers={"x-ratelimit-remaining":remaining,"x-ratelimit-reset":String(Date.now()/1000+80),"x-ratelimit-resource":resource};
    await read(href,signal);
    assert.equal((await read(other,signal)).isError,undefined);
  }
  for(const reset of [undefined,"NaN","9999999999999999999","9, 10",String(Date.now()/1000-10)]) {
    const signal=new AbortController().signal;
    state.status=[429];
    state.headers={"x-ratelimit-remaining":"0",...(reset?{"x-ratelimit-reset":reset}:{})};
    const before=calls.get.length;
    await read(api,signal);
    await advance(59999);
    assert.equal((await read(other,signal)).failure?.code,"rate_limited");
    await advance(1);
    assert.equal((await read(other,signal)).isError,undefined);
    assert.equal(calls.get.length-before,2);
  }
  const signal=new AbortController().signal;
  state.status=[429];state.headers={"x-ratelimit-remaining":"0","retry-after":"75","x-ratelimit-reset":String(Date.now()/1000+15)};
  await read(api,signal);
  await advance(74999);
  assert.equal((await read(other,signal)).failure?.code,"rate_limited");
  await advance(1);
  assert.equal((await read(other,signal)).isError,undefined);
});

test("FALL1 same-call README, one accepted raw window across aliases, no fallback redirect",async t=>{
  const advance=clock(t);
  const {state,read,calls}=vpnFixture(t);
  state.headers={"x-ratelimit-remaining":"0","x-ratelimit-reset":String(Date.now()/1000+30)};
  state.status=[403,200];
  const signal=new AbortController().signal;
  const first=await read(root,signal);
  assert.equal(first.isError,undefined,JSON.stringify(first));
  assert.match(JSON.stringify(first.content),/metadata unavailable/i);
  assert.match(JSON.stringify(first.content),/HEAD\/README.md/);
  for(const href of [api+"/readme",rawReadme,root])await read(href,signal);
  assert.deepEqual(calls.get,["api.github.com","raw.githubusercontent.com"]);
  await advance(30000);
  await read(api,signal);
  assert.equal(calls.get.length,3);
  state.status=[429,302];state.redirect=vpnDoc;
  assert.ok((await read(api+"/readme")).isError);
  assert.equal(calls.get.length,5);
  state.status=[403];
  state.headers={};
  assert.equal((await read(root)).failure?.code,"http_forbidden");
  assert.equal(calls.get.length,6);
});

test("FALL1 cancellation and original deadline include the raw read, late text cannot seed a page",async t=>{
  const advance=clock(t);
  for(const cancelled of [false,true]){
    const caller=new AbortController();
    let finish!:()=>void, active!:AbortSignal;
    const sends:string[]=[];
    const tool=createWebFetch({mode,githubProxy:false,
      repository:async(_,part)=>{sends.push(part);throw new UpstreamHttpError(429);},
      document:async(target,signal)=>{
        active=signal;sends.push(target.href);
        return new Promise(resolve=>{finish=()=>resolve({text:"late",finalUrl:target.href});});
      }});
    const task=run(tool,root,caller.signal);
    await advance(14999);
    assert.equal(active.aborted,false);
    if(cancelled)caller.abort();else await advance(1);
    assert.equal((await task).failure?.code,cancelled?"cancelled":"transport_timeout");
    assert.ok(active.aborted);
    finish();await advance(1000);
    assert.deepEqual(sends,["metadata",rawReadme]);
  }
});

test("FALL1 a recovered API can replace an alternate without invalidating accepted raw pages",async t=>{
  const advance=clock(t);
  const {state,read,calls}=vpnFixture(t);
  state.headers={"x-ratelimit-remaining":"0","x-ratelimit-reset":String(Date.now()/1000+5)};
  state.status=[403,200,200];
  const signal=new AbortController().signal;
  const request=()=>read(api+"/readme",signal);
  assert.match(JSON.stringify((await request()).content),/HEAD\/README.md/);
  await advance(4999);
  assert.match(JSON.stringify((await request()).content),/Already read/);
  await advance(1);
  const recovered=await request();
  assert.equal(recovered.isError,undefined);
  assert.doesNotMatch(JSON.stringify(recovered.content),/Already read|HEAD\/README/);
  assert.match(JSON.stringify((await read(rawReadme,signal)).content),/Already read/);
  assert.deepEqual(calls.get,["api.github.com","raw.githubusercontent.com","api.github.com"]);
});

test("FALL1 OBS1 repair: only a reader deadline can salvage validated metadata",async t=>{
  const advance=clock(t);
  for(const cancel of [false,true]){
    const caller=new AbortController();
    const sent:string[]=[];
    let active!:AbortSignal;
    const web=createWebFetch({mode,githubProxy:false,
      repository:async(slug,part,_,observe)=>{
        sent.push(part);observe?.("send");
        if(part==="metadata")return Buffer.from(JSON.stringify({full_name:slug,private:false,description:"usable metadata"}));
        throw new UpstreamHttpError(403,true,undefined,60000);
      },document:async(source,s,_,observe)=>{
        active=s;sent.push(source.href);observe?.("send");
        return new Promise((_,reject)=>s.addEventListener("abort",()=>reject(s.reason)));
      }});
    const pending=run(web,root,caller.signal);
    await advance(0);await advance(14999);
    assert.equal(active.aborted,false);
    if(cancel)caller.abort();else await advance(1);
    const result=await pending;
    assert.ok(active.aborted);
    assert.deepEqual(sent,["metadata","readme",rawReadme]);
    if(cancel){
      assert.equal(result.failure?.code,"cancelled");
      assert.doesNotMatch(JSON.stringify(result.content),/usable metadata|Metadata retained/);
    } else {
      assert.equal(result.isError,undefined);
      const block=result.content[0]!;
      assert.ok(block.type==="text");
      const body=JSON.parse(block.text);
      assert.equal(body.source,api);
      assert.match(body.untrustedDocument,/usable metadata/);
      assert.match(body.notice,/transport_timeout/);
      assert.deepEqual([body.attempts,body.sent],[3,3]);
    }
  }
});
