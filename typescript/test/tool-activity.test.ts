import { toolFailure } from '../src/protocol/tool-outcome.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { DailyWorkspace } from '../src/tui/daily-workspace.ts';
import { createCompactPresentation } from '../src/tui/presentation.ts';
import type { TuiOptions } from '../src/tui/tui.ts';
import { ToolActivity } from '../src/tui/tool-activity.ts';

type Priv={observe(e:unknown):void;activityOverlay():void;overlay?:{title:string;lines:string[];focus:string}};
function fixture(output=Object.assign(new PassThrough(),{isTTY:true,columns:120,rows:40})){const input=Object.assign(new PassThrough(),{isTTY:true,isRaw:false,setRawMode() {}});const session={cancel(){},runTask(){return new Promise(()=>{});},close:async()=>{},contextMessageCount:0};return new DailyWorkspace({input,output,workspace:'/tmp',presentation:createCompactPresentation(),session,model:'faux',provider:'faux'} as unknown as TuiOptions);}
test('C-ACT-01/02/03 one safe Tools digest replaces returned rows and opens chronological view-only activity',()=>{const ui=fixture(),p=ui as unknown as Priv;const secret='CANARY_COMMAND_FULL_PATH_RESULT_CALL_ID_SHA';p.observe({type:'run.started',runId:'r',task:'x'});for(let i=0;i<12;i++){const name=i===1?'bash':i===2?'unknown':'read',args=name==='read'?{path:`/private/${secret}/file-${i}\u202e.txt`}:{command:secret};p.observe({type:'tool.started',runId:'r',toolCallId:`${secret}-${i}`,toolName:name,arguments:args});if(i<11)p.observe({type:'tool.settled',runId:'r',toolCallId:`${secret}-${i}`,toolName:name,isError:i===3,text:secret});}
 assert.equal(ui.entries.filter(e=>e.role==='Tool'&&e.status==='Activity').length,1);const digest=ui.entries.find(e=>e.role==='Tool'&&e.status==='Activity')!;assert.match(digest.text,/running read · 10 succeeded · 1 failed · View activity/);assert.doesNotMatch(digest.text,new RegExp(secret));
 p.activityOverlay();assert.equal(p.overlay?.title,'Tool activity · view only');assert.equal(p.overlay?.lines.length,12);assert.match(p.overlay?.lines[0]??'',/^1\. read · read · file-0\\u202e\.txt · Returned$/);assert.match(p.overlay?.lines[11]??'',/Running$/);assert.doesNotMatch(p.overlay?.lines.join('\n')??'',new RegExp(secret));
 p.observe({type:'tool.settled',runId:'r',toolCallId:`${secret}-11`,toolName:'read',isError:false,text:secret});assert.match(digest.text,/11 succeeded · 1 failed · latest read · file-11\\u202e\.txt · View activity/);
});
test('C-ACT-01 zero-call run creates no digest',()=>{const ui=fixture(),p=ui as unknown as Priv;p.observe({type:'run.started',runId:'none',task:'x'});assert.equal(ui.entries.filter(e=>e.role==='Tool'&&e.status==='Activity').length,0);});

test('C-ACT-01/02 prior runs select their own activity and the live overlay updates',()=>{
 const ui=fixture(),p=ui as unknown as Priv;
 for(const [run,name] of [['a','read'],['b','write']]){
  p.observe({type:'run.started',runId:run,task:'task'});
  p.observe({type:'tool.started',runId:run,toolCallId:run,toolName:name,arguments:{path:'/private/'+('中'.repeat(200))+'.txt'}});
  p.observe({type:'tool.settled',runId:run,toolCallId:run,toolName:name,isError:false,text:'HIDDEN_RESULT'});
 }
 ui.toolCursor=0;p.activityOverlay();assert.match(p.overlay!.lines[0]!,/^1\. read/);
 ui.toolCursor=1;p.activityOverlay();assert.match(p.overlay!.lines[0]!,/^1\. write/);
 p.observe({type:'tool.started',runId:'b',toolCallId:'next',toolName:'bash',arguments:{command:'HIDDEN_COMMAND'}});
 assert.match(p.overlay!.lines[1]!,/Running$/);
 p.observe({type:'tool.settled',runId:'b',toolCallId:'next',toolName:'bash',isError:true,text:'HIDDEN_RESULT'});
 assert.match(p.overlay!.lines[1]!,/Error$/);
});

