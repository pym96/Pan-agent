import test from 'node:test';
import assert from 'node:assert/strict';
import { BudgetLedger } from '../src/execution/admission.ts';
import { ExecutionController,GoalController,parseDuration,waitUntil,type Clock,type TaskRunner,type ExecutionPlan,type Verdict } from '../src/execution/controller.ts';
class FakeClock implements Clock {
 time=0;timers:{due:number;resolve:()=>void;reject:(e:Error)=>void;signal:AbortSignal;abort:()=>void}[]=[];
 now(){return this.time;}
 sleep(ms:number,signal:AbortSignal){return new Promise<void>((resolve,reject)=>{if(signal.aborted){reject(Error('cancelled'));return;}const timer={due:this.time+ms,resolve,reject,signal,abort:()=>{this.timers=this.timers.filter(t=>t!==timer);reject(Error('cancelled'));}};this.timers.push(timer);signal.addEventListener('abort',timer.abort,{once:true});});}
 async drain(){for(let i=0;i<60;i++)await Promise.resolve();}
 async advance(to:number){while(true){await this.drain();const next=this.timers.filter(t=>t.due<=to).sort((a,b)=>a.due-b.due)[0];if(!next)break;this.time=next.due;this.timers=this.timers.filter(t=>t!==next);next.signal.removeEventListener('abort',next.abort);next.resolve();}this.time=to;await this.drain();}
}
const plan:ExecutionPlan={mode:'loop',everyMs:300000,durationMs:3600000,objective:'check'};
const runner=(clock:FakeClock,starts:number[]):TaskRunner=>({run:async()=>{starts.push(clock.now());return {status:'completed',reason:'done'};},stop:async()=>true,preserve:async()=>{}});
test('EC02 fixed-rate immediate twelve ticks; exclusive deadline and wall clock irrelevant',async()=>{
 const clock=new FakeClock(),starts:number[]=[];const controller=new ExecutionController(clock);const result=controller.execute(plan,runner(clock,starts));await clock.advance(3600000);
 assert.deepEqual(starts,Array.from({length:12},(_,i)=>i*300000));assert.equal((await result).reason,'deadline_exceeded');
});
test('EC02 overruns skip missed ticks without overlap/catch-up',async()=>{
 const clock=new FakeClock(),starts:number[]=[];const r=runner(clock,starts);r.run=async({signal})=>{starts.push(clock.now());await clock.sleep(450000,signal);return {status:'completed',reason:'done'};};
 const result=new ExecutionController(clock).execute(plan,r);await clock.advance(3600000);assert.deepEqual(starts,[0,600000,1200000,1800000,2400000,3000000]);assert.equal((await result).reason,'deadline_exceeded');
});
for(const text of ['0s','-1s','NaNs','1.1s','2147483648ms','999999999999999999999h'])test('EC02 invalid duration '+text,()=>assert.throws(()=>parseDuration(text)));
test('EC03 shared per-run/outer whole batch reservation; idempotent settlement and unknown usage',async()=>{
 const events:Record<string,unknown>[]=[];const ledger=new BudgetLedger({modelCalls:2,toolCalls:3},()=>{},async e=>{events.push(e);});const a=await ledger.begin('a',{maxModelTurns:2,maxToolSteps:2});
 const ticket=(await a.admit('model',1))!;await a.settle(ticket,{status:'unavailable'});await a.settle(ticket,{status:'unavailable'});assert.equal(events.filter(e=>e.type==='budget.settled').length,1);
 assert.equal(await a.admit('tools',3),undefined);assert.equal(a.snapshot().toolCalls,0);assert.ok(await a.admit('tools',2));
 const b=await ledger.begin('b',{maxModelTurns:2,maxToolSteps:2});assert.ok(await b.admit('model',1));assert.equal(await b.admit('model',1),undefined);assert.equal(await b.admit('tools',2),undefined);assert.ok(await b.admit('tools',1));assert.equal(ledger.snapshot().usage.status,'unavailable');assert.equal(ledger.snapshot().modelCalls,2);
});
test('EC03 checkpoint counters imported; failed admitted request remains charged',async()=>{
 const ledger=new BudgetLedger();const a=await ledger.begin('resume',{maxModelTurns:3,maxToolSteps:4},{modelCalls:2,toolCalls:3});assert.ok(await a.admit('model',1));assert.equal(await a.admit('model',1),undefined);assert.deepEqual(a.snapshot(),{modelCalls:3,toolCalls:3});await assert.rejects(ledger.begin('resume',{maxModelTurns:3,maxToolSteps:4}));
});
const goal:ExecutionPlan={...plan,mode:'goal',criteria:{version:'v1',identity:'trusted'},outer:{modelCalls:2}};
const verdict=(status:Verdict['status']):Verdict=>({status,candidateIdentity:'fixed',criteriaVersion:'v1',verifierIdentity:'trusted',detail:'assertion result'});
test('G01 G03 valid FAIL retries with feedback, last budget PASS may end early',async()=>{
 const clock=new FakeClock();let n=0;const tasks:string[]=[];const r:TaskRunner={run:async i=>{tasks.push(i.task);const a=await i.ledger.begin('r'+(++n),{maxModelTurns:1,maxToolSteps:1});assert.ok(await a.admit('model',1));return {status:'completed',reason:'claimed',candidate:{identity:'fixed'}};},verify:async()=>verdict(n===1?'FAIL':'PASS'),stop:async()=>true,preserve:async()=>{}};
 const result=await new GoalController(clock).execute(goal,r);assert.equal(result.reason,'succeeded');assert.equal(n,2);assert.match(tasks[1]!,/assertion result/);assert.equal(result.counts.modelCalls,2);assert.equal(clock.time,0);
});
for(const variant of ['unknown','stale','claimed'])test('G01 false completion cannot grant success '+variant,async()=>{
 const clock=new FakeClock();const r=runner(clock,[]);r.run=async()=>({status:'completed',reason:'I succeeded',candidate:{identity:'fixed'}});r.verify=async()=>variant==='unknown'?verdict('UNKNOWN'):variant==='stale'?{...verdict('PASS'),candidateIdentity:'changed'}:{...verdict('PASS'),verifierIdentity:'worker'};
 assert.equal((await new GoalController(clock).execute(goal,r)).reason,'needs_review');
});
test('G03 exact deadline verifier PASS retained but cannot revive goal',async()=>{
 const clock=new FakeClock();const events:Record<string,unknown>[]=[];const r=runner(clock,[]);r.run=async()=>({status:'completed',reason:'done',candidate:{identity:'fixed'}});r.verify=async()=>{await clock.sleep(3600000,new AbortController().signal);return verdict('PASS');};
 const result=new GoalController(clock,async e=>{events.push(e);}).execute(goal,r);await clock.advance(3600000);assert.equal((await result).reason,'deadline_exceeded');assert.equal(events.filter(e=>e.type==='goal.verdict').length,1);
});
test('EC04 sleeping cancellation and unconfirmed stop are distinct',async()=>{
 const clock=new FakeClock(),starts:number[]=[];const controller=new ExecutionController(clock);const r=runner(clock,starts);r.stop=async()=>false;const result=controller.execute(plan,r);await clock.drain();controller.requestStop();await clock.drain();assert.equal((await result).reason,'stop_unconfirmed');assert.equal(starts.length,1);await assert.rejects(controller.execute(plan,r),/already_used/);
});
test('G03 cancel during verification cannot admit subsequent attempts or success',async()=>{
 const clock=new FakeClock();const controller=new GoalController(clock);const r=runner(clock,[]);let verifies=0;r.run=async()=>({status:'completed',reason:'done',candidate:{identity:'fixed'}});r.verify=async()=>{verifies++;controller.requestStop();return verdict('PASS');};assert.equal((await controller.execute(goal,r)).reason,'cancelled');assert.equal(verifies,1);
});
test('EC02 timer early wake is rechecked against monotonic due, never admitted early',async()=>{
 const clock=new FakeClock();const sleep=clock.sleep.bind(clock);let early=true;clock.sleep=(ms,signal)=>{if(ms===300000&&early){early=false;return sleep(ms-.25,signal);}return sleep(ms,signal);};
 const starts:number[]=[];const result=new ExecutionController(clock).execute(plan,runner(clock,starts));await clock.advance(3600000);await result;assert.deepEqual(starts,Array.from({length:12},(_,i)=>i*300000));
});
test('G02 periodic reconciliation observes active worker without overlapping dispatch',async()=>{
 const clock=new FakeClock(),starts:number[]=[],checks:number[]=[];const r=runner(clock,starts);r.run=async({signal})=>{starts.push(clock.now());await clock.sleep(450000,signal);return {status:'completed',reason:'done'};};r.reconcile=async()=>{checks.push(clock.now());};
 const result=new ExecutionController(clock).execute(plan,r);await clock.advance(3600000);await result;assert.equal(starts.length,6);assert.ok(checks.includes(300000));assert.equal(starts.includes(300000),false);
});
test('EC03 guard closes admission before effects and budget0 is supported only at outer level',async()=>{
 const outer=new BudgetLedger({modelCalls:0});const run=await outer.begin('a',{maxModelTurns:1,maxToolSteps:1});assert.equal(await run.admit('model',1),undefined);
 let closed=false;const ledger=new BudgetLedger({},()=>{if(closed)throw Error('deadline');});const next=await ledger.begin('b',{maxModelTurns:1,maxToolSteps:1});closed=true;await assert.rejects(next.admit('tools',1),/deadline/);assert.deepEqual(next.snapshot(),{modelCalls:0,toolCalls:0});
 await assert.rejects(ledger.begin('c',{maxModelTurns:0,maxToolSteps:1}));
});
test('EC03 admitted but unsettled or usage-less model request cannot report zero tokens',async()=>{
 const ledger=new BudgetLedger();const run=await ledger.begin('a',{maxModelTurns:2,maxToolSteps:1});const ticket=(await run.admit('model',1))!;assert.equal(ledger.snapshot().usage.status,'unavailable');await run.settle(ticket);assert.equal(ledger.snapshot().usage.status,'unavailable');
});
test('EC04 archive failure cannot prevent requested worker stop',async()=>{
 const clock=new FakeClock();let stopped=false;const r=runner(clock,[]);r.stop=async()=>{stopped=true;return true;};await assert.rejects(new ExecutionController(clock,async()=>{throw Error('disk failure');}).execute(plan,r));assert.equal(stopped,true);
});

