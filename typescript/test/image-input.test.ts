import { test } from "node:test";
import assert from "node:assert/strict";
import { PanKimiModelAdapter } from "../src/index.ts";

import { mkdtemp, realpath, writeFile, symlink, link, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { inspectPng, maxPngBytes } from "../src/protocol/png.ts";
import { capturePng, imageDraft, imagePath } from "../src/input/image.ts";
import { ImageReview } from "../src/tui/image-review.ts";
import type { TuiOptions } from "../src/tui/tui.ts";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("Kimi chat completion carries a real PNG after the question", async () => {
  let wire;
  const adapter = new PanKimiModelAdapter(undefined, { transport: {async send(input) {
    wire = JSON.parse(input.body).messages[1].content;
    return {status:400, body:(async function*(){})()};
  }}});
  await adapter.exchange({sessionId:"offline", signal:new AbortController().signal,
    context:{systemPrompt:"test", tools:[], messages:[{role:"user",timestamp:0,
      content:[{type:"text",text:"Question"},{type:"image",data:png,mediaType:"image/png"}]}]}});
  assert.deepEqual(wire,[{type:"text",text:"Question"},{type:"image_url",image_url:{url:"data:image/png;base64,"+png}}]);
});

const bytes = Buffer.from(png,"base64");
test("a path proposal is local, explicit and unambiguous",()=>{
  const path="/var/folders/a/b/T/Agent Shot.png", prompt="图上写了什么？";
  for (const spelling of [path,'"'+path+'"',path.replace(" ","\\ "),":image "+path])
    assert.deepEqual(imageDraft(spelling+" "+prompt),{path,prompt});
  for (const text of ["ask about "+path,"https://example.org/shot.png hello","plain text","read /tmp/foo.png"])
    assert.equal(imageDraft(text),undefined);
  for (const text of ["relative.png","/a/../b.png","/.ssh/shot.png","/a/shot.jpg","/a/shot\u202e.png","/a//b.png"])
    assert.throws(()=>imagePath(text));
  assert.equal(imagePath(path),process.platform==="darwin"?"/private"+path:path);
});

test("only bounded regular PNGs, no symlinks, hardlinks, protected targets or revoked reads",async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),"image-probe-")));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const subdir=join(dir,"sub");
  await mkdir(subdir);
  const shot=join(subdir,"Agent Shot.png");
  await writeFile(shot,bytes);
  const signal=new AbortController().signal;
  const read=(path:string, limit=1024, protectedPaths:string[]=[])=>capturePng(
    {path,prompt:"read"},dir,{home:dir,protectedPaths},limit,signal);
  await assert.rejects(read(shot,bytes.length-1));
  await assert.rejects(read(shot,1024,["sub"]));
  await assert.rejects(read(shot,1024,[shot]));
  await assert.rejects(read(shot,1024,[join(dir,"missing")]));
  await assert.rejects(capturePng({path:shot,prompt:"test"},dir,{home:dir,denyRead:true},1024,signal));
  await assert.rejects(capturePng({path:shot,prompt:"test"},dir,{home:dir},1024,AbortSignal.abort()));
  await symlink(subdir,join(dir,"alias"));
  await symlink(shot,join(dir,"link.png"));
  await assert.rejects(read(join(dir,"alias","Agent Shot.png")));
  await assert.rejects(read(join(dir,"link.png")));
  await assert.rejects(read(join(dir,"missing.png")));
  const snapshot=await read(shot,bytes.length);
  await link(shot,join(dir,"other.png"));
  await assert.rejects(read(shot));
  await writeFile(shot,"changed");
  assert.deepEqual(snapshot.bytes,bytes);
  assert.equal(snapshot.width,1);
});

function chunk(tag:string,content:Buffer) {
  const out=Buffer.alloc(12+content.length);
  out.writeUInt32BE(content.length,0);
  out.write(tag,4);
  content.copy(out,8);
  out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4);
  return out;
}
test("PNG framing, integrity, dimension and decompression limits",()=>{
  const prefix=bytes.subarray(0,33), end=bytes.subarray(-12);
  const broken=Buffer.from(bytes);
  broken[42]=0;
  const header=Buffer.from(bytes.subarray(16,29));
  header.writeUInt32BE(8193,0);
  const frame=(data:Buffer)=>Buffer.concat([prefix,chunk("IDAT",deflateSync(data)),end]);
  for(const bad of [Buffer.alloc(maxPngBytes+1),Buffer.alloc(0),broken,bytes.subarray(0,-1),
    Buffer.concat([bytes,bytes]),Buffer.concat([bytes.subarray(0,8),chunk("IHDR",header),bytes.subarray(33)]),
    frame(Buffer.of(5,0,0)),frame(Buffer.alloc(4)),frame(Buffer.alloc(1024*1024)),
    Buffer.concat([prefix,chunk("acTL",Buffer.alloc(8)),bytes.subarray(33)])])
    assert.throws(()=>inspectPng(bad));
});

test("no provider request for invalid MIME, invalid PNG or noncanonical base64",async()=>{
  let sends=0;
  const adapter = new PanKimiModelAdapter(undefined,{transport:{async send(){sends++;throw Error("unexpected call");}}});
  for (const [mediaType,data] of [["image/jpeg",png],["image/png","eA=="],["image/png",png+"!"]] as const) {
    const result=await adapter.exchange({sessionId:"negative",signal:new AbortController().signal,
      context:{systemPrompt:"test",tools:[],messages:[{role:"user",timestamp:0,content:[
        {type:"text",text:"test"},{type:"image",mediaType,data}
      ]}]}});
    assert.equal(result.kind,"failure");
  }
  assert.equal(sends,0);
});

test("no implicit load, partial review, mixed attachment or delayed submission",async()=>{
  const options={provider:"kimi-code",model:"k3-256k",workspace:"/tmp"} as TuiOptions;
  const props={draft:{path:"/tmp/a.png",prompt:"Review ".repeat(128)},options,
    mixed:false,limit:1024,submit:()=>assert.fail(),draw:()=>{},close:()=>{}};
  const review=new ImageReview(props);
  const screen=()=>review.lines(40,12).join("\n");
  assert.match(screen(),/PgDn/);
  review.key({name:"tab"},false);
  review.key({name:"enter"},true);
  assert.match(screen(),/Not loaded/);
  assert.match(new ImageReview({...props,mixed:true}).lines(40,12).join(" "),/Remove/);
  assert.match(new ImageReview({...props,options:{...options,deniedTools:["read"]}}).lines(40,12).join(" "),/denied/);
  const pending=new ImageReview({...props,draft:{path:"/tmp/a.png",prompt:"review"}});
  pending.lines(80,30);
  pending.key({name:"tab"},false);
  pending.cancel();
  await new Promise(resolve=>setImmediate(resolve));
  pending.key({name:"enter"},true);
});