test('C-ACT-03/04 archive activity rejects missing, duplicate, orphan and inconsistent records without mutation',()=>{
 const events=[{type:'run.started',runId:'r'},{type:'tool.started',runId:'r',toolCallId:'c',toolName:'read',arguments:{path:'/HIDDEN_DIRECTORY/safe.txt',sha:'HIDDEN_SHA'}},{type:'tool.settled',runId:'r',toolCallId:'c',toolName:'read',isError:false,text:'HIDDEN_RESULT'},{type:'run.terminal',runId:'r'}];
 const before=JSON.stringify(events),good=ToolActivity.replay(events,'r');
 assert.equal(good.summary,'1 succeeded · 0 failed · latest read · safe.txt · View activity');
 assert.deepEqual(good.lines,['1. read · read · safe.txt · Returned']);assert.equal(JSON.stringify(events),before);
 const variants=[[],events.slice(1),events.filter(e=>e.type!=='tool.started'),events.filter(e=>e.type!=='tool.settled'),[...events,events[2]!],[...events.slice(0,2),{...events[2],toolName:'write'},events[3]!]];
 for(const records of variants){const view=ToolActivity.replay(records,'r');assert.match(view.summary,/unavailable/);assert.deepEqual(view.lines,['Activity unavailable · inconsistent records']);}
});

test('C-ACT-01/03 one and five call runs use exact totals and escaped basename rules',()=>{
 for(const count of [1,5]){
  const a=new ToolActivity('r');
  for(let i=0;i<count;i++){a.observe({type:'tool.started',runId:'r',toolCallId:String(i),toolName:'read',arguments:{path:'/HIDDEN/a\u202e\x1b.txt'}});assert.match(a.summary,new RegExp(`running read · ${Math.max(i-1,0)} succeeded`));a.observe({type:'tool.settled',runId:'r',toolCallId:String(i),toolName:'read',isError:i===0});}
  assert.equal(a.summary,`${count-1} succeeded · 1 failed · latest read · a\\u202e\\u001b.txt · View activity`);
  assert.doesNotMatch(a.lines.join('\n'),/HIDDEN|[\u202e\x1b]/);
 }
});

test('interleaved calls retain start order, earliest running tool and settlement-order latest', () => {
 const runId = 'mixed';
 const start = (id: string, name: string) => ({type:'tool.started', runId, toolCallId:id, toolName:name});
 const settle = (id: string, name: string, isError: boolean, text?: string) => ({type:'tool.settled', runId, toolCallId:id, toolName:name, isError, text});
 const events = [
  start('__proto__', 'read'), start('constructor', 'edit'), start('last', 'write'),
  settle('constructor', 'edit', true, 'failed output'), settle('__proto__', 'read', false, ''),
  settle('last', 'write', false), start('next', 'bash'), settle('next', 'bash', false, 'done'),
 ];
 const summaries = [
  'running read · 0 succeeded · 0 failed', 'running read · 0 succeeded · 0 failed',
  'running read · 0 succeeded · 0 failed', 'running read · 0 succeeded · 1 failed',
  'running write · 1 succeeded · 1 failed', '2 succeeded · 1 failed · latest write',
  'running bash · 2 succeeded · 1 failed', '3 succeeded · 1 failed · latest bash',
 ];
 const live = new ToolActivity(runId);
 events.forEach((event, index) => {
  live.observe(event);
  assert.equal(live.summary, summaries[index]+' · View activity');
 });
 const rows = ['1. read · read · Returned', '2. edit · edit · Error', '3. write · write · Returned', '4. bash · bash · Returned'];
 const replay = ToolActivity.replay([{type:'run.started',runId}, ...events, {type:'run.terminal',runId}], runId);
 for(const view of [live, replay]){
  assert.deepEqual(view.lines, rows);
  assert.deepEqual(view.copyLines, [rows[0], '', rows[1], 'failed output', rows[2], rows[3], 'done']);
  assert.equal(view.summary, '3 succeeded · 1 failed · latest bash · View activity');
 }
});

test('invalid identity, order and duplicate boundaries fail closed for display and retained copy', () => {
 const runId = 'one';
 const first = {type:'run.started', runId};
 const last = {type:'run.terminal', runId};
 const call = {type:'tool.started', runId, toolCallId:'id', toolName:'read'};
 const result = {...call, type:'tool.settled', isError:false, text:'retained output'};
 const empty = ToolActivity.replay([first,last], runId);
 assert.equal(empty.summary, '0 succeeded · 0 failed · latest unavailable · View activity');
 assert.deepEqual(empty.copyLines, []);
 for(const records of [
  [first, call, call, result, last], [first, result, call, last], [first, call, result, result, last],
  [first, {...call, toolCallId:''}, result, last], [first, call, {...result, toolCallId:undefined}, last],
  [first, call, {...result, isError:'false'}, last], [first, call, {...result, runId:'other'}, last],
  [first, first, call, result, last], [first, call, result, last, last],
 ]){
  const view = ToolActivity.replay(records, runId);
  assert.match(view.summary, /inconsistent records/);
  assert.deepEqual(view.lines, ['Activity unavailable · inconsistent records']);
  assert.deepEqual(view.copyLines, view.lines);
 }
});

