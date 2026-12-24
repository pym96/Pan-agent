import { nativeProtectedComponent } from "./native-paths.ts";
import { toolFailure } from "../protocol/tool-outcome.ts";
import { parsePanPermissions, matchingDenyRule, sessionTaskCommands, type SessionTask, type PanPermissions } from '../config/permissions.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import type { AgentTool, AgentToolExecutionResult } from '../protocol/agent-tool.ts';
import type { JsonObject } from '../protocol/canonical-protocol.ts';

export type ApprovalChoice = 'allow-once' | 'deny' | 'trust-shell';
export interface ApprovalRequest {
 readonly requestId:string; readonly sessionId:string; readonly runId:string; readonly callId:string;
 readonly tool:string; readonly workspace:string; readonly policyRevision:string;
 readonly argumentsHash:string; readonly resourceIdentity:string; readonly reason:string;
 readonly target:string; readonly metadata:readonly string[];
}
export interface ApprovalDecision { readonly requestId:string; readonly decision:ApprovalChoice }
export type ApprovalChannel = (request:ApprovalRequest, signal:AbortSignal)=>Promise<ApprovalDecision>;
export type SessionMode = "strict" | "adaptive" | "auto" | "full-access";
export interface AuthorizationOptions { readonly mode?:SessionMode; readonly workspace?:string; readonly permissions?:PanPermissions; readonly protectedPaths?:readonly string[]; readonly approval?:ApprovalChannel; readonly sessionAuto?:boolean; readonly verifyNpmWorkspace?:(workspace:string)=>boolean; readonly sessionTasks?:readonly SessionTask[] }
export const digest=(value:string):string=>createHash('sha256').update(value).digest('hex');
export function validateProtectedPaths(value:unknown):asserts value is readonly string[] {
 if(!Array.isArray(value)||value.some(p=>typeof p!=='string'||!p.trim()||p.includes('\0')))throw Error('settings_invalid: protectedPaths');
}
const contains=(root:string,path:string):boolean=>{const r=relative(root,path);return !r||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep));};
export type ResourceComparison = 'same' | 'different' | 'unknown';
type Observation = {state:'existing';dev:number;ino:number;mode:number;nlink:number;kind:'file'|'directory'|'other'} | {state:'missing'|'unavailable';code:string};
export type FileAuthorizationState = {readonly created:readonly {dev:number;ino:number;mode:number;nlink:number}[];readonly opened?:{dev:number;ino:number}};
type Comparison = {left:string;right:string;outcome:ResourceComparison;basis:string};
const observe=(path:string):Observation=>{
 try{const s=lstatSync(path);return {state:'existing',dev:s.dev,ino:s.ino,mode:s.mode,nlink:s.isDirectory()?0:s.nlink,kind:s.isDirectory()?'directory':s.isFile()?'file':'other'};}
 catch(error){const code=(error as NodeJS.ErrnoException).code??'metadata_error';return {state:code==='ENOENT'||code==='ENOTDIR'?'missing':'unavailable',code};}
};
/** Read-only evidence for one pending action; never infers a filesystem fold. */
export class PathAssessment {
 readonly comparisons:Comparison[]=[];
 readonly observations=new Map<string,Observation>();
 reason:string|undefined;
 constructor(workspace:string,target:string,extra:readonly string[],ownMemory=false){
  let protectedMatch=false,configuredMatch=false,unknown=false;
  const compare=(left:string,right:string)=>{const result=this.compare(left,right);if(result==='unknown')unknown=true;return result;};
  const ancestors:string[]=[];for(let cursor=target;;cursor=dirname(cursor)){ancestors.push(cursor);this.read(cursor);if(dirname(cursor)===cursor)break;}
  for(const cursor of ancestors){
   if(dirname(cursor)===cursor)continue;
   for(const reserved of (ownMemory?['.git','.ssh']:['.git','.ssh','.pan-agent']))if(compare(cursor,resolve(dirname(cursor),reserved))==='same')protectedMatch=true;
  }
  const name=basename(target),parent=dirname(target),exceptions=['.env.example','.env.sample','.env.template'];
  let storedName:string|undefined;
  try{const stored=realpathSync.native(target);if(compare(target,stored)==='same')storedName=basename(stored);else unknown=true;}catch{unknown=true;}
  const lexicalProtected=(n:string)=>n==='.env'||n==='.npmrc'||(n.startsWith('.env.')&&!exceptions.includes(n));
  if(lexicalProtected(name)||(storedName!==undefined&&lexicalProtected(storedName)))protectedMatch=true;
  for(const reserved of ['.env','.npmrc'])if(compare(target,resolve(parent,reserved))==='same')protectedMatch=true;
  // Only an exact requested AND stored exception spelling removes this pattern.
  // Canonical spelling is obtained from the filesystem and identity checked.
  if(!(exceptions.includes(name)&&storedName===name)){
   const patternName=storedName??name;
   // For an existing ASCII basename, enumerate every possible suffix boundary;
   // the filesystem, not JS case folding, decides each full-name comparison.
   for(let offset=0;offset<=patternName.length;offset++){
    const candidate=resolve(parent,'.env.'+patternName.slice(offset));
    if(candidate===target&&exceptions.includes(name))continue;
    if(compare(target,candidate)==='same')protectedMatch=true;
   }
   if(storedName===undefined||/[^\x20-\x7e]/.test(patternName)){
    unknown=true;this.comparisons.push({left:target,right:'.env.*',outcome:'unknown',basis:'unresolved_pattern_semantics'});
   }
  }

  for(const configured of extra){
   const root=resolve(workspace,configured);
   if(this.read(root).state!=='existing'){unknown=true;this.comparisons.push({left:target,right:root,outcome:'unknown',basis:'missing_or_unavailable_configured_anchor'});}
   // Pin configured ancestors as well as the final anchor for approval rechecks.
   for(let cursor=root;;cursor=dirname(cursor)){this.read(cursor);if(dirname(cursor)===cursor)break;}
   if(contains(root,target))configuredMatch=true;
   for(const cursor of ancestors)if(compare(root,cursor)==='same')configuredMatch=true;
  }
  let inside=contains(workspace,target);
  if(!inside)for(const cursor of ancestors)if(compare(workspace,cursor)==='same')inside=true;
  this.reason=protectedMatch?'protected_path':configuredMatch?'configured_protected_path':!inside&&!ownMemory?'outside_workspace':unknown?'resource_equivalence_uncertain':undefined;
 }
 private read(path:string):Observation {let value=this.observations.get(path);if(!value){value=observe(path);this.observations.set(path,value);}return value;}
 private compare(left:string,right:string):ResourceComparison {
  const a=this.read(left),b=this.read(right);let outcome:ResourceComparison,basis:string;
  if(left===right){outcome='same';basis='exact_lexical_policy_match';}
  else if(a.state==='existing'&&b.state==='existing'&&a.kind!=='other'&&b.kind!=='other'){
   outcome=a.dev===b.dev&&a.ino===b.ino?'same':'different';basis='existing_device_inode';
  }else if((a.state==='existing'&&a.kind!=='other'&&b.state==='missing')||(b.state==='existing'&&b.kind!=='other'&&a.state==='missing')){
   // One resource already exists. An equivalent spelling would resolve it.
   // This is never used to distinguish TWO missing names.
   outcome='different';basis='existing_resource_negative_lookup';
  }else{outcome='unknown';basis='missing_or_unavailable_comparison';}
  this.comparisons.push({left,right,outcome,basis});return outcome;
 }
 evidence():JsonObject {return {comparisons:this.comparisons.map(c=>({...c})),observations:[...this.observations].map(([path,value])=>({path,...value}))};}
 revalidate(state:FileAuthorizationState={created:[]}):void {
  for(const [path,previous] of this.observations){
   // A validated opened handle remains the authorized object after path rename.
   if(state.opened&&previous.state==='existing'&&previous.dev===state.opened.dev&&previous.ino===state.opened.ino)continue;
   const now=observe(path);
   if(JSON.stringify(previous)===JSON.stringify(now))continue;
   // Only this tool's already-recorded creations may materialize a missing lookup.
   // Other new/replaced configured anchors still invalidate the decision.
   if(previous.state==='missing'&&now.state==='existing'&&state.created.some(c=>c.dev===now.dev&&c.ino===now.ino&&c.mode===now.mode&&c.nlink===now.nlink)){
    this.observations.set(path,now);continue;
   }
   throw new AuthorizationFailure('approval_invalidated');
  }
 }
}
export function protectedReason(workspace:string,path:string,extra:readonly string[]):string|undefined {return new PathAssessment(workspace,path,extra).reason;}

