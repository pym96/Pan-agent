import { basename, resolve } from 'node:path';
import { decodeTaskInput } from '../input/task-envelope.ts';
import type { JsonObject, ToolOutcome, ToolResult } from '../protocol/canonical-protocol.ts';
import { documentUrl, githubVpnOrigin } from '../sandbox/native/network.ts';
import { readSummary, toolSuccess, validatePageHistory, validateToolOutcome } from '../protocol/tool-outcome.ts';
import { repositoryQuestion, type RepositoryQuestion } from '../runtime/repository-overview.ts';
import { terminalText } from './daily-editor.ts';

type Failure = Extract<ToolOutcome,{kind:'failure'}>;
type Call = {
 id: string; name: string; label: string; args?: JsonObject; resultText?: string;
 status: 'Running'|'Returned'|'Error'|'Unverified';
 outcome?: ToolOutcome; readSummary?: ReturnType<typeof readSummary>; malformed?: boolean; webTextFrom?: string; localTextFrom?: string;
};

function object(value: unknown): value is JsonObject {
 return !!value && typeof value==='object' && !Array.isArray(value);
}

const nativeNames = ['read','write','edit','bash','web_fetch','open_url','mcp_report','retrieve'];
const approved = ['auto','full-access','allow-once','automatic','session-auto-new-document','trust-shell','session-trust','session-task','session-npm-test'];

function validCause(name: string, {code,category,effect}: Failure): boolean {
 const mutating=name==='write'||name==='edit';
 if(effect==='partial' && (!mutating || !['approval_invalidated','file_error','tool_failed'].includes(code)))return false;
 if(code.startsWith('shell_'))return name==='bash' && effect==='unknown';
 if(code.startsWith('mcp_')){
  if(name!=='mcp_report')return false;
  if(code==='mcp_unavailable')return effect==='none';
  return code==='mcp_rpc_error'||effect==='unknown';
 }
 if(category==='upstream'||category==='transport'||code==='synthetic_dns'||code==='destination_denied'||code==='document_denied')return name==='web_fetch';
 if(code==='invalid_output' && (mutating||name==='bash'))return effect==='unknown';
 if(code==='edit_conflict')return name==='edit' && effect==='none';
 if(code==='repeated_read')return name==='web_fetch';
 if(code==='repeated_missing')return name==='read';
 if(code==='file_error'||code==='file_not_found'||code==='unsupported_target')return name==='read'||mutating;
 if(code==='scope_denied')return name==='read'||name==='web_fetch';
 if(code.startsWith('browser_'))return name==='open_url' && (code==='browser_failed' ? effect==='unknown' : effect==='none');
 if(code.startsWith('approval_'))return effect==='none'||mutating;
 return true;
}

function consistentAuthorization(call: Call, runId: unknown, audit: JsonObject, failure?: Failure): boolean {
 const code=failure?.code;
 if(audit.callId!==call.id||audit.tool!==call.name||audit.runId!==undefined&&audit.runId!==runId)return false;
 const decision=audit.decision;
 if(audit.reason==='settings_deny'||decision==='deny')
  return (decision===undefined||decision==='deny') && code==='permission_denied' && failure?.effect==='none';
 if(decision===undefined)return true; // Some earlier receipts predate the decision field.
 if(typeof decision!=='string')return false;
 if(!approved.includes(decision))return decision===code && decision.startsWith('approval_') && failure?.effect==='none';
 if(decision==='auto' && !['bash','write'].includes(call.name))return false;
 if(decision==='full-access' && !['bash','write','open_url'].includes(call.name))return false;
 if(decision==='session-auto-new-document' && call.name!=='write')return false;
 if(['trust-shell','session-trust','session-task','session-npm-test'].includes(decision) && call.name!=='bash')return false;
 // Rechecks may invalidate a grant after a partial operation, but the
 // operator cannot both approve and decline the same invocation.
 return code!=='approval_denied' && code!=='approval_unavailable' && code!=='permission_denied';
}