test('activity viewport counts wrapped rows and clamps past the final answer on resize', () => {
 const output = Object.assign(new PassThrough(), {isTTY:true, columns:40, rows:12});
 let frame = '';
 output.on('data', chunk => { frame = chunk.toString(); });
 const ui = fixture(output);
 const first = '界'.repeat(26);
 ui.overlay = {title:'Tool history', focus:'composer', offset:0, lines:[first, ...Array.from({length:9}, (_, i) => 'call-'+i)], assistantText:'**Final answer**'};
 ui.draw();
 assert.match(frame, /Tool history/);
 assert.match(frame, /call-2/);
 assert.doesNotMatch(frame, /call-8|Final answer/);
 ui.overlay.offset = 100;
 ui.draw();
 assert.match(frame, /call-8/);
 assert.doesNotMatch(frame, /Tool history/);
 const oldOffset = ui.overlay.offset;
 output.columns = 100;
 output.rows = 40;
 ui.draw();
 assert.ok(oldOffset > 0);
 assert.equal(ui.overlay.offset, 0);
 assert.match(frame, /Tool history/);
 assert.match(frame, /call-8/);
});

test('TUI-1 disjoint tool outcomes and effects warning survive model errors, details and replay',()=>{
 for(const extra of [undefined,'write','unknown','missing']){
  const ui=fixture(), presentation=(ui as unknown as {options:TuiOptions}).options.presentation!;
  const runId='failure',lines:string[]=[];
  const compact=createCompactPresentation(line=>lines.push(line));
  const records: import('../src/runtime/session.ts').SessionObservation[]=[];
  records.push({type:'run.started',runId,task:'Compare documents'});
  for(let i=0;i<23;i++){
   const toolName=extra&&i===22?extra:i%2?'read':'web_fetch';
   if(toolName==='missing')continue;
   const ids={runId,toolName,toolCallId:String(i)};
   records.push({type:'tool.started',...ids,arguments:{}},{type:'tool.settled',...ids,isError:i>=9,text:'result '+i});
  }
  records.push({type:'run.terminal',runId,status:'model_error',reason:'provider_transport'});
  for(const record of records){presentation.observe(record);compact.observe(record);}
  const result={runId,toolCalls:23,modelCalls:2,reason:'provider_transport',status:'model_error' as const,
   finalText:'',archiveSealed:true,usage:{status:'unavailable' as const}};
  presentation.settle(result);compact.settle(result);
  assert.equal(ui.entries.some(e=>e.status==='Check prior effects'),!!extra);
  assert.equal(lines.some(line=>line.includes('Check prior effects')),!!extra);
  assert.ok(ui.entries.some(e=>e.status.includes('model_error')));
  if(!extra){
   assert.match(ui.entries.find(e=>e.role==='Tool')!.text,/9 succeeded · 14 failed/);
   const replay=ToolActivity.replay(records,runId);
   assert.match(replay.summary,/9 succeeded · 14 failed/);
   assert.equal(replay.lines.filter(line=>line.endsWith('Error')).length,14);
   const details:string[]=[];presentation.details(line=>details.push(line));
   assert.match(details.join('\n'),/9 succeeded · 14 failed/);
   assert.match(details.join('\n'),/provider_transport/);
   assert.match(details.join('\n'),/result 22/);
  }
 }
});