// Phase-gate probes are offline; Stage B exercises actual readonly Docker verification.
import {DockerSandbox} from '../src/sandbox/docker.ts';
for (const failure of ['running','missing','wrong-owned','archive-tamper','unknown','cleaned']) {
 test(`archived goal verifier rejects ${failure} before starting a verifier`,async()=>{
  const box:any=Object.create(DockerSandbox.prototype);
  box.state={phase:['unknown','cleaned'].includes(failure)?failure:'archived'};
  box.queue=Promise.resolve();box.stop=async()=>{};
  let checked=false,volumes=0;
  box.checkArchive=async()=>{checked=true;if(failure==='archive-tamper')throw Error('archive_manifest_changed');};
  box.owned=async()=>{if(failure==='missing')throw Error('No such container');if(failure==='wrong-owned')throw Error('sandbox_identity_mismatch');return {State:{Running:failure==='running'}};};
  box.volumeOwned=async()=>{volumes++;throw Error('unexpected verifier admission');};
  await assert.rejects(box.verify('true',1));
  assert.equal(volumes,0);
  assert.equal(checked,!['unknown','cleaned'].includes(failure));
 });
}

// A scheduler wakeup is observable before the timeout is eligible on the monotonic clock.
test('verifier parent keeps a valid result after an early timeout wakeup', async (t) => {
 const { runVerifier } = await import('../src/execution/process-runner.ts');
 const original = globalThis.setTimeout;
 let early = false;
 t.mock.method(globalThis, 'setTimeout', (callback: () => void, ms: number, ...args: unknown[]) => {
  if (!early && ms > 4500 && ms <= 5000) {
   early = true;
   return original(callback, 1, ...args);
  }
  return original(callback, ms, ...args);
 });
 const result = await runVerifier('printf checked', process.cwd(), 5, new AbortController().signal);
 assert.equal(early, true);
 assert.deepEqual(result, {code:0,stdout:'checked',stderr:''});
});

