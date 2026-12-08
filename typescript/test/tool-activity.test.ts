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
 assert.equal(ui.entries.filter(e=>e.role==='Tool'&&e.status==='Activity').length,1);const digest=ui.entries.find(e=>e.role==='Tool'&&e.status==='Activity')!;assert.match(digest.text,/running read · 11 completed · 1 failed · View activity/);assert.doesNotMatch(digest.text,new RegExp(secret));
 p.activityOverlay();assert.equal(p.overlay?.title,'Tool activity · view only');assert.equal(p.overlay?.lines.length,12);assert.match(p.overlay?.lines[0]??'',/^1\. read · read · file-0\\u202e\.txt · Returned$/);assert.match(p.overlay?.lines[11]??'',/Running$/);assert.doesNotMatch(p.overlay?.lines.join('\n')??'',new RegExp(secret));
 p.observe({type:'tool.settled',runId:'r',toolCallId:`${secret}-11`,toolName:'read',isError:false,text:secret});assert.match(digest.text,/12 completed · 1 failed · latest read · file-11\\u202e\.txt · View activity/);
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
 assert.equal(good.summary,'1 completed · 0 failed · latest read · safe.txt · View activity');
 assert.deepEqual(good.lines,['1. read · read · safe.txt · Returned']);assert.equal(JSON.stringify(events),before);
 const variants=[[],events.slice(1),events.filter(e=>e.type!=='tool.started'),events.filter(e=>e.type!=='tool.settled'),[...events,events[2]!],[...events.slice(0,2),{...events[2],toolName:'write'},events[3]!]];
 for(const records of variants){const view=ToolActivity.replay(records,'r');assert.match(view.summary,/unavailable/);assert.deepEqual(view.lines,['Activity unavailable · inconsistent records']);}
});

test('C-ACT-01/03 one and five call runs use exact totals and escaped basename rules',()=>{
 for(const count of [1,5]){
  const a=new ToolActivity('r');
  for(let i=0;i<count;i++){a.observe({type:'tool.started',runId:'r',toolCallId:String(i),toolName:'read',arguments:{path:'/HIDDEN/a\u202e\x1b.txt'}});assert.match(a.summary,new RegExp(`running read · ${i} completed`));a.observe({type:'tool.settled',runId:'r',toolCallId:String(i),toolName:'read',isError:i===0});}
  assert.equal(a.summary,`${count} completed · 1 failed · latest read · a\\u202e\\u001b.txt · View activity`);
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
  'running read · 0 completed · 0 failed', 'running read · 0 completed · 0 failed',
  'running read · 0 completed · 0 failed', 'running read · 1 completed · 1 failed',
  'running write · 2 completed · 1 failed', '3 completed · 1 failed · latest write',
  'running bash · 3 completed · 1 failed', '4 completed · 1 failed · latest bash',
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
  assert.equal(view.summary, '4 completed · 1 failed · latest bash · View activity');
 }
});

test('invalid identity, order and duplicate boundaries fail closed for display and retained copy', () => {
 const runId = 'one';
 const first = {type:'run.started', runId};
 const last = {type:'run.terminal', runId};
 const call = {type:'tool.started', runId, toolCallId:'id', toolName:'read'};
 const result = {...call, type:'tool.settled', isError:false, text:'retained output'};
 const empty = ToolActivity.replay([first,last], runId);
 assert.equal(empty.summary, '0 completed · 0 failed · latest unavailable · View activity');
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