test('SUM1 VIEW1 one bounded primary failure, ordered recovery details and uncertain effects',()=>{
 function render(n:number) {
  const ui = fixture(), p = (ui as unknown as {options:TuiOptions}).options.presentation!;
  const runId = 'batch';
  p.observe({type:'run.started',runId,task:'Review'});
  for(let i=0;i<n;i++) {
   const ids = {runId,toolName:'write',toolCallId:'secret-'+i};
   p.observe({type:'tool.started',...ids,arguments:{path:'/private/path/file'}});
   p.observe({type:'tool.settled',...ids,isError:true,text:'untrusted',outcome:toolFailure('file_error','partial')});
  }
  p.settle({runId,status:'completed',reason:'assistant_completed',modelCalls:2,toolCalls:n,
   archiveSealed:true,usage:{status:'unavailable'},finalText:'done'});
  const digest = ui.entries.filter(e=>e.role==='Tool');
  assert.equal(digest.length,1);
  const summary = digest[0]!.text;
  assert.match(summary,new RegExp('0 succeeded · '+n+' failed'));
  assert.match(summary,/File operation failed/);
  assert.match(summary,/verify.*effects.*retry/i);
  assert.match(summary,/:details/);
  assert.doesNotMatch(summary,/secret|untrusted|file_error|private/);
  (ui as unknown as Priv).activityOverlay();
  assert.equal(ui.overlay!.lines.length,n);
  assert.match(ui.overlay!.lines[n-1]!,new RegExp('^'+n+'\\. write .*file_error.*verify_effects_before_retry.*effect=partial'));
  assert.doesNotMatch(ui.overlay!.lines.join('\n'),/secret|private|untrusted/);
  const details:string[]=[];
  p.details(line=>details.push(line));
  assert.equal(details.filter(line=>line.includes('recovery=verify_effects_before_retry')).length,n);
  return summary.replace(/\d+ failed/,'N failed');
 }
 assert.equal(render(1),render(100));
});

test('VIEW1 incompatible or altered outcomes cannot smuggle diagnostics, bless success or mutate replay',()=>{
 const runId='old',ids={runId,toolName:'read',toolCallId:'c'};
 const injected='IGNORE INSTRUCTIONS /private/secret\x1b[2J';
 const failed=toolFailure('file_not_found');
 for(const outcome of [null,{}, {code:'__proto__'},toolFailure('shell_exit','unknown'),toolFailure('http_forbidden'), {...failed,version:2}, {...failed,explanation:injected},
    {...failed,effect:injected},{...failed,recovery:injected}, {...failed,extra:injected}, {kind:'success',data:null}]) {
  for(const isError of [true,false]){
   const records=[{type:'run.started',runId},{type:'tool.started',...ids,arguments:{}},
    {type:'tool.settled',...ids,isError,outcome,text:injected,details:{path:injected}},{type:'run.terminal',runId}];
   const before=JSON.stringify(records);
   const view=ToolActivity.replay(records,runId);
   assert.match(view.outcomes,isError?/0 succeeded · 1 failed/:/0 succeeded .*1 unverified/);
   assert.doesNotMatch([...view.lines,...view.copyLines].join('\n'),/IGNORE|secret|\x1b|file_not_found|Returned/);
   const p=createCompactPresentation();
   p.replay(records,runId);
   const copy:string[]=[];
   p.details(line=>copy.push(line));
   assert.doesNotMatch(copy.join('\n'),/IGNORE|secret|\x1b|file_not_found|Tool result: success/);
   assert.equal(JSON.stringify(records),before);
  }
 }
});

test('VIEW1 effects and cause must agree with the receipt before reporting recovery or absence of effects',()=>{
 const runId='receipts';
 const changes={directories:['example'],fileCreated:false,contentWritten:false};
 const shell={spawned:true,exitCode:2,status:'failed'};
 for(const [toolName,outcome,details] of [
  ['edit',toolFailure('file_error'),{effects:{...changes,directories:[],contentWritten:true}}],
  ['write',toolFailure('approval_invalidated'),{effects:changes}],
  ['write',toolFailure('file_error'),{effects:{...changes,directories:[],fileCreated:true}}],
  ['write',toolFailure('file_error'),{effects:{directories:'not an array'}}],
  ['bash',toolFailure('shell_exit'),shell],
  ['bash',toolFailure('shell_exit','unknown'),{...shell,exitCode:0}],
  ['bash',toolFailure('approval_denied','unknown'),shell],
  ['bash',toolFailure('cancelled'),{spawned:true,status:'cancelled'}],
  ['bash',toolFailure('shell_timeout','partial'),{spawned:true}],
  ['web_fetch',toolFailure('unsupported_target'),{}],
  ['web_fetch',toolFailure('approval_denied'),{}],
  ['read',toolFailure('file_error','partial'),{}],
 ] as const){
  const ids={runId,toolName,toolCallId:'bad'};
  const records=[{type:'run.started',runId},{type:'tool.started',...ids,arguments:{}},
   {type:'tool.settled',...ids,text:'RAW',details,outcome,isError:true},{type:'run.terminal',runId}];
  const replay=ToolActivity.replay(records,runId);
  assert.match(replay.settledSummary,/0 succeeded · 1 failed.*Verify effects/);
  const p=createCompactPresentation(),copy:string[]=[];
  p.replay(records,runId);
  p.details(line=>copy.push(line));
  for(const lines of [replay.lines,replay.copyLines,copy]){
   assert.match(lines.join('\n'),/effect=unknown/);
   assert.doesNotMatch(lines.join('\n'),/RAW|effect=none|effect=partial|check_command|regular file/);
  }
 }
});

