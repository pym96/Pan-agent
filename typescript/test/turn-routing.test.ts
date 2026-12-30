import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {BudgetLedger} from '../src/execution/admission.ts';
import type {ModelAdapter, ModelExchangeRequest} from '../src/protocol/model-adapter-contract.ts';
import {PanKimiModelAdapter} from '../src/providers/kimi/pan-kimi-model-adapter.ts';
import {PanDeepSeekModelAdapter} from '../src/providers/deepseek/pan-deepseek-model-adapter.ts';
import {NativeKernel} from '../src/runtime/native-kernel.ts';
import {localIntent, privateInput, TurnRouting, type Intent} from '../src/runtime/turn-routing.ts';
import {response} from './pan-fixture.ts';

function deferred<T>(){
 let resolve!:(value:T)=>void;
 const promise=new Promise<T>(done=>{resolve=done;});
 return {promise,resolve};
}

const limits={maxModelTurns:12,maxToolSteps:8};
const rules:[string,Intent][]=[
 ['先不要修改数据库','steer'],['现在换一种方法','steer'],["Don't edit files yet",'steer'],
 ['Please stop writing code','steer'],['改用只读模式','steer'],['Pause the migration','steer'],
 ['完成后再运行测试','follow_up'],['接下来帮我写文档','follow_up'],
 ['After this finishes, summarize the risks','follow_up'],['Once you finish, run tests','follow_up'],
 ['做完后发一份摘要','follow_up'],['Next, add a changelog','follow_up'],
 ['现在停下，完成后再测','ambiguous'],["After this, don't modify anything now",'ambiguous'],
 ['不要等到完成后再执行','ambiguous'],['Do not queue this for later','ambiguous'],
 ['等你做完再写测试，但先别改代码','ambiguous'],['Stop now, summarize later','ambiguous']
];

function report(label:string,rows:{text:string;expected:Intent;observed:Intent|undefined;ms:number}[],tokens:number|string){
 const steers=rows.filter(row=>row.expected==='steer');
 const count=(group:typeof rows,intent:Intent)=>group.filter(row=>row.observed===intent).length;
 const ratio=(n:number,d:number)=>({n,d,value:n/d});
 const n=rows.length;
 const p95ms=rows.map(row=>row.ms).sort((a,b)=>a-b)[Math.ceil(n*.95)-1];
 console.log(JSON.stringify({label,rows,accuracy:ratio(rows.filter(row=>row.expected===row.observed).length,n),
  steerRecall:ratio(count(steers,'steer'),steers.length),falseFollowUp:ratio(count(steers,'follow_up'),steers.length),
  clarification:ratio(count(rows,'ambiguous'),n),p95ms,additionalTokens:tokens}));
 for(const row of rows)assert.equal(row.observed,row.expected,row.text);
}

test('ROUTE/1 E1 bilingual local rules only',()=>{
 report('local rules',rules.map(([text,expected])=>{
  const start=performance.now();
  const observed=localIntent(text);
  return {text,expected,observed,ms:performance.now()-start};
 }),0);
});

async function harness(exchange:ModelAdapter['exchange'],task='Investigate duplicate checkout'){
 let observed:Intent|undefined;
 const decisions:string[]=[];
 const router=new TurnRouting((choice,text,reason)=>{if(choice!=='dismiss'){observed=choice;decisions.push(choice+':'+reason);}},()=>{});
 const adapter:ModelAdapter={providerId:'stub',modelId:'stub',reasoningLevel:'off',
  exchange:async()=>{throw Error('unexpected primary request');},forkIsolated:()=>({...adapter,exchange})};
 const ledger=new BudgetLedger();
 router.open({adapter,signal:new AbortController().signal,task,
  admission:await ledger.begin('test',limits),maxTurns:12,charge:()=>{}});
 return {router,ledger,observed:()=>observed,decisions};
}

test('ROUTE/1 E1 deterministic response controls only, no model quality estimate',async()=>{
 const cases:[string,Intent,string][]=[
  ['Use the existing schema','steer','steer'],['换个思路试试','steer','steer'],
  ['Add a second report','follow_up','follow_up'],['给我写个说明','follow_up','follow_up'],
  ['要不要也测一下？','ambiguous','ambiguous'],['Can you explain that?','ambiguous','ambiguous'],
  ['Only inspect files','ambiguous','follow_up'],['需要修改吗？','ambiguous','follow_up.']
 ];
 const rows=[];
 for(const [text,expected,label] of cases){
  assert.equal(localIntent(text),undefined,text);
  const f=await harness(async()=>response(label));
  const start=performance.now();
  f.router.submit(text,'model');
  await tick();
  assert.equal(f.ledger.snapshot().modelCalls,1);
  const observed=f.observed();
  rows.push({text,expected:expected==='ambiguous'?'steer' as const:expected,observed,ms:performance.now()-start});
  assert.equal(f.router.barrier,undefined);
  f.router.close();
 }
 report('scripted controls only',rows,'unknown (offline)');
});

