import { constants, type BigIntStats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { nativeProtectedComponent, linuxMountpoints } from "../runtime/native-paths.ts";
import { attachmentHash, skillName, type AttachmentSnapshot } from "./task-envelope.ts";

export interface SkillPolicy {
 readonly home: string;
 readonly protectedPaths?: readonly string[];
 readonly denyRead?: boolean;
}

// Paths stay inside closures. Only the three fixed roots below can issue a candidate.
export interface SkillSource {
 readonly name:string;
 readonly label:string;
 capture(remaining:number, signal:AbortSignal):Promise<AttachmentSnapshot>;
 current():Promise<boolean>;
}
const maxEntries = 256;
const maxBytes = 65_536;
export const maxSkillBytes = 4 * maxBytes;
const ensure = (ok:boolean) => { if(!ok)throw Error("skill_unavailable"); };
const identity = (s:BigIntStats) => s.dev+":"+s.ino;
const revision = (s:BigIntStats) => [identity(s),s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(":");
// Conservative refusal for common secrets and private paths. Operators must
// still review content before sending. Arbitrary secrets have no fixed syntax.
const secretToken = /(?:^|[^a-z0-9])(?:sk[-_]|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|(?:api[_-]?key|secret|credential|password)[_-])[A-Za-z0-9_-]{6,}/i;
const privateText = /\bbearer\s+\S+|(?:api[_ -]?key|token|password|passwd|secret|authorization|credential)[\w-]{0,64}["']?\s*[:=]\s*\S|-----BEGIN [^\n]*PRIVATE KEY|https?:\/\/[^/\s]+@|\/(?:Users|home)\/[^/\s]+\//i;

async function directory(path:string) {
 const info=await lstat(path,{bigint:true});
 ensure(info.isDirectory() && !!(info.mode & 0o111n) && info.ino>0n);
 return identity(info);
}

async function protectedRoots(workspace:string, policy:SkillPolicy) {
 ensure(!policy.denyRead);
 const paths=policy.protectedPaths??[];
 ensure(paths.length<=64);
 const configured=await Promise.all(paths.map(async path=>{
  const absolute=resolve(workspace,path);
  // Match configured paths by canonical ancestry. Unknown anchors deny discovery.
  ensure((await realpath(absolute))===absolute);
  return absolute;
 }));
 // A bind mount can redirect a subtree without changing its resolved spelling.
 const mounts=process.platform==="linux"?linuxMountpoints():[];
 return {configured,mounts};
}
type Protections=Awaited<ReturnType<typeof protectedRoots>>;

function permitted(base:string,path:string,{configured,mounts}:Protections) {
 ensure(!path.split(sep).some(nativeProtectedComponent));
 const covers=(root:string)=>path===root || path.startsWith(root.endsWith(sep)?root:root+sep);
 ensure(!configured.some(covers));
 ensure(!mounts.some(mount=>mount.startsWith(base+sep) && covers(mount)));
}

async function rootIdentity(base:string,kind:string,protectedPaths:Protections){
 ensure(isAbsolute(base) && resolve(base)===base && base!==sep);
 const root=join(base,kind,"skills");
 permitted(base,root,protectedPaths);
 const anchor=await directory(base);
 ensure(await realpath(base)===base);
 const parent=await directory(join(base,kind));
 const id=await directory(root);
 ensure(await realpath(root)===root);
 return {root,id,key:[anchor,parent,id].join("/")};
}

async function candidate(workspace:string,policy:SkillPolicy,base:string,kind:string,scope:string,
 root:{root:string;key:string},name:string,protectedPaths:Protections):Promise<SkillSource>{
 const folder=join(root.root,name), path=join(folder,"SKILL.md");
 async function inspect(paths:Protections){
  permitted(base,path,paths);
  const dir=await directory(folder);
  const info=await lstat(path,{bigint:true});
  ensure(info.isFile() && info.ino>0n && info.nlink===1n && !!(info.mode & 0o444n)
    && info.size>0n && info.size<=BigInt(maxBytes) && await realpath(path)===path);
  return {dir,file:revision(info),bytes:Number(info.size)};
 }
 const expected=await inspect(protectedPaths);
 const label=scope+"/"+name;
 async function current(){
  try {
   const paths=await protectedRoots(workspace,policy);
   if((await rootIdentity(base,kind,paths)).key!==root.key)return false;
   const now=await inspect(paths);
   return now.dir===expected.dir && now.file===expected.file;
  }catch{return false;}
 }
 return Object.freeze({name,label,current,async capture(remaining:number,signal:AbortSignal){
  ensure(Number.isSafeInteger(remaining) && expected.bytes<=remaining && !signal.aborted && await current() && !signal.aborted);
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
   ensure(revision(await file.stat({bigint:true}))===expected.file && await current() && !signal.aborted);
   const data=Buffer.alloc(expected.bytes+1);
   let offset=0;
   while(offset<data.length){
    signal.throwIfAborted();
    const {bytesRead}=await file.read(data,offset,data.length-offset,null);
    if(!bytesRead)break;
    offset+=bytesRead;
   }
   ensure(offset===expected.bytes && revision(await file.stat({bigint:true}))===expected.file && await current() && !signal.aborted);
   const bytes=data.subarray(0,offset);
   const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
   ensure(!!text.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u.test(text)
    && !secretToken.test(text) && !privateText.test(text) && !text.includes(policy.home+"/") && !text.includes(workspace+"/"));
   return Object.freeze({path:"skills/"+label+"/SKILL.md",text,bytes:offset,sha256:attachmentHash(bytes)});
  }finally{await file.close();}
 }});
}

export async function discoverSkills(workspace:string,policy:SkillPolicy,signal:AbortSignal){
 const entries:SkillSource[]=[];
 const roots=new Set<string>();
 let limited=false;
 const paths=await protectedRoots(workspace,policy).catch(()=>undefined);
 if(!paths)return {entries,limited:true};
 for(const [base,kind,scope] of [[workspace,".agents","workspace"],[policy.home,".agents","user-agents"],[policy.home,".codex","user-codex"]] as const){
  signal.throwIfAborted();
  try{
   const root=await rootIdentity(base,kind,paths);
   ensure(!roots.has(root.id));
   roots.add(root.id);
   const names:string[]=[];
   const dir=await opendir(root.root,{bufferSize:16});
   let count=0;
   for await(const child of dir){
    signal.throwIfAborted();
    ensure(++count<=maxEntries);
    if(child.isDirectory() && skillName.test(child.name) && !secretToken.test(child.name))names.push(child.name);
    else if(child.isSymbolicLink())limited=true;
   }
   const found:SkillSource[]=[];
   for(const name of names.sort()){
    signal.throwIfAborted();
    try{found.push(await candidate(workspace,policy,base,kind,scope,root,name,paths));}
    catch{limited=true;}
   }
   ensure((await rootIdentity(base,kind,paths)).key===root.key);
   entries.push(...found);
  }catch(error){
   if((error as NodeJS.ErrnoException).code!=="ENOENT")limited=true;
  }
 }
 signal.throwIfAborted();
 return {entries,limited};
}