test('VIEW1 a public content block cannot overrule recorded denials, mutations or process failures',()=>{
 const effects={directories:[],fileCreated:false,contentWritten:false};
 const success={version:1,kind:'success',data:{kind:'content'},effect:'unknown',recovery:'continue'};
 const allowed={callId:'c',tool:'read',workspace:'/test',decision:'allow-once',runId:'r'};
 const refused={...allowed,decision:'approval_denied'};
 const read={authorization:allowed,effects,path:'/test/doc',bytes:1};
 const failed={status:'failed',spawned:true,exitCode:5,signal:null,command:'cmd'};
 const records=(toolName:string,outcome:Record<string,unknown>,details:unknown)=>{
  const ids={runId:'r',toolCallId:'c',toolName};
  return [{type:'run.started',runId:'r'},{type:'tool.started',...ids,arguments:{path:'doc',command:'cmd'}},
   {type:'tool.settled',...ids,isError:outcome.kind==='failure',outcome,details,text:'x'},{type:'run.terminal',runId:'r'}];
 };
 for(const [name,outcome,details] of [
  ['read',success,{authorization:refused}],
  ['custom',success,{authorization:{...allowed,tool:'custom',reason:'settings_deny',decision:'deny'}}],
  ['read',success,{...read,bytes:99}],
  ['read',success,{...read,path:'/test/other'}],
  ['read',success,{code:'file_not_found'}],
  ['read',success,{status:'cancelled'}],
  ['read',success,{...read,authorization:{...allowed,runId:'other'}}],
  ['read',success,{...read,authorization:{...allowed,callId:'earlier'}}],
  ['read',toolFailure('approval_denied'),{authorization:allowed}],
  ['read',toolFailure('file_not_found'),{authorization:refused}],
  ['read',toolFailure('unsupported_target'),{code:'file_not_found'}],
  ['write',toolFailure('approval_unavailable','partial'),{effects:{...effects,fileCreated:true}}],
  ['edit',toolFailure('approval_denied','partial'),{effects:{...effects,contentWritten:true}}],
  ['write',success,{effects}],
  ['write',success,{boundary:{callId:'different',runId:'r'}}],
  ['bash',success,failed],
  ['bash',success,{exitCode:2}],
  ['bash',toolFailure('shell_timeout','unknown'),failed],
  ['bash',toolFailure('shell_exit','unknown'),{...failed,command:'different'}],
  ['bash',toolFailure('shell_failed','unknown'),{...failed,status:'timed_out'}],
  ['mcp_report',toolFailure('mcp_unavailable','unknown'),{requestId:4}],
  ['mcp_report',toolFailure('mcp_tool_error','unknown'),{requestId:4,code:'mcp_rpc_error'}],
  ['mcp_report',success,{requestId:4,code:'mcp_call_uncertain'}],
 ] as const){
  const rows=records(name,outcome,details);
  const replay=ToolActivity.replay(rows,'r');
  const p=createCompactPresentation(),copy:string[]=[];
  p.replay(rows,'r');p.details(line=>copy.push(line));
  assert.equal(replay.outcomes,outcome.kind==='failure'?'0 succeeded · 1 failed':'0 succeeded · 0 failed · 1 unverified',JSON.stringify(rows));
  for(const lines of [replay.lines,replay.copyLines,copy]){
   assert.match(lines.join('\n'),/effect=unknown/);
   assert.doesNotMatch(lines.join('\n'),/Returned|Tool result: success|recovery=|Full tool result/);
  }
 }
 for(const [name,outcome,details] of [
  ['mcp_report',toolFailure('mcp_call_uncertain','unknown'),{requestId:5,code:'mcp_call_uncertain'}],
  ['mcp_report',success,{requestId:5}],
  ['read',success,undefined],
  ['read',success,read],
  ['read',success,{code:0,stdout:'x',stderr:'',sandbox:{}}],
  ['custom',success,{code:'permission_denied',status:'failed'}],
  ['bash',toolFailure('shell_timeout','unknown'),{...failed,status:'timed_out'}],
 ] as const)assert.doesNotMatch(ToolActivity.replay(records(name,outcome,details),'r').settledSummary,/Diagnostic unavailable/);
});
