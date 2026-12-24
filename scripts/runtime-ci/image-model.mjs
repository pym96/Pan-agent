// Offline installed CLI only. Record the synthetic request after real adapter
// serialization. Plain test data and generated images are the only inputs.
import {appendFileSync} from "node:fs";
import child from "node:child_process";
import {syncBuiltinESMExports} from "node:module";
import {EventEmitter} from "node:events";
import {Writable} from "node:stream";

const original = child.execFile;
child.execFile = new Proxy(original,{apply(target,receiver,parameters) {
  const [file,args,options,done] = parameters;
  if (process.env.PAN_REAL_OCR || !["/usr/bin/osascript","/usr/bin/tesseract"].includes(file))
    return Reflect.apply(target,receiver,parameters);
  const proc = new EventEmitter();
  proc.stdin = new Writable({write(bytes,_encoding,callback) {
    if (!bytes.subarray(1,4).equals(Buffer.from("PNG")) || options.shell || !args.includes(file.endsWith("osascript")?"JavaScript":"stdin"))
      throw Error("unexpected OCR request");
    callback();
    const result=process.env.PAN_SYNTHETIC_OCR;
    queueMicrotask(()=>done(result==="fail"?Error("missing"):null,result));
  }});
  return proc;
}});
syncBuiltinESMExports();

globalThis.fetch = async (url, init) => {
  if (!["https://api.kimi.com/coding/v1/chat/completions","https://api.deepseek.com/chat/completions"].includes(String(url)))
    throw Error("unexpected test request");
  const body=JSON.parse(init.body);
  appendFileSync(process.env.PAN_TEST_MODEL_LOG,JSON.stringify(body)+"\n");
  const content=body.messages.at(-1).content;
  if (content[0]?.text==="Reject this") return new Response(JSON.stringify(content),{status:400});
  const chunk=(delta,finish_reason=null)=>"data: "+JSON.stringify({id:"mock-id",object:"chat.completion.chunk",
    created:1,model:body.model,choices:[{index:0,delta,finish_reason}],
    usage:finish_reason?{prompt_tokens:2,completion_tokens:3,total_tokens:5,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:2}:null})+"\n\n";
  const answer=content[0]?.text==="Echo this" ? content[1].image_url.url : "Offline response";
  return new Response(chunk({role:"assistant",content:answer})+chunk({},"stop")+"data: [DONE]\n\n",
   {headers:{"content-type":"text/event-stream"}});
};
