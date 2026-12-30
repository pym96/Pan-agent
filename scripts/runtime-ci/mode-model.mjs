// Preload in the installed process only. Intercept desktop handoffs before
// importing Pan. Never invoke an actual browser or a model service.
import child from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { appendFileSync } from "node:fs";
import { promisify } from "node:util";

const original=child.execFile;
function intercept(file, args, options, callback) {
  if (file !== "/usr/bin/open" && file !== "/usr/bin/gio")
    return original(file,args,options,callback);
  appendFileSync(process.env.PAN_LAUNCH_LOG,JSON.stringify({file,args,cwd:options.cwd,
    shell:options.shell,envKeys:Object.keys(options.env)})+"\n");
  const failure=args.at(-1).includes("/failed") ? Error("private-launcher-canary") : null;
  callback(failure,"","");
}
const stub=promisify(intercept);
const real=promisify(original);
intercept[promisify.custom]=(file,...args)=>
  file==="/usr/bin/open"||file==="/usr/bin/gio" ? stub(file,...args) : real(file,...args);
child.execFile=intercept;
syncBuiltinESMExports();

await import("./mcp-tui-model.mjs");

// Let the PTY observe a real in-flight exchange and enqueue before its SSE
// reply. The underlying offline fixture proposes a read that must be skipped.
const offline=globalThis.fetch;
const {existsSync,writeFileSync}=await import("node:fs");
const {setTimeout:pause}=await import("node:timers/promises");
globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(init.body);
  const content=body.messages.at(-1).content;
  if(body.max_tokens){
    appendFileSync(process.env.PAN_TEST_MODEL_LOG,JSON.stringify(body)+"\n");
    const {input}=JSON.parse(content);
    const gate=process.env.PAN_TURN_GATE+".intent";
    writeFileSync(gate+".started","");
    for(let i=0;i<1000&&!existsSync(gate);i++)await pause(10,undefined,{signal:init.signal});
    if(!existsSync(gate))throw Error("intent fixture timed out");
    const label=input==="Read marker differently"?"steer":"ambiguous";
    const chunk={id:"route",object:"chat.completion.chunk",model:body.model,created:1,
      choices:[{index:0,delta:{role:"assistant",content:label},finish_reason:"stop"}],
      usage:{prompt_tokens:2,completion_tokens:3,prompt_cache_hit_tokens:0,total_tokens:5}};
    return new Response("data: "+JSON.stringify(chunk)+"\n\ndata: [DONE]\n\n");
  }
  if(content==="Read marker original"){
    const gate=process.env.PAN_TURN_GATE;
    writeFileSync(gate+".started","");
    for(let i=0;i<1500&&!existsSync(gate);i++)await pause(10,undefined,{signal:init.signal});
    if(!existsSync(gate))throw Error("turn fixture timed out");
  }
  return offline(url,init);
};