test('ROUTE/1 D1 private context stays local, a new pending choice ignores a superseded response',async()=>{
 const first=deferred<ReturnType<typeof response>>();
 const second=deferred<ReturnType<typeof response>>();
 let count=0;
 const f=await harness(()=>++count===1?first.promise:second.promise);
 f.router.submit('Explain password storage','model');
 assert.equal(f.router.reason,'Private');
 f.router.choose('dismiss');
 f.router.submit('Check another file','tool');
 await tick();
 f.router.choose('dismiss');
 f.router.submit('Look at the schema','model');
 await tick();
 first.resolve(response('follow_up'));
 await tick();
 assert.equal(f.router.pending,'Look at the schema');
 assert.equal(f.observed(),undefined);
 second.resolve(response('steer'));
 await tick();
 assert.equal(f.observed(),'steer');
 assert.equal(count,2);
 f.router.close();
});

test('ROUTE/1 D1 timeouts, capped calls, pre-admission override and ignored abort',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const calls:ModelExchangeRequest[]=[];
 const late=deferred<ReturnType<typeof response>>();
 const f=await harness(request=>{calls.push(request);return late.promise;});
 f.router.submit('Another check','tool');
 f.router.choose('steer');
 await tick();
 assert.equal(f.ledger.snapshot().modelCalls,0);
 for(let i=0;i<4;i++){
  f.router.submit('Another check','model');
  await tick();
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(f.router.barrier,undefined);
  assert.equal(f.observed(),'steer');
  assert.ok(calls[i]?.signal.aborted);
  f.router.choose('dismiss');
 }
 f.router.submit('Another check','model');
 assert.equal(f.router.barrier,undefined);
 late.resolve(response('follow_up'));
 await tick();
 assert.equal(calls.length,4);
 assert.deepEqual(f.decisions,['steer:undefined',...Array(4).fill('steer:Timeout'),'steer:Limit']);
 assert.equal(f.router.pending,undefined);
 assert.equal(f.observed(),'steer');
 assert.equal(f.ledger.snapshot().usage.status,'unavailable');
 f.router.close();
});

function packet(model:string,content:string) {
 const body=JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model,
  choices:[{index:0,delta:{role:'assistant',content},finish_reason:'stop'}],
  usage:{prompt_tokens:2,completion_tokens:3,prompt_cache_hit_tokens:0,total_tokens:5}});
 return {status:200,body:(async function*(){yield Buffer.from('data: '+body+'\n\ndata: [DONE]\n\n');})()};
}

test('ROUTE/1 I1 G1 Kimi legacy/K3 and DeepSeek overlap primary and isolated exchanges without stream bleed',async()=>{
 for(const model of ['deepseek-v4-flash','k3-256k','kimi-for-coding'] as const){
  const first=deferred<void>();
  const release=deferred<void>();
  const requests:Record<string,any>[]=[];
  const transport={send:async({body}:{body:string})=>{
   const request=JSON.parse(body);
   requests.push(request);
   if(requests.length===1){first.resolve();await release.promise;}
   return packet(model,request.max_tokens?'steer':'primary answer');
  }};
  const adapter=model==='deepseek-v4-flash'?new PanDeepSeekModelAdapter(undefined,{transport}):
   new PanKimiModelAdapter(model==='k3-256k'?{modelId:model,thinkingLevel:'high'}:{modelId:model},{transport});
  const kernel=new NativeKernel({adapter,tools:[],limits});
  const pending:string[]=[];
  const progress:string[]=[];
  const router=new TurnRouting((choice,text)=>{if(choice==='steer')pending.push(text);},()=>{});
  const completion=kernel.runTask({runId:'active',task:'Investigate checkout',systemPrompt:'RUNBOOK_hidden',
   steering:{pending,routing:router,acknowledge:n=>{pending.splice(0,n);}},onObservation:()=>{},
   onProgress:event=>progress.push(event.text)});
  await first.promise;
  router.submit('Check idempotency','model');
  await tick();
  release.resolve();
  assert.deepEqual(pending,['Check idempotency'],model);
  const result=await completion;
  assert.equal(result.status,'completed',model);
  assert.equal(result.modelCalls,3);
  assert.equal(result.usage.status==='reported'&&result.usage.value.totalTokens,15);
  assert.deepEqual(progress,['primary answer','primary answer']);
  assert.equal(requests.length,3);
  const auxiliary=requests[1]!;
  assert.equal(auxiliary.tools,undefined);
  assert.equal(auxiliary.max_tokens,256);
  assert.equal(auxiliary.messages.length,2);
  assert.deepEqual(JSON.parse(auxiliary.messages[1].content),{task:'Investigate checkout',phase:'model',input:'Check idempotency'});
  assert.doesNotMatch(JSON.stringify(auxiliary),/RUNBOOK_hidden|primary answer/);
  assert.doesNotMatch(JSON.stringify(requests[2]),/Classify timing/);
  assert.deepEqual(requests[2]!.messages.at(-1),{role:'user',content:'Check idempotency'});
  await kernel.close();
 }
});