test('absolute deadline re-arms after a fractional wake and cancellation removes that wake',async()=>{
 for(const cancel of [true,false]){
  const clock=new FakeClock(), control=new AbortController(), sleep=clock.sleep.bind(clock);
  const waits:number[]=[];let expired=0;
  clock.sleep=(ms,signal)=>{waits.push(ms);return sleep(waits.length===1?ms-0.0475:ms,signal);};
  const waiting=waitUntil(clock,2000,control.signal).then(()=>{expired++;});
  await clock.advance(1999.9525);
  assert.equal(expired,0);assert.deepEqual(waits,[2000,1]);assert.equal(clock.timers.length,1);
  if(cancel){control.abort();await assert.rejects(waiting);}
  else{await clock.advance(2001);await waiting;}
  await clock.advance(4000);
  assert.equal(expired,cancel?0:1);assert.deepEqual(waits,[2000,1]);assert.equal(clock.timers.length,0);
 }
});

const budgetLimits = {maxModelTurns: 4, maxToolSteps: 5};
const restoredBudget = {modelCalls: 1, toolCalls: 2};

test('budget registration failure leaves counts, usage and run identity available for a retry', async () => {
 const recorded: Record<string, unknown>[] = [];
 let fail = true;
 const ledger = new BudgetLedger({}, undefined, async event => {
  if (fail) throw Error('accounting write failed');
  recorded.push(event);
 });
 const empty = ledger.snapshot();
 await assert.rejects(ledger.begin('resume', budgetLimits, restoredBudget), /accounting write failed/);
 assert.deepEqual(ledger.snapshot(), empty);
 fail = false;
 const run = await ledger.begin('resume', budgetLimits, restoredBudget);
 assert.deepEqual(run.snapshot(), restoredBudget);
 assert.deepEqual(ledger.snapshot(), {...restoredBudget, usage: {status: 'unavailable'}});
 await assert.rejects(ledger.begin('resume', budgetLimits), /duplicate_run_identity/);
 assert.deepEqual(recorded, [{type: 'budget.run', runId: 'resume', limits: budgetLimits, restored: restoredBudget}]);
});