type InvocationContext={authority:SessionAuthorization;runId:string;callId:string;tool:string;argumentsHash:string;live:boolean;consumed:boolean};
const context=new AsyncLocalStorage<InvocationContext>();
export class AuthorizationFailure extends Error { readonly code:string;constructor(code:string){super(code);this.code=code;} }
export class SessionAuthorization {
 readonly sessionId=randomUUID(); readonly protectedPaths:readonly string[];
 readonly mode?:SessionMode;
 get shellTrusted():boolean {return this.trust;}
 private readonly workspace?:string;
 private browserRun?:string;
 private readonly attemptedLinks=new Set<string>();
 private readonly sessionAuto:boolean;
 private readonly sessionTasks?: readonly SessionTask[];
 private readonly verifyNpmWorkspace?: (workspace:string)=>boolean;
 private readonly permissions:PanPermissions; private readonly denyRevision:string;
 private readonly assessments=new WeakMap<JsonObject,PathAssessment>();
 private channel?:ApprovalChannel;private closed=false;private trust=false;private revision=0;
 constructor(options:AuthorizationOptions={}) {
  this.mode=options.mode;
  this.workspace=options.workspace;
  this.verifyNpmWorkspace = options.verifyNpmWorkspace;
  this.sessionTasks = options.sessionTasks && Object.freeze([...options.sessionTasks]);
  this.sessionAuto = options.sessionAuto === true;
  this.permissions = parsePanPermissions(options.permissions === undefined ? {deny:[]} : options.permissions);
  this.denyRevision = digest(JSON.stringify(['pan-deny-v1',this.permissions]));
  validateProtectedPaths(options.protectedPaths ?? []);
  this.protectedPaths = Object.freeze([...(options.protectedPaths ?? [])]);
  this.channel = options.approval;
 }
 private policyRevision(workspace:string):string {
  return digest(JSON.stringify([workspace,this.protectedPaths,this.denyRevision,this.revision,...(this.mode?[this.mode]:[]),...(this.sessionAuto?['session-auto-documents-v1']:[]),...(this.sessionTasks?['session-tasks-v1',...this.sessionTasks]:this.verifyNpmWorkspace?['session-npm-test-v1']:[])]));
 }
 setChannel(channel:ApprovalChannel|undefined):void {this.channel=channel;this.revision++;this.trust=false;}
 revoke():void {this.trust=false;this.revision++;}
 close():void {this.closed=true;this.revoke();this.channel=undefined;}
 assertCurrent(audit:JsonObject,signal:AbortSignal,state?:FileAuthorizationState):void {
  const ctx=context.getStore();
  if(signal.aborted||this.closed||(ctx&&!ctx.live)||audit.policyRevision!==this.policyRevision(String(audit.workspace)))throw new AuthorizationFailure('approval_invalidated');
  if((audit.decision==='session-npm-test' || audit.decision==='session-task') && !this.verifyNpmWorkspace?.(String(audit.workspace)))throw new AuthorizationFailure('approval_invalidated');
  this.assessments.get(audit)?.revalidate(state);
 }
 wrap(tool:AgentTool,runId:()=>string|undefined):AgentTool {
  return {...tool,execute:async invocation=>{
   const run=runId();if(!run||this.closed)return {content:[{type:'text',text:'approval_invalidated'}],isError:true,failure:toolFailure('approval_invalidated')};
   const rule=matchingDenyRule(this.permissions,tool.name,invocation.arguments);
   if(rule!==undefined)return {content:[{type:'text',text:'permission_denied'}],isError:true,failure:toolFailure('permission_denied'),details:{code:'permission_denied',authorization:{reason:'settings_deny',decision:'deny',rule,policyRevision:this.denyRevision,sessionId:this.sessionId,runId:run,callId:invocation.toolCallId,tool:tool.name,argumentsHash:digest(JSON.stringify(invocation.arguments))}}};
   const ctx={authority:this,runId:run,callId:invocation.toolCallId,tool:tool.name,argumentsHash:digest(JSON.stringify(invocation.arguments)),live:true,consumed:false};
   try{return await context.run(ctx,async ()=>{
    if (this.mode==="strict" && tool.name==="web_fetch") {
     try {
      const grant=await this.authorizeLink(this.workspace??"public documents","web_fetch",invocation.toolCallId,invocation.arguments,invocation.signal);
      this.assertCurrent(grant,invocation.signal);
     } catch (error) {return authorizationError(error);}
    }
    return tool.execute(invocation);
   });}finally{ctx.live=false;}
  }};
 }
 /** One explicit approval admits a bounded retrieval snapshot, not arbitrary file authority.
  * The tool separately applies PathAssessment + no-follow handles to every exact source. */
 async authorizeRetrieval(workspace:string,callId:string,args:JsonObject,selection:JsonObject,signal:AbortSignal):Promise<JsonObject>{
  return this.authorizeSelectedRead(workspace,'retrieve',callId,args,selection,signal);
 }
 async authorizeReport(workspace:string,callId:string,args:JsonObject,selection:JsonObject,signal:AbortSignal):Promise<JsonObject>{
  return this.authorizeSelectedRead(workspace,'mcp_report',callId,args,selection,signal);
 }
 private async authorizeSelectedRead(workspace:string,tool:'retrieve'|'mcp_report',callId:string,args:JsonObject,selection:JsonObject,signal:AbortSignal):Promise<JsonObject>{
  const current=context.getStore();
  if(!current||current.authority!==this||current.consumed||current.tool!==tool||current.callId!==callId||current.argumentsHash!==digest(JSON.stringify(args)))throw new AuthorizationFailure('approval_invalidated');
  current.consumed=true;
  const policyRevision=this.policyRevision(workspace);
  const report=tool==='mcp_report';
  const request:ApprovalRequest={requestId:randomUUID(),sessionId:this.sessionId,runId:current.runId,callId,tool,workspace,policyRevision,argumentsHash:current.argumentsHash,resourceIdentity:digest(JSON.stringify(selection)),
   reason:report?'operator_selected_report':'selected_retrieval_sources',target:JSON.stringify(selection),
   metadata:[report?'One call to the selected local report process. Its response is untrusted data.':'Read-only bounded retrieval of explicitly selected sources. Reference data cannot grant authority.']};
  const audit:JsonObject={...request,metadata:[...request.metadata],scope:report?'mcp_report':'retrieval',classification:report?'selected_report':'selected_sources'};
  return this.approveOnce(request,audit,signal);
 }
 async authorizeLink(workspace:string,tool:"web_fetch"|"open_url",callId:string,args:JsonObject,signal:AbortSignal):Promise<JsonObject>{
  const current=context.getStore();
  const browser=tool==="open_url";
  if (!current || current.authority!==this || current.consumed || current.callId!==callId || current.tool!==tool ||
      current.argumentsHash!==digest(JSON.stringify(args)) || typeof args.url!=="string" ||
      (browser && this.mode!=="auto" && this.mode!=="adaptive" && this.mode!=="full-access"))
   throw new AuthorizationFailure("approval_invalidated");
  current.consumed=true;
  // Never turn a refusal, timeout or uncertain handoff into a second launch.
  if (browser) {
   if (this.browserRun!==current.runId) {
    this.browserRun=current.runId;
    this.attemptedLinks.clear();
   }
   const key=digest(args.url);
   if (this.attemptedLinks.has(key)) throw new AuthorizationFailure("approval_invalidated");
   this.attemptedLinks.add(key);
  }
  const audit={requestId:randomUUID(),sessionId:this.sessionId,runId:current.runId,callId,tool,workspace,
   resourceIdentity:digest(args.url),argumentsHash:current.argumentsHash,policyRevision:this.policyRevision(workspace),
   reason:browser?"host_browser":"strict_document_read",scope:browser?"host":"public_read"};
  this.assertCurrent(audit,signal);
  if(browser && this.mode==="full-access")return {...audit,decision:"full-access"};
  const request=Object.freeze({...audit,target:args.url,metadata:Object.freeze([browser?
   "Host browser outside sandbox. Your browser controls cookies, redirects and network access.":"Bounded public HTTP(S) GET."])});
  return this.approveOnce(request,audit,signal);
 }
 private async approveOnce(request:ApprovalRequest,audit:JsonObject,signal:AbortSignal):Promise<JsonObject>{
  this.assertCurrent(audit,signal);
  if(!this.channel)throw Object.assign(new AuthorizationFailure('approval_unavailable'),{audit});
  let abort!:()=>void;
  const cancelled=new Promise<never>((_,reject)=>{abort=()=>reject(new AuthorizationFailure('approval_invalidated'));signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});
  try{
   const decision=await Promise.race([Promise.resolve().then(()=>this.channel!(request,signal)),cancelled]);
   this.assertCurrent(audit,signal);
   if(decision?.requestId!==request.requestId||!['allow-once','deny'].includes(decision.decision))throw new AuthorizationFailure('approval_invalidated');
   if(decision.decision==='deny')throw new AuthorizationFailure('approval_denied');
   return {...audit,decision:'allow-once'};
  }catch(error){throw Object.assign(error instanceof AuthorizationFailure?error:new AuthorizationFailure('approval_unavailable'),{audit});}
  finally{signal.removeEventListener('abort',abort);}
 }
 /** Container admission is a separate policy: approval never changes its fixed execution profile. */
 async authorizeSandbox(workspace:string,tool:string,callId:string,args:JsonObject,resourceIdentity:string,signal:AbortSignal):Promise<JsonObject>{
  const current=context.getStore();
  if(!current||current.authority!==this||current.consumed||current.tool!==tool||current.callId!==callId||current.argumentsHash!==digest(JSON.stringify(args)))throw new AuthorizationFailure('approval_invalidated');
  current.consumed=true;
  const policyRevision=this.policyRevision(workspace);
  const request:ApprovalRequest={requestId:randomUUID(),sessionId:this.sessionId,runId:current.runId,callId,tool,workspace,policyRevision,argumentsHash:current.argumentsHash,resourceIdentity,reason:'sandbox_fixed_container',target:JSON.stringify(args),metadata:['Docker sandbox only: approval cannot add mounts, network, devices or host access.']};
  const audit:JsonObject={...request,metadata:[...request.metadata],scope:'sandbox',classification:'container'};
  return this.approveOnce(request,audit,signal);
 }
 async authorize(workspace:string,tool:string,callId:string,args:JsonObject,resourceIdentity:string,signal:AbortSignal,nativePolicyHash?:string, boundary?:'host-fallback') :Promise<JsonObject>{
  const current=context.getStore();const runId=current?.authority===this?current.runId:'direct-'+randomUUID();
  if(current){if(current.consumed||current.callId!==callId||current.tool!==tool||current.argumentsHash!==digest(JSON.stringify(args)))throw new AuthorizationFailure('approval_invalidated');current.consumed=true;}
  const policyRevision=this.policyRevision(workspace);
  const target=tool==='bash'?String(args.command):resolve(workspace,String(args.path));
  const assessment=tool==='bash'?undefined:new PathAssessment(workspace,target,this.protectedPaths);
  const fallback=boundary==='host-fallback';
  const protectedComponent=this.mode==="full-access" && tool!=="bash" &&
    relative(workspace,target).split(sep).some(nativeProtectedComponent);
  const reason=fallback ? 'host_fallback_operation' : tool==='bash'?(nativePolicyHash?'native_sandbox_shell':'shell_host_authority'):protectedComponent?'protected_path':assessment?.reason;
  const comparisonEvidence=assessment?.evidence();
  const evidenceHash=comparisonEvidence?digest(JSON.stringify(comparisonEvidence)):undefined;
  if(evidenceHash)resourceIdentity=digest(JSON.stringify([resourceIdentity,evidenceHash]));
  const metadata:string[]=fallback?['Operator-directed host fallback; this exact action requires separate approval.']:nativePolicyHash?['Native OS sandbox; approval cannot expand its resource boundary. Policy SHA-256 '+nativePolicyHash]:[];
  if(reason==='resource_equivalence_uncertain')metadata.push('Resource equivalence is uncertain. This target has not been established as ordinary.');
  for(const key of ['content','edits'])if(args[key]!==undefined){const value=typeof args[key]==='string'?args[key] as string:JSON.stringify(args[key]);metadata.push(`${key}: ${Buffer.byteLength(value)} bytes · SHA-256 ${digest(value)}`);}
  const request:ApprovalRequest=Object.freeze({requestId:randomUUID(),sessionId:this.sessionId,runId,callId,tool,workspace,policyRevision,argumentsHash:digest(JSON.stringify(args)),resourceIdentity,reason:reason??'ordinary_workspace_file',target,metadata:Object.freeze(metadata)});
  const audit:JsonObject={requestId:request.requestId,sessionId:this.sessionId,runId,callId,tool,workspace,policyRevision,argumentsHash:request.argumentsHash,resourceIdentity,reason:request.reason,scope:tool==='bash'?'shell':'file',classification:tool==='bash'?'shell':!reason?'ordinary':reason==='resource_equivalence_uncertain'?'uncertain':reason==='outside_workspace'?'outside':'protected',...(comparisonEvidence?{comparisonEvidence,comparisonEvidenceHash:evidenceHash!}:{})};
  const finish=(decision:string):JsonObject=>{const result={...audit,decision};if(assessment)this.assessments.set(result,assessment);return result;};
  const valid=()=>!signal.aborted&&!this.closed&&(!current||current.live)&&policyRevision===this.policyRevision(workspace);
  if(!valid())throw new AuthorizationFailure('approval_invalidated');
  if (this.mode!=="strict" && this.verifyNpmWorkspace && current?.authority === this && nativePolicyHash && !fallback && tool === 'bash') {
   const granted = (this.sessionTasks ?? ['test'] as const).find(task => sessionTaskCommands[task] === args.command);
   if (granted) {
    if (!this.verifyNpmWorkspace(workspace)) throw new AuthorizationFailure('approval_invalidated');
    return this.sessionTasks ? {...finish('session-task'), task:granted} : finish('session-npm-test');
   }
  }
  // An absent final leaf normally yields an uncertain equivalence classification. Admit only
  // an unaliased top-level ASCII document creation. AuthorizedFile still uses O_EXCL and
  // revalidates the observed identities at each effect. Native file policy is also rechecked.
  if(this.mode!=="strict" && this.sessionAuto && current && nativePolicyHash && !fallback && tool==='write' &&
     reason==='resource_equivalence_uncertain' && !this.protectedPaths.length &&
     typeof args.path==='string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}\.(txt|md)$/.test(args.path) &&
     dirname(target)===workspace && assessment?.observations.get(target)?.state==='missing' &&
     realpathSync(workspace)===workspace) return finish('session-auto-new-document');
  if (!fallback && this.mode!=="strict") {
   if (!reason) return finish("automatic");
   const automatic = nativePolicyHash ? "auto" : "full-access";
   if (current?.authority===this && this.mode===automatic) {
    if (tool==="bash") return finish(automatic);
    // Absent leaves have no inode. Limit this exception to ordinary names under
    // real, unaliased workspace parents. AuthorizedFile still opens with O_EXCL.
    if (tool==="write" && reason==="resource_equivalence_uncertain" &&
        contains(workspace,target) && assessment?.observations.get(target)?.state==="missing" &&
        /^[A-Za-z0-9_-][A-Za-z0-9._ -]*$/.test(basename(target)) &&
        !relative(workspace,target).split(sep).some(nativeProtectedComponent) &&
        this.protectedPaths.every(path=>assessment.observations.get(resolve(workspace,path))?.state==="existing") &&
        assessment.observations.get(dirname(target))?.state==="existing" &&
        realpathSync.native(dirname(target))===dirname(target)) return finish(automatic);
   }
   if (tool==="bash" && this.trust) return finish("session-trust");
  }
  if(!this.channel)throw Object.assign(new AuthorizationFailure('approval_unavailable'),{audit:{...audit,decision:'approval_unavailable'}});
  let abort!:()=>void;
  const cancelled=new Promise<never>((_,reject)=>{abort=()=>reject(new AuthorizationFailure('approval_invalidated'));signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});
  try {
   const decision=await Promise.race([Promise.resolve().then(()=>this.channel!(request,signal)),cancelled]);
   if(!valid()||!decision||decision.requestId!==request.requestId||!['allow-once','deny','trust-shell'].includes(decision.decision))throw new AuthorizationFailure('approval_invalidated');
   if(decision.decision==='deny')throw new AuthorizationFailure('approval_denied');
   if(decision.decision==='trust-shell'){if(this.mode==='strict'||fallback||tool!=='bash'||!current)throw new AuthorizationFailure('approval_invalidated');this.trust=true;}
   return finish(decision.decision);
  }catch(error){if(error instanceof AuthorizationFailure){Object.assign(error,{audit:{...audit,decision:error.code}});throw error;}throw Object.assign(new AuthorizationFailure('approval_unavailable'),{audit:{...audit,decision:'approval_unavailable'}});}
  finally{signal.removeEventListener('abort',abort);}
 }
}
/** Raw exported tools never inherit a permissive fallback. Only application composition supplies a channel. */
export function invocationAuthority():SessionAuthorization {return context.getStore()?.authority??new SessionAuthorization();}
export function authorizationError(error:unknown):AgentToolExecutionResult {
 const code=error instanceof AuthorizationFailure?error.code:'unsupported_target';
 const cause = code === 'approval_denied' || code === 'approval_unavailable' || code === 'approval_invalidated'
  || code === 'unsupported_target' ? code
  : code.startsWith('native_sandbox_') || code.startsWith('fallback_') ? 'permission_denied' : 'tool_failed';
 return {content:[{type:'text',text:code}],isError:true,failure:toolFailure(cause),details:{code,...((error as {audit?:JsonObject})?.audit?{authorization:(error as {audit:JsonObject}).audit}:{})}};
}