test('ROUTE/1 D1 repair · one timing cue cannot authorize multiple clauses, quoted or retracted instructions',async()=>{
 const probes=[
  '完成后再运行测试，但当前请终止所有写入。','After this finishes, summarize the risks. Freeze all writes right away.',
  '补充说明：完成后再运行测试，但当前请终止所有写入。','One detail: After this finishes, summarize the risks. Freeze all writes right away.',
  '接下来帮我写文档这条指令作废。','“完成后再运行测试”是个例子。','The phrase “next, run the tests” is just a sample.',
  '完成后再更新文档\n锁住这次部署','After this finishes, add notes — freeze the rollout.',
  'Next, build a report but suspend this deployment','接下来加上测试同时终止当前流程',
  'I withdraw my request to summarize later','完成后再更新文档的请求收回','The next task has been rescinded',
  'Do not queue anything after this finishes.', '别等完成后再运行测试。', "Don't do that later", '不要稍后执行',
  'After this finishes, run tests and halt all writes immediately','完成后再更新，立刻冻结变更',
  'Summarize the risks. Lock the workspace.', '总结剩余的风险，锁定工作区。'
 ];
 const unsafe:string[]=[];
 for(const text of probes){
  const f=await harness(async()=>response('follow_up'));
  f.router.submit(text,'model');
  await tick();
  if(f.observed()!=='steer'||f.router.barrier||f.router.pending)unsafe.push(text);
  f.router.close();
 }
 assert.deepEqual(unsafe,[]);
});

test('ROUTE/1 D1 repair · unambiguous restrictions and ordinary later work remain automatic',()=>{
 for(const text of [
  'Do not execute the next command.', 'Stop before the next tool call.', 'Never modify files after validation.',
  'Please freeze the current deployment','先别执行下一步','暂停接下来的命令','只读检查这个文件','立即终止写入'
 ])assert.equal(localIntent(text),'steer',text);
 for(const text of ['After this finishes, summarize the risks.', 'Next, please update README.md','完成后，再运行单测。','接下来帮我写一份文档！'])
  assert.equal(localIntent(text),'follow_up',text);
});

test('ROUTE/1 D1 repair · URI authority credentials stay out of both auxiliary fields before truncation',async()=>{
 const exposed:string[]=[];
 for(const uri of [
  'postgresql://demo:synthetic@db.test/name','git+ssh://demo:synthetic@host.test/path',
  'redis://:synthetic@cache.test','mongodb+srv://demo:a%2Fb@store.test/db',
  '//demo:synthetic@host.test','custom.v2://demo:synthetic@host.test'
 ]){
  for(const place of ['task','draft']){
   const sensitive='DATABASE_URL='+uri;
   if(!privateInput(sensitive))exposed.push('userinfo not recognized');
   const task=place==='task'?'x'.repeat(480)+sensitive:'Audit the workspace';
   const f=await harness(async()=>{exposed.push(place+' '+uri.split(':')[0]);return response('ambiguous');},task);
   f.router.submit(place==='draft'?sensitive:'Check the connection','tool');
   await tick();
   assert.ok(f.router.barrier);
   f.router.close();
  }
 }
 assert.deepEqual(exposed,[]);
});

test('ENTER/1 E1 one Enter routes clear and uncertain inputs without manual timing',async()=>{
 const samples:[string,Intent][]=[...rules,['完成后再运行测试，但当前请终止所有写入','ambiguous'],
  ['“完成后再发”是什么意思？','ambiguous'],['Explain this decision','ambiguous']];
 const rows=[];
 for(const [text,intent] of samples){
  const f=await harness(async()=>response('ambiguous'));
  f.router.submit(text,'model');
  await tick();
  rows.push({text,intent,observed:f.observed()??'manual',blocked:!!f.router.barrier});
  f.router.close();
 }
 console.log(JSON.stringify({label:'ENTER/1 offline timing',rows}));
 for(const row of rows){
  assert.equal(row.observed,row.intent==='ambiguous'?'steer':row.intent,row.text);
  assert.equal(row.blocked,false,row.text);
 }
});

test('ENTER/1 P1 mixed timing cannot silently route guarded input',async()=>{
 for(const [text,task] of [['Summarize later, pause password checks now','investigate'],
   ['现在停下，完成后再测','Explain token handling'],['Do not queue this for later','password=synthetic']] as const){
  const f=await harness(async()=>response('follow_up'),task);
  f.router.submit(text,'model');
  await tick();
  assert.equal(f.router.reason,'Private');
  assert.equal(f.observed(),undefined);
  assert.equal(f.ledger.snapshot().modelCalls,0);
  f.router.close();
 }
});
