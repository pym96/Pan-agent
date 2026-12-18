import { basename } from 'node:path';
import { terminalText } from './daily-editor.ts';

type Call = { id: string; name: string; label: string; resultText?: string; status: 'Running'|'Returned'|'Error' };
/** Display-only state. Retains labels and the public result text exposed by :details. */
export class ToolActivity {
 readonly calls: Call[] = [];
 private readonly byId = new Map<string, Call>();
 private firstRunning = 0;
 private settled = 0;
 private failed = 0;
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
   const call: Call = {id:event.toolCallId,name,label,status:'Running'};
   this.calls.push(call);
   this.byId.set(call.id, call);
  }else{
   if(!previous||previous.name!==event.toolName||previous.status!=='Running'||typeof event.isError!=='boolean'){this.invalid=true;return;}
   previous.status=event.isError?'Error':'Returned';this.latest=previous;
   if(typeof event.text==='string')previous.resultText=event.text;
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
    this.calls.every(call => call.name === 'read' || call.name === 'web_fetch');
 }
 get outcomes(): string {
  return this.invalid ? 'Activity unavailable · inconsistent records' : `${this.settled - this.failed} succeeded · ${this.failed} failed`;
 }
 get summary(): string {
  if(this.invalid)return 'Activity unavailable · inconsistent records · View activity';
  const running=this.calls[this.firstRunning];
  return running?`running ${terminalText(running.name)} · ${this.outcomes} · View activity`:`${this.outcomes} · latest ${this.latest?.label??'unavailable'} · View activity`;
 }
 get lines(): string[] {
  if(this.invalid)return ['Activity unavailable · inconsistent records'];
  return this.calls.map((call,i)=>`${i+1}. ${terminalText(call.name)} · ${call.label} · ${call.status}`);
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
   if(record.type==='run.started' && record.runId===runId)starts++;
   else if(record.type==='run.terminal' && record.runId===runId)terminals++;
   else result.observe(record);
  }
  if(starts!==1 || terminals!==1)result.invalid=true;
  result.seal();return result;
 }
}