function shellReceipt(call: Call, d: JsonObject, failure?: Failure): boolean {
 const {command,spawned,exitCode,signal,status}=d;
 if(d.effects!==undefined||command!==undefined && command!==call.args?.command)return false;
 if(spawned!==undefined && typeof spawned!=='boolean')return false;
 if(exitCode!=null && (typeof exitCode!=='number'||!Number.isInteger(exitCode)||exitCode<0||exitCode>255))return false;
 if(signal!=null && (typeof signal!=='string'||exitCode!=null))return false;
 if(!failure)return spawned!==false && signal==null && (exitCode===undefined||exitCode===0) &&
   (status===undefined||status==='completed');
 const code=failure.code;
 const executed=spawned===true || exitCode!=null || signal!=null;
 if(executed && (spawned===false||failure.effect!=='unknown'||!(code.startsWith('shell_')||code==='cancelled')))return false;
 if(code==='shell_exit' && (spawned===false||signal!=null||exitCode===null||exitCode===0))return false;
 switch(status){
  case undefined: return true;
  case 'failed': return code===(exitCode!=null?'shell_exit':'shell_failed') && spawned!==false;
  case 'timed_out': return code==='shell_timeout' && spawned!==false;
  case 'cancelled': return code==='cancelled'||spawned===false && code==='shell_failed';
  case 'spawn_failed': return code==='shell_failed' && exitCode==null;
  default: return false;
 }
}

// Cross-check every native receipt, including a generic content success.
// A custom tool owns its own detail schema. Never infer a cause from text.
function consistent(call: Call, runId: unknown, result: ToolResult): boolean {
 const {name}=call, {outcome,details:d}=result;
 const failure=outcome?.kind==='failure'?outcome:undefined;
 if(failure && !validCause(name,failure))return false;
 if(name==="web_fetch" && failure?.code.startsWith("approval_") &&
    (!object(d)||!object(d.authorization)||d.authorization.reason!=="strict_document_read"))return false;
 if(d===undefined||!outcome&&result.isError)return true;
 const native=nativeNames.includes(name);
 if(!object(d))return !native||!outcome;
 const code=failure?.code;
 const audit=d.authorization;
 // Session policy can deny even a custom tool. Its other fields are opaque.
 if(!native && !(object(audit)&&audit.reason==='settings_deny'))return true;
 if(audit!==undefined){
  if(!object(audit)||!consistentAuthorization(call,runId,audit,failure))return false;
  if(typeof audit.workspace==='string'){
   if(d.cwd!==undefined && d.cwd!==audit.workspace)return false;
   if(d.path!==undefined && typeof call.args?.path==='string' && d.path!==resolve(audit.workspace,call.args.path))return false;
  }
 }
 if(d.runId!==undefined&&d.runId!==runId || d.callId!==undefined&&d.callId!==call.id || d.toolCallId!==undefined&&d.toolCallId!==call.id)return false;
 if(d.boundary!==undefined && (!object(d.boundary)||d.boundary.callId!==call.id||
   d.boundary.runId!==undefined&&d.boundary.runId!==runId))return false;

 if(d.code!==undefined){
  // Docker records a numeric exit status. Other built-in receipts use
  // a failure code, sometimes a more specific policy reason.
  if(typeof d.code==='number'){
   if(!Number.isSafeInteger(d.code)||(d.code!==0)!==result.isError)return false;
  }else{
   if(typeof d.code!=='string'||!code)return false;
   const policy=d.code.startsWith('native_sandbox_')||d.code.startsWith('fallback_')||d.code==='mcp_disabled_in_host_fallback';
   if(d.code!==code && !(policy&&code==='permission_denied') &&
    !(code==='tool_failed'&&(name==='retrieve'||d.code.startsWith('fallback_'))) &&
    !(code==='mcp_call_uncertain'&&d.code==='approval_invalidated'))return false;
  }
 }

 // Generic content cannot bypass a present native success receipt. A
 // custom result without such a receipt is still just a content result.
 if(outcome?.kind==='success' && outcome.data.kind==='content'){
  if((name==='read'||name==='write'||name==='edit') && d.effects!==undefined)toolSuccess(name,result,call.args);
  if(name==='bash' && d.spawned!==undefined)toolSuccess(name,result,call.args);
 }
 if(name==='open_url')return !d.effects && !d.spawned && (failure ? d.status===undefined :
   outcome?.kind==='success' && outcome.data.kind==='open_url' && object(audit) && audit.reason==='host_browser' &&
   (audit.decision==='allow-once'||audit.decision==='full-access'));
 if(name==='bash')return shellReceipt(call,d,failure);
 if(d.spawned!==undefined||d.exitCode!==undefined||d.signal!==undefined)return false;
 if(d.status!==undefined && (failure?d.status!=='failed'&&d.status!=='cancelled':d.status!=='completed'))return false;
 if(name==='mcp_report' && d.requestId!==undefined){
  if(typeof d.requestId!=='number'||!Number.isSafeInteger(d.requestId)||d.requestId<1)return false;
  if(failure && (failure.effect!=='unknown'||!failure.code.startsWith('mcp_')))return false;
 }
 if(d.effects!==undefined){
  const e=d.effects;
  if(!['read','write','edit'].includes(name)||!object(e)
   ||!Array.isArray(e.directories)||!e.directories.every(p=>typeof p==='string')
   ||typeof e.fileCreated!=='boolean'||typeof e.contentWritten!=='boolean')return false;
  const changed=e.directories.length>0||e.fileCreated||e.contentWritten;
  if(changed && name==='read')return false;
  if(failure)return changed===(failure.effect==='partial');
  if(name!=='read' && !e.contentWritten)return false;
 }
 return true;
}