test('invalid registration and restored counter overflow leave no accounting event or claimed identity', async () => {
 const ids: unknown[] = [];
 const ledger = new BudgetLedger({}, undefined, async event => { ids.push(event.runId); });
 await ledger.begin('existing', budgetLimits, {modelCalls: 0, toolCalls: Number.MAX_SAFE_INTEGER});
 const baseline = ledger.snapshot();
 await assert.rejects(ledger.begin('', budgetLimits), /duplicate_run_identity/);
 await assert.rejects(ledger.begin('next', {...budgetLimits, maxModelTurns: 0}), /positive integer/);
 for (const value of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
  await assert.rejects(ledger.begin('next', budgetLimits, {modelCalls: value, toolCalls: 0}), /invalid_restored_budget/);
 }
 await assert.rejects(ledger.begin('next', budgetLimits, restoredBudget), /restored_budget_overflow/);
 assert.deepEqual(ledger.snapshot(), baseline);
 assert.deepEqual(ids, ['existing']);
 const next = await ledger.begin('next', budgetLimits);
 assert.equal(await next.admit('tools', 1), undefined);
 assert.deepEqual(ids, ['existing', 'next']);
});

function signalGate() {
 let open!: () => void;
 const wait = new Promise<void>(resolve => { open = resolve; });
 return {wait, open};
}

