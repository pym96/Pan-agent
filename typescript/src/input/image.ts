import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { linuxMountpoints, nativeProtectedComponent } from "../runtime/native-paths.ts";
import { inspectPng, maxPngBytes } from "../protocol/png.ts";
import type { SkillPolicy } from "./skill-sources.ts";

export interface ImageDraft { path:string; prompt:string }
export type ImageInput = {readonly kind:"png"; readonly data:string} | {readonly kind:"ocr"; readonly text:string};

// A draft is only a proposal. No file operations until the user reviews it.
export function imageDraft(text:string): ImageDraft | undefined {
  const input=text.trim();
  const explicit=input.startsWith(":image ");
  const rest=explicit ? input.slice(7).trimStart() : input;
  const match=/^(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\r\n]+?\.(?:png|jpe?g|webp|heic|gif|bmp|tiff?|avif|svg)))(?=\s|$)/i.exec(rest);
  if(!match) return;
  const path=(match[1]??match[2]??match[3]!).replaceAll("\\ "," ");
  if(!explicit && (!isAbsolute(path)||!/\.(?:png|jpe?g|webp|heic|gif|bmp|tiff?|avif|svg)$/i.test(path))) return;
  return {path,prompt:rest.slice(match[0].length).trim()};
}

const requireSafe=(ok:boolean)=>{if(!ok)throw Error("image_unavailable");};
const identity=(s:BigIntStats)=>[s.dev,s.ino].join(":");
const revision=(s:BigIntStats)=>[identity(s),s.nlink,s.mode,s.size,s.mtimeNs,s.ctimeNs].join(":");

export function imagePath(input:string):string {
  requireSafe(isAbsolute(input) && resolve(input)===input && input.length<=4096 && /\.png$/i.test(input));
  requireSafe(!/[\p{C}\p{Zl}\p{Zp}\\]/u.test(input));
  // macOS has system aliases /var and /tmp. Open the canonical spelling
  // shown for review, never traverse those symlinks.
  const path=process.platform==="darwin" && /^\/(var|tmp)\//.test(input)?"/private"+input:input;
  requireSafe(!path.split(sep).some(part=>part.startsWith(".")||nativeProtectedComponent(part)));
  requireSafe(!/^\/(?:dev|proc|sys)(?:\/|$)/.test(path));
  return path;
}

export async function capturePng(draft:ImageDraft, workspace:string, policy:SkillPolicy,
  limit:number, signal:AbortSignal) {
  const path=imagePath(draft.path);
  requireSafe(!policy.denyRead && Number.isSafeInteger(limit) && limit>0);
  async function inspect() {
    signal.throwIfAborted();
    const protectedIds=new Set<string>();
    requireSafe((policy.protectedPaths?.length??0)<=64);
    for (const rule of policy.protectedPaths??[]) {
      const root=resolve(workspace,rule);
      protectedIds.add(identity(await lstat(root,{bigint:true})));
      requireSafe(await realpath(root)===root && path!==root && !path.startsWith(root.endsWith(sep)?root:root+sep));
    }
    if(process.platform==="linux")
      requireSafe(!linuxMountpoints().some(root=>root!=="/" && (path===root || path.startsWith(root+"/"))));
    const parents=[];
    let prefix="";
    for (const part of path.split(sep).slice(1,-1)) {
      prefix+="/"+part;
      const st=await lstat(prefix,{bigint:true});
      requireSafe(st.isDirectory() && !protectedIds.has(identity(st)));
      parents.push(identity(st));
    }
    const stat=await lstat(path,{bigint:true});
    requireSafe(stat.isFile() && !protectedIds.has(identity(stat)) && stat.nlink===1n && stat.size>0n &&
      stat.size<=BigInt(Math.min(maxPngBytes,limit)) && await realpath(path)===path);
    return {key:parents.join("/"),file:revision(stat),size:Number(stat.size)};
  }
  const before=await inspect();
  const handle=await open(path, constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    requireSafe(revision(await handle.stat({bigint:true}))===before.file);
    const bytes=Buffer.alloc(before.size);
    signal.throwIfAborted();
    requireSafe((await handle.read(bytes,0,bytes.length,0)).bytesRead===bytes.length);
    const after=await inspect();
    requireSafe(before.key===after.key && before.file===after.file && revision(await handle.stat({bigint:true}))===before.file);
    signal.throwIfAborted();
    return {bytes,...inspectPng(bytes)};
  } finally {await handle.close();}
}