// A replayed record is untyped. Recheck the version, flag, exact diagnostics
// and success receipt before using it. No error text participates in recovery.
function inspect(call: Call, event: Record<string,unknown>, pages: Map<string,string>): void {
 const text = typeof event.text === 'string' ? event.text : undefined;
 if(event.outcome!==undefined || event.details!==undefined){
  try {
   const outcome = event.outcome as ToolOutcome|undefined;
   if(outcome?.kind === 'success' && text === undefined)throw Error();
   const result:ToolResult = {toolName:call.name,toolCallId:call.id,isError:event.isError===true,
    content:[{type:'text',text:text??''}],details:event.details as ToolResult['details'],outcome};
   validateToolOutcome(result,call.args);
   if(event.pageOffset!==undefined && (outcome?.kind!=='success'||outcome.data.kind!=='web_fetch'))throw Error();
   if(!consistent(call,event.runId,result))throw Error();
   call.readSummary=readSummary(result,pages);
   if(outcome?.kind==='success' && outcome.data.kind==='read' && text?.trim() && typeof call.args?.path==='string'){
    call.localTextFrom=call.args.path.replace(/^\.\//,'');
   }
   if(outcome?.kind==='success' && (outcome.data.kind==='web_fetch'||outcome.data.kind==='page_reference')){
    const page=JSON.parse(text!);
    const url=documentUrl(page.requestedUrl).href;
    const requested=call.args?.url;
    if(requested!==undefined && requested!=='[see settled source]' && documentUrl(requested).href!==url)throw Error();
    if(outcome.data.kind==='page_reference'){
     if(call.args?.offset!==undefined && call.args.offset!==outcome.data.offset)throw Error();
     validatePageHistory(result,{url,offset:outcome.data.offset},pages);
    }else{
     const source=documentUrl(page.source);
     if(object(result.details) && result.details.transport==='macos-vpn'){
      if(!githubVpnOrigin(source)||!call.readSummary||!object(result.details.webRead)||!result.details.webRead.sent)throw Error();
      call.readSummary.text+=' · macOS VPN';
     }
     // Older archives omitted the offset. Their bodies remain readable, but
     // absence cannot establish that a later reference matches page zero.
     const offset=event.pageOffset===undefined?call.args?.offset:event.pageOffset;
     if(page.offset!==undefined && page.offset!==offset)throw Error();
     if(offset!==undefined){
      if(typeof offset!=='number'||!Number.isSafeInteger(offset)||offset<0 ||
       call.args?.offset!==undefined && call.args.offset!==offset ||
       page.nextOffset!==undefined && page.nextOffset<=offset)throw Error();
      validatePageHistory(result,{url,offset},pages);
     }
     if(page.untrustedDocument.trim())call.webTextFrom=url;
    }
   }
   call.outcome=outcome;
  } catch {
   call.malformed=true;
   if(!event.isError)call.status='Unverified';
   return;
  }
 }
 call.resultText=text;
}

function guidance(failure: Failure): string {
 const reason=failure.explanation;
 if(failure.effect!=='none')return reason+' Verify effects before retrying.';
 switch(failure.code){
  case 'file_not_found': return 'File missing. Supply the correct path or contents.';
  case 'repeated_missing': return 'File still missing. Supply the correct path or contents.';
  case 'destination_denied': return 'Public destination denied. Check DNS or supply the document.';
  case 'transport_timeout': return reason+' Check connectivity.';
  case 'permission_denied': case 'approval_denied': case 'cancelled': return reason+' Stop here.';
  case 'approval_unavailable': case 'approval_invalidated':
  case 'mcp_unavailable': case 'mcp_tool_error': case 'mcp_rpc_error': case 'mcp_call_uncertain':
   return reason+' Ask the operator.';
  case 'invalid_output': case 'tool_failed': return reason+' Inspect the tool before retrying.';
  default: return reason;
 }
}
/** Display-only state. Retains labels and the public result text exposed by :details. */
export class ToolActivity {
 readonly calls: Call[] = [];
 private readonly pages = new Map<string,string>();
 private readonly byId = new Map<string, Call>();
 private firstRunning = 0;
 private settled = 0;
 private failed = 0;
 private unverified = 0;
 private invalid = false;
 private latest?: Call;
 readonly runId: string;
 constructor(runId: string) {this.runId=runId;}
 observe(event: Record<string, unknown>): void {
  if(event.type!=='tool.started'&&event.type!=='tool.settled')return;
  if(event.runId!==this.runId||typeof event.toolCallId!=='string'||!event.toolCallId||typeof event.toolName!=='string'||!event.toolName){this.invalid=true;return;}
  const previous=this.byId.get(event.toolCallId);
  if(event.type==='tool.started'){
   if(previous){this.invalid=true;return;}
   const name=event.toolName;
   const args=event.arguments;
   const path=args&&typeof args==='object'&&!Array.isArray(args)?(args as Record<string,unknown>).path:undefined;
   const label=['read','write','edit'].includes(name)&&typeof path==='string'&&path.length>0?`${terminalText(name)} · ${terminalText(basename(path))}`:terminalText(name);
   const call: Call = {id:event.toolCallId,name,label,status:'Running',args:(args??{}) as JsonObject};
   this.calls.push(call);
   this.byId.set(call.id, call);
  }else{
   if(!previous||previous.name!==event.toolName||previous.status!=='Running'||typeof event.isError!=='boolean'){this.invalid=true;return;}
   previous.status=event.isError?'Error':'Returned';this.latest=previous;
   inspect(previous,event,this.pages);
   delete previous.args;
   if(previous.malformed&&!event.isError)this.unverified++;
   this.settled++;
   if(event.isError)this.failed++;
   // Settlements may arrive in any order. Each finished slot is skipped only once.
   while(this.firstRunning < this.calls.length && this.calls[this.firstRunning]!.status !== 'Running'){
    this.firstRunning++;
   }
  }
 }
 seal(): void {this.pages.clear();if(this.settled !== this.calls.length)this.invalid=true;}
 confirmedReadOnly(admitted: number): boolean {
  return !this.invalid && admitted === this.settled && admitted === this.calls.length &&
    this.calls.every(call => !call.malformed && (call.name === 'read' || call.name === 'web_fetch'));
 }
 get outcomes(): string {
  return this.invalid ? 'Activity unavailable · inconsistent records' : `${this.settled - this.failed - this.unverified} succeeded · ${this.failed} failed${this.unverified?` · ${this.unverified} unverified`:""}`;
 }
 get liveAction(): string {
  if(this.invalid)return 'Activity unavailable';
  const running=this.calls[this.firstRunning];
  return running?'running '+terminalText(running.name):this.outcomes;
 }
 get summary(): string {
  if(this.invalid)return 'Activity unavailable · inconsistent records · View activity';
  if(this.latest?.malformed)return this.outcomes+' · Diagnostic unavailable · :details';
  const running=this.calls[this.firstRunning];
  return running?`running ${terminalText(running.name)} · ${this.outcomes} · View activity`:`${this.outcomes} · latest ${this.latest?.label??'unavailable'} · View activity`;
 }
 // Render once at settlement. Never scan past calls on a streaming redraw.
 get settledSummary(): string {
  if(this.invalid)return this.summary;
  const degraded = this.calls.find(c=>!c.malformed && c.readSummary?.degradation)?.readSummary?.degradation;
  const browser=this.calls.find(c=>!c.malformed && c.name==='open_url');
  if(browser?.outcome?.kind==='failure'&&this.failed===1&&!this.unverified)return this.outcomes+' · Browser: '+browser.outcome.explanation+' Copy the public link manually. · :details';
  if(browser?.outcome?.kind==='success'&&!this.failed&&!this.unverified)return this.outcomes+' · Launcher accepted · browser unverified · :details';
  if(!this.failed&&!this.unverified)return degraded ? this.outcomes+' · '+degraded+' · :details' : this.summary;
  let primary:Failure|undefined,waitSeconds:number|undefined;
  let name='',laterResult=false,uncertain=false;
  for(const call of this.calls){
   if(call.malformed)uncertain=true;
   const o=call.outcome;
   if(o?.kind==='success' && call.name===name)laterResult=true;
   if(o?.kind!=='failure')continue;
   if(o.effect!=='none'){primary=o;laterResult=false;break;}
   if(!primary){primary=o;name=call.name;waitSeconds=call.readSummary?.waitSeconds;}
  }
  const reason=waitSeconds&&!laterResult&&primary?.effect==='none'
    ? `${primary.code==='rate_limited'?'Upstream rate limit reached.':primary.explanation} Wait at least ${waitSeconds}s.`
    : primary?(laterResult?'Earlier attempt: ':'')+guidance(primary):'Diagnostic unavailable.';
  const caution=uncertain && (!primary || primary.effect==='none')?' Verify effects before retrying.':!primary?' Check prior effects.':'';
  const manual=this.calls.some(c=>c.name==='open_url'&&c.outcome?.kind==='failure')?' Copy the public link manually.':'';
  return this.outcomes+' · '+(degraded?degraded+' · ':'')+reason+caution+manual+' · :details';
 }
 evidence(task:string, status:unknown) {
  const question=repositoryQuestion(task);
  if(!question?.modelRead)return;
  if(question.comparison){
   const text=this.comparison(task,status,question.comparison);
   return text?{title:"Comparison",text}:undefined;
  }
  // A model can finish without retrieving its sources. Never derive a
  // document count or evidence completeness from the answer it wrote.
  const reads=this.calls.filter(call=>call.name==="web_fetch");
  const title="Public sources";
  if(this.invalid||reads.some(c=>c.malformed))return {title,text:"Evidence unverified · Check :details."};
  if(!reads.length)return {title,text:"No public document read · Check :details."};
  if(!reads.some(c=>c.webTextFrom))return {title,text:"Evidence unavailable · Supply public text or a working URL."};
  if(reads.some(c=>c.status==="Error"||c.readSummary?.degradation))
   return {title,text:"Partial evidence · Check source coverage in :details."};
 }
 private comparison(task:string,status:unknown,scope:NonNullable<RepositoryQuestion["comparison"]>):string|undefined {
  if(this.invalid)return 'Comparison evidence unverified · Check the source records in :details.';
  const files=new Set<string>(), urls=new Set<string>();
  const decoded=decodeTaskInput(task);
  const snapshots=decoded?.attachments;
  const skills=decoded?.version===2 ? decoded.skills : undefined;
  let localAttempts=0,webAttempts=0,localErrors=0,webErrors=0;
  for(const call of this.calls){
   if(call.name==='read'){
    localAttempts++;
    if(call.status==='Error')localErrors++;
    if(call.localTextFrom && scope.files.has(call.localTextFrom))files.add(call.localTextFrom);
   }
   if(call.name==='web_fetch'){
    webAttempts++;
    if(call.status==='Error')webErrors++;
    if(call.webTextFrom && scope.urls.has(call.webTextFrom))urls.add(call.webTextFrom);
   }
  }
  const recorded=new Set(snapshots?.filter(s=>s.text.trim()).map(s=>s.path));
  const local=skills ? skills.filter(s=>s.source&&recorded.has(s.source)).length : snapshots ? recorded.size : files.size;
  const total=skills?.length??snapshots?.length??scope.files.size;
  // Only count distinct requests with nonblank body text. A GitHub license
  // endpoint may be useful, but it cannot fill a different direct URL slot.
  const direct=[...urls].filter(url=>scope.suppliedUrls.has(url)).length;
  const multiple=scope.suppliedUrls.size>1;
  const missingLocal=local<total;
  const degraded=this.calls.some(call=>!call.malformed && call.readSummary?.degradation);
  const overviewOnly=!degraded && urls.size>0 && [...urls].every(url=>/^https:\/\/github\.com\/[^/?#]+\/[^/?#]+\/?$/.test(url));
  const missingWeb=scope.suppliedUrls.size>0 && (!urls.size || multiple&&direct<scope.suppliedUrls.size);
  if(skills && !scope.suppliedUrls.size)return "Skill snapshots "+local+"/"+total+
    (missingLocal?" · Supply missing skill text.":" · Inspect sources in :details.");

  if(!degraded&&!overviewOnly&&!skills&&!missingLocal&&!missingWeb&&!this.failed&&!this.unverified&&status==='completed')return;
  const missing=(attempts:number,errors:number)=>!attempts?'not attempted':attempts===errors?'failed':'no verified text';
  const left=skills?`Skill snapshots ${local}/${total}`:snapshots?`${local}/${total} snapshots with text`:local?`Local text ${local}/${total}`:'Local read '+missing(localAttempts,localErrors);
  const right=!urls.size?'Web fetch '+missing(webAttempts,webErrors)
   :multiple?`Web text from ${direct}/${scope.suppliedUrls.size} supplied URLs`+(urls.size>direct?' and related endpoints':'')
   :'Web text received';
  const label=!local&&!urls.size?'Evidence unavailable':missingLocal||missingWeb||overviewOnly||degraded?'Partial evidence':'Source retrieval';
  const next=missingLocal&&missingWeb?'Supply local and public text.':missingLocal?'Supply missing local files or text.'
   :missingWeb?'Supply public text or a working URL.':'Check source coverage in :details.';
  if(overviewOnly)return [label,left,right+" (repository overview only)",
    ...(missingLocal||missingWeb?[next]:[]),"Supply the exact document URL or text."].join(" · ");
  return [label,left,right,next].join(' · ');
 }
 lookup(id: unknown): Call | undefined {
  if(!this.invalid && typeof id==='string')return this.byId.get(id);
 }
 get lines(): string[] {
  if(this.invalid)return ['Activity unavailable · inconsistent records'];
  return this.calls.map((call,i)=>{
   const o=call.outcome;
   if(call.malformed)return `${i+1}. Diagnostic unavailable · effect=unknown · Verify effects before retrying. · ${call.status}`;
   const read=call.readSummary?' · '+call.readSummary.text:'';
   if(o?.kind==='failure'){
    const name=nativeNames.includes(call.name)?call.name:'tool';
    return `${i+1}. ${name} · ${o.code} · recovery=${o.recovery} · effect=${o.effect}${read} · Error`;
   }
   return `${i+1}. ${terminalText(call.name)} · ${call.label}${read} · ${call.status}`;
  });
 }
 get copyLines(): string[] {
  if(this.invalid)return this.lines;
  const labels=this.lines;
  return this.calls.flatMap((call,i)=>call.resultText===undefined?[labels[i]!]:[labels[i]!,call.resultText]);
 }
 static replay(records: readonly Record<string,unknown>[],runId:string): ToolActivity {
  const result=new ToolActivity(runId);
  let starts=0, terminals=0;
  for(const record of records){
   if(record.type==='run.started' || record.type==='run.terminal'){
    if(record.runId!==runId)result.invalid=true;
    if(record.type==='run.started')starts++;
    else {if(starts!==1)result.invalid=true;terminals++;}
   }else if(record.type==='tool.started'||record.type==='tool.settled'){
    if(starts!==1||terminals!==0)result.invalid=true;
    result.observe(record);
   }
  }
  if(starts!==1 || terminals!==1)result.invalid=true;
  result.seal();return result;
 }
}
