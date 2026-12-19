import { basename } from 'node:path';
import { decodeAttachedTask } from '../input/task-envelope.ts';
import type { JsonObject, ToolOutcome, ToolResult } from '../protocol/canonical-protocol.ts';
import { validateToolOutcome } from '../protocol/tool-outcome.ts';
import { repositoryQuestion } from '../runtime/repository-overview.ts';
import { terminalText } from './daily-editor.ts';

type Failure = Extract<ToolOutcome,{kind:'failure'}>;
type Call = {
 id: string; name: string; label: string; args?: JsonObject; resultText?: string;
 status: 'Running'|'Returned'|'Error'|'Unverified';
 outcome?: ToolOutcome; malformed?: boolean; webTextFrom?: string; localTextFrom?: string;
};

// A known code alone is insufficient. For example, a web failure cannot
// explain a local read. Generic validation and policy failures span tools.
function compatible(name: string, failure: Failure): boolean {
 const {code,category}=failure;
 if(code.startsWith('shell_'))return name==='bash';
 if(code.startsWith('mcp_'))return name==='mcp_report';
 if(category==='upstream'||category==='transport'||code==='destination_denied'||code==='document_denied')return name==='web_fetch';
 if(code==='edit_conflict')return name==='edit';
 if(code==='repeated_missing')return name==='read';
 if(code==='file_error'||code==='file_not_found')return ['read','write','edit'].includes(name);
 return true;
}

// A replayed record is untyped. Recheck the version, flag, exact diagnostics
// and success receipt before using it. No error text participates in recovery.
function inspect(call: Call, event: Record<string,unknown>): void {
 const text = typeof event.text === 'string' ? event.text : undefined;
 if(event.outcome !== undefined){
  try {
   const outcome = event.outcome as ToolOutcome;
   if(outcome.kind === 'success' && text === undefined)throw Error();
   const result:ToolResult = {toolName:call.name,toolCallId:call.id,isError:event.isError===true,
    content:[{type:'text',text:text??''}],details:event.details as ToolResult['details'],outcome};
   validateToolOutcome(result,call.args);
   if(outcome.kind==='failure'&&!compatible(call.name,outcome))throw Error();
   if(outcome.kind==='success' && outcome.data.kind==='read' && text?.trim() && typeof call.args?.path==='string'){
    call.localTextFrom=call.args.path.replace(/^\.\//,'');
   }
   if(outcome.kind==='success' && outcome.data.kind==='web_fetch'){
    const page=JSON.parse(text!);
    if(page.untrustedDocument.trim())call.webTextFrom=page.requestedUrl;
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
  case 'shell_exit': case 'shell_failed': case 'shell_timeout': return reason+' Check the command.';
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
   inspect(previous,event);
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
 seal(): void {if(this.settled !== this.calls.length)this.invalid=true;}
 confirmedReadOnly(admitted: number): boolean {
  return !this.invalid && admitted === this.settled && admitted === this.calls.length &&
    this.calls.every(call => !call.malformed && (call.name === 'read' || call.name === 'web_fetch'));
 }
 get outcomes(): string {
  return this.invalid ? 'Activity unavailable · inconsistent records' : `${this.settled - this.failed - this.unverified} succeeded · ${this.failed} failed${this.unverified?` · ${this.unverified} unverified`:""}`;
 }
 get summary(): string {
  if(this.invalid)return 'Activity unavailable · inconsistent records · View activity';
  const running=this.calls[this.firstRunning];
  return running?`running ${terminalText(running.name)} · ${this.outcomes} · View activity`:`${this.outcomes} · latest ${this.latest?.label??'unavailable'} · View activity`;
 }
 // Render once at settlement. Never scan past calls on a streaming redraw.
 get settledSummary(): string {
  if(this.invalid||(!this.failed&&!this.unverified))return this.summary;
  let primary:Failure|undefined;
  let name='',laterResult=false;
  for(const call of this.calls){
   const o=call.outcome;
   if(o?.kind==='success' && call.name===name)laterResult=true;
   if(o?.kind!=='failure')continue;
   if(o.effect!=='none'){primary=o;laterResult=false;break;}
   if(!primary){primary=o;name=call.name;}
  }
  const reason=primary?(laterResult?'Earlier attempt: ':'')+guidance(primary):'Diagnostic unavailable. Check prior effects.';
  return this.outcomes+' · '+reason+' · :details';
 }
 comparison(task: string, status: unknown): string | undefined {
  const scope=repositoryQuestion(task)?.comparison;
  if(!scope)return;
  if(this.invalid)return 'Comparison evidence unverified · Check the source records in :details.';
  const files=new Set<string>(), urls=new Set<string>();
  const snapshots=decodeAttachedTask(task)?.attachments;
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
  const local=snapshots?.filter(s=>s.text.trim()).length??files.size;
  const total=snapshots?.length??scope.files.size;
  // Only count distinct requests with nonblank body text. A GitHub license
  // endpoint may be useful, but it cannot fill a different direct URL slot.
  const direct=[...urls].filter(url=>scope.suppliedUrls.has(url)).length;
  const multiple=scope.suppliedUrls.size>1;
  const missingLocal=local<total, missingWeb=!urls.size || multiple&&direct<scope.suppliedUrls.size;
  if(!missingLocal&&!missingWeb&&!this.failed&&!this.unverified&&status==='completed')return;
  const missing=(attempts:number,errors:number)=>!attempts?'not attempted':attempts===errors?'failed':'no verified text';
  const left=snapshots?`${local}/${total} snapshots with text`:local?`Local text ${local}/${total}`:'Local read '+missing(localAttempts,localErrors);
  const right=!urls.size?'Web fetch '+missing(webAttempts,webErrors)
   :multiple?`Web text from ${direct}/${scope.suppliedUrls.size} supplied URLs`+(urls.size>direct?' and related endpoints':'')
   :'Web text received';
  const label=!local&&!urls.size?'Evidence unavailable':missingLocal||missingWeb?'Partial evidence':'Source retrieval';
  const next=missingLocal&&missingWeb?'Supply local and public text.':missingLocal?'Supply missing local files or text.'
   :missingWeb?'Supply public text or a working URL.':'Check source coverage in :details.';
  return [label,left,right,next].join(' · ');
 }
 lookup(id: unknown): Call | undefined {
  if(!this.invalid && typeof id==='string')return this.byId.get(id);
 }
 get lines(): string[] {
  if(this.invalid)return ['Activity unavailable · inconsistent records'];
  return this.calls.map((call,i)=>{
   const o=call.outcome;
   if(call.malformed)return `${i+1}. Diagnostic unavailable · ${call.status}`;
   if(o?.kind==='failure'){
    const name=['read','write','edit','web_fetch','bash','mcp_report','retrieve'].includes(call.name)?call.name:'tool';
    return `${i+1}. ${name} · ${o.code} · recovery=${o.recovery} · effect=${o.effect} · Error`;
   }
   return `${i+1}. ${terminalText(call.name)} · ${call.label} · ${call.status}`;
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
