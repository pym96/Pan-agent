import { randomUUID } from 'node:crypto';
import { resolveKernelLimits, type KernelLimits } from '../runtime/agent-kernel.ts';
import { addUsage, ZERO_REPORTED_USAGE, UNAVAILABLE, validateUsage, type Usage } from '../protocol/canonical-protocol.ts';

export type Counts = {modelCalls:number;toolCalls:number};
export type Ticket = {id:string;kind:'model'|'tools';count:number};
export interface Admission {
 snapshot(): Counts;
 admit(kind:Ticket['kind'],count:number):Promise<Ticket | undefined>;
 settle(ticket:Ticket,usage?:Usage):Promise<void>;
 check():Promise<void>;
}
export type AdmissionFactory = (runId:string,limits:KernelLimits,restored:Counts)=>Promise<Admission>;
export type AccountingSink = (event:Record<string,unknown>)=>Promise<void>;
/** One ledger owns both per-run and enclosing reservations. Persistence is a pre-effect barrier. */
export class BudgetLedger {
 private total:Counts={modelCalls:0,toolCalls:0};
 private runs=new Set<string>();
 private tickets=new Map<string,{ticket:Ticket;runId:string;settled:boolean}>();
 private usage:Usage=ZERO_REPORTED_USAGE;
 private queue:Promise<unknown>=Promise.resolve();
 private readonly outer:Partial<Counts>; private readonly guard:()=>void; private readonly record:AccountingSink;
 constructor(outer:Partial<Counts>={},guard:()=>void=()=>{},record:AccountingSink=async()=>{}) {
 this.outer=outer;this.guard=guard;this.record=record;
  for(const n of Object.values(outer))if(!Number.isSafeInteger(n)||Number(n)<0)throw Error('invalid_outer_budget');
 }
 snapshot(){const uncertain=[...this.tickets.values()].some(e=>e.ticket.kind==='model'&&!e.settled);return {...this.total,usage:structuredClone(uncertain?UNAVAILABLE:this.usage)};}
 private enqueue<T>(operation:()=>Promise<T>):Promise<T> {
  const result = this.queue.then(operation);
  this.queue = result.catch(() => {});
  return result;
 }
 async begin(runId:string,limits:KernelLimits,restored:Counts={modelCalls:0,toolCalls:0}):Promise<Admission>{
  if (!runId) throw Error('duplicate_run_identity');
  limits = resolveKernelLimits(limits);
  const counts = {...restored};
  if (counts.modelCalls === undefined || counts.toolCalls === undefined ||
      Object.values(counts).some(n => !Number.isSafeInteger(n) || n < 0)) {
   throw Error('invalid_restored_budget');
  }
  await this.enqueue(async () => {
   if (this.runs.has(runId)) throw Error('duplicate_run_identity');
   const modelCalls = this.total.modelCalls + counts.modelCalls;
   const toolCalls = this.total.toolCalls + counts.toolCalls;
   if (!Number.isSafeInteger(modelCalls) || !Number.isSafeInteger(toolCalls)) throw Error('restored_budget_overflow');
   // A rejected acknowledgement may follow a durable write. Reconcile the sink before retrying in that case.
   await this.record({type:'budget.run', runId, limits, restored:{...counts}});
   this.runs.add(runId);
   this.total = {modelCalls, toolCalls};
   if (counts.modelCalls > 0) this.usage = UNAVAILABLE;
  });
  return {
   snapshot:()=>({...counts}),check:async()=>this.guard(),
   admit:(kind,count)=>this.enqueue(async()=>{
     this.guard();if(!Number.isSafeInteger(count)||count<=0)throw Error('invalid_reservation');
     const key=kind==='model'?'modelCalls':'toolCalls';const cap=kind==='model'?limits.maxModelTurns:limits.maxToolSteps;
     if((cap!==null&&counts[key]+count>cap)||(this.outer[key]!==undefined&&this.total[key]+count>this.outer[key]!)||!Number.isSafeInteger(this.total[key]+count))return undefined;
     const ticket={id:randomUUID(),kind,count};
     await this.record({type:'budget.reserved',runId,ticket});
     // A persisted reservation is charged even if stop arrives during persistence.
     counts[key]+=count;this.total[key]+=count;this.tickets.set(ticket.id,{ticket,runId,settled:false});
     this.guard();return ticket;
   }),
   settle:(ticket,usage)=>this.enqueue(async()=>{
     const entry=this.tickets.get(ticket.id);if(!entry||entry.runId!==runId||JSON.stringify(entry.ticket)!==JSON.stringify(ticket))throw Error('unknown_reservation');
     if(entry.settled)return;
     const observed=ticket.kind==='model'?(usage??UNAVAILABLE):undefined;if(observed)validateUsage(observed);
     await this.record({type:'budget.settled',runId,ticket,...(observed?{usage:observed}:{})});entry.settled=true;
     if(observed)this.usage=addUsage(this.usage,observed);
   }),
  };
 }
}