test('registration waits its turn with reservations, duplicate begins and repeated settlements', async () => {
 const entered = signalGate(), release = signalGate();
 const events: string[] = [];
 const ledger = new BudgetLedger({modelCalls: 2, toolCalls: 3}, undefined, async event => {
  events.push(event.type + '/' + event.runId);
  if (event.type === 'budget.run' && event.runId === 'restored') {
   entered.open();
   await release.wait;
  }
 });
 const first = await ledger.begin('first', budgetLimits);
 const ticket = (await first.admit('model', 1))!;
 const before = ledger.snapshot();
 const input = {...restoredBudget};
 const restored = ledger.begin('restored', budgetLimits, input);
 await entered.wait;
 const duplicate = assert.rejects(ledger.begin('restored', budgetLimits), /duplicate_run_identity/);
 const other = ledger.begin('other', budgetLimits);
 const denied = first.admit('model', 1);
 const remaining = first.admit('tools', 1);
 const settle = Promise.all([first.settle(ticket), first.settle(ticket)]);
 input.toolCalls = 0;
 assert.deepEqual(ledger.snapshot(), before);
 release.open();
 const [run, , otherRun, noTicket, toolTicket] = await Promise.all([restored, duplicate, other, denied, remaining, settle]);
 assert.deepEqual(run.snapshot(), restoredBudget);
 assert.equal(noTicket, undefined);
 assert.equal(toolTicket?.count, 1);
 assert.equal(await otherRun.admit('tools', 1), undefined);
 assert.deepEqual(ledger.snapshot(), {modelCalls: 2, toolCalls: 3, usage: {status: 'unavailable'}});
 assert.deepEqual(events, ['budget.run/first', 'budget.reserved/first', 'budget.run/restored',
  'budget.run/other', 'budget.reserved/first', 'budget.settled/first']);
});

test('registration queued behind a failing reservation checks its restored sum against committed state', async () => {
 const entered = signalGate(), release = signalGate();
 const ledger = new BudgetLedger({}, undefined, async event => {
  if (event.type === 'budget.reserved') {
   entered.open();
   await release.wait;
   throw Error('reservation failed');
  }
 });
 const run = await ledger.begin('active', budgetLimits);
 const reservation = assert.rejects(run.admit('tools', 1), /reservation failed/);
 await entered.wait;
 const restored = {modelCalls: 0, toolCalls: Number.MAX_SAFE_INTEGER};
 const registering = ledger.begin('import', budgetLimits, restored);
 await Promise.resolve();
 assert.deepEqual(run.snapshot(), {modelCalls: 0, toolCalls: 0});
 assert.equal(ledger.snapshot().toolCalls, 0);
 release.open();
 await reservation;
 assert.deepEqual((await registering).snapshot(), restored);
 assert.equal(await run.admit('tools', 1), undefined);
});

test('controller reports failed registration and cancellation during reservation without dispatching effects', async () => {
 for (const failure of ['registration', 'cancellation']) {
  const entered = signalGate(), release = signalGate();
  const clock = new FakeClock();
  const events: unknown[] = [];
  const controller = new ExecutionController(clock, async event => {
   events.push(event.type);
   if (failure === 'registration' && event.type === 'budget.run') throw Error('write failed');
   if (event.type === 'budget.reserved') {
    entered.open();
    await release.wait;
   }
  });
  let effects = 0;
  const task = runner(clock, []);
  task.run = async ({attemptId, ledger}) => {
   const run = await ledger.begin(attemptId, budgetLimits, restoredBudget);
   const ticket = await run.admit('model', 1);
   if (ticket) effects++;
   return {status: 'completed', reason: 'done'};
  };
  const executing = controller.execute(plan, task);
  if (failure === 'cancellation') {
   await entered.wait;
   controller.requestStop();
   release.open();
  }
  const result = await executing;
  assert.equal(result.reason, failure === 'registration' ? 'worker_failed' : 'cancelled');
  assert.equal(result.counts.modelCalls, failure === 'registration' ? 0 : 2);
  assert.equal(result.counts.toolCalls, failure === 'registration' ? 0 : 2);
  assert.equal(events.filter(type => type === 'budget.reserved').length, failure === 'registration' ? 0 : 1);
  assert.equal(effects, 0);
 }
});
