import {GeneralAgentSession, type SessionObservation} from '../src/runtime/session.ts';
import {RunArchiveStore} from '../src/memory/run-archive.ts';
import {createPanTrustedLocalTools} from '../src/tools/pan-trusted-local-tools.ts';
import {scriptedAdapter,response,call} from './pan-fixture.ts';
import {rm} from 'node:fs/promises';
import type {TestContext} from 'node:test';

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PassThrough} from 'node:stream';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DailyEditor,graphemes,sourceRows,wrap,width} from '../src/tui/daily-editor.ts';
import {DailyWorkspace} from '../src/tui/daily-workspace.ts';
import {createCompactPresentation,terminalText} from '../src/tui/presentation.ts';
import type {TuiOptions} from '../src/tui/tui.ts';
const wait=async(fn:()=>boolean)=>{for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,5));}assert.fail('barrier timeout');};
function fixture(workspace:string){const input=Object.assign(new PassThrough(),{isTTY:true,isRaw:false,setRawMode(value:boolean){this.isRaw=value;}}),output=Object.assign(new PassThrough(),{isTTY:true,columns:80,rows:24});output.resume();const sent:string[]=[];let cancels=0;const presentation=createCompactPresentation();const session={cancel(){cancels++;},runTask(text:string){sent.push(text);return new Promise(()=>{});},close:async()=>{},contextMessageCount:0};const ui=new DailyWorkspace({input,output,workspace,presentation,session,model:'fixture',provider:'fixture'} as unknown as TuiOptions);return {ui,input,output,presentation,session,sent,counts:()=>({admits:sent.length,cancels})};}
test('C-TUI-A02 grapheme editing and 500-line draft remain exact through narrow wrapping',()=>{const e=new DailyEditor();e.insert('中e\u0301👩‍💻\n'+'next\n'.repeat(500));const original=e.text;for(const n of [37,77,117]){const v=e.visual(n);assert.ok(v.lines.length>=501);assert.equal(e.text,original);}e.caret='中e\u0301👩‍💻'.length;e.backspace();assert.ok(e.text.startsWith('中e\u0301\n'));e.move(-1);e.backspace();assert.ok(e.text.startsWith('e\u0301'));assert.deepEqual(graphemes('中e\u0301👩‍💻'),['中','e\u0301','👩‍💻']);});
test('deleting a separator joins the flag in the composer and preserves the submitted bytes',()=>{
 const {ui,input,sent}=fixture(tmpdir());
 ui.start();ui.phase='idle';
 try {
  input.write('\x1b[200~🇨X🇳\x1b[201~');
  input.write('\x1b[D');input.write('\x7f');
  assert.equal(ui.editor.text,'🇨🇳');assert.equal(ui.editor.caret,4);
  input.write('\x1b[B');input.write('\x1b[D');
  assert.equal(ui.editor.caret,0);
  input.write('a');input.write('\x1b[C');input.write('b');input.write('\r');
  assert.deepEqual(sent,['a🇨🇳b']);
 } finally {ui.dispose();}
});

test('backspace selects the nearest joined boundary, advancing on an exact tie',()=>{
 const cases:[string,number,string,number][]=[
  ['👩‍X👩‍👧‍👧',4,'👩‍👩‍👧‍👧',0],
  ['a\x00\u0301',2,'a\u0301',2],
  ['\rX\n',2,'\r\n',2],
  ['abc',0,'abc',0],['a',1,'',0],['',0,'',0],
 ];
 for(const [before,offset,after,caret] of cases){
  const editor=new DailyEditor();editor.text=before;editor.caret=offset;
  editor.backspace();assert.deepEqual([editor.text,editor.caret],[after,caret]);
 }
});

test('draft edits, external replacements, wraps and vertical moves match fresh Unicode projections',()=>{
 const oracle=new Intl.Segmenter('en',{granularity:'grapheme'});
 const split=(s:string)=>Array.from(oracle.segment(s),g=>g.segment);
 const stops=(s:string)=>[...Array.from(oracle.segment(s),g=>g.index),s.length];
 const visible=(s:string)=>s.split('\n').map(terminalText).join('\n');
 const nearest=(values:number[],offset:number)=>values.reduce((best,n)=>
  Math.abs(n-offset)<=Math.abs(best-offset)?n:best);
 let seed=220;
 const pick=(n:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/2**32*n);};
 const chunks=['a','\u0301','\u200d','界','👩','💻','🇨','🇳','\r','\n','\\','\x00','\u0600','\u20e3'];
 const editor=new DailyEditor();
 let text='',caret=0;
 for(let turn=0;turn<1100;turn++){
  const previous=stops(text),index=previous.indexOf(caret),columns=1+pick(10);
  const op=pick(12);
  if(op<5){
   const insert=chunks[pick(chunks.length)]!;
   text=text.slice(0,caret)+insert+text.slice(caret);
   caret=stops(text).find(n=>n>=caret+insert.length)!;
   editor.insert(insert);
  }else if(op===5){
   const start=previous[Math.max(0,index-1)]!;
   text=text.slice(0,start)+text.slice(caret);caret=nearest(stops(text),start);
   editor.backspace();
  }else if(op===6 || op===7){
   const d=op===6?-1:1;
   caret=previous[Math.max(0,Math.min(previous.length-1,index+d))]!;
   editor.move(d);
  }else if(op===8){
   // History can assign a different string of the same length and then restore a saved caret.
   text=Array.from({length:pick(12)},()=>chunks[pick(chunks.length)]!).join('');
   editor.text=text;caret=nearest(stops(text),pick(text.length+1));editor.caret=caret;
  }else if(op===9){
   caret=pick(2)?text.length:0;editor.caret=caret;
  }else{
   const positions=[{offset:0,row:0,col:0}];let r=0,c=0,offset=0;
   for(const g of split(text)){
    if(g.endsWith('\n')){r++;c=0;}
    else for(const part of split(terminalText(g))){
     const cells=width(part);if(c+cells>columns){r++;c=0;}c+=cells;
    }
    offset+=g.length;positions.push({offset,row:r+Number(c===columns),col:c===columns?0:c});
   }
   const d=op===10?-1:1,current=positions[index]!;
   const target=positions.filter(p=>p.row===current.row+d);
   assert.equal(editor.vertical(d,columns),target.length>0);
   if(target.length)caret=target.reduce((best,p)=>Math.abs(p.col-current.col)<Math.abs(best.col-current.col)?p:best).offset;
  }
  assert.equal(editor.text,text);assert.equal(editor.caret,caret);
  assert.ok(stops(text).includes(editor.caret));
  const lines=wrap(visible(text),columns),prefix=wrap(visible(text.slice(0,caret)),columns);
  let row=prefix.length-1,col=split(prefix.at(-1)!).reduce((sum,g)=>sum+width(g),0);
  if(col===columns){row++;col=0;if(row===lines.length)lines.push('');}
  assert.deepEqual(editor.visual(columns),{lines,row,col},JSON.stringify({turn,text,caret,columns}));
 }
});

test('C-TUI-A02 safe edit, busy Enter, cancellation once and unsupported viewport never admit',()=>{const f=fixture('/tmp');const u=f.ui;u.phase='idle';u.key(undefined,{ctrl:true,name:'v'});u.key('@',{name:'@'});u.key(undefined,{name:'return'});u.key(':exit',{});assert.equal(u.editor.text,'@\n:exit');assert.equal(u.picker,undefined);u.key(undefined,{name:'g',ctrl:true});u.phase='running';u.key(undefined,{name:'return'});u.key(undefined,{ctrl:true,name:'c'});u.key(undefined,{ctrl:true,name:'c'});assert.deepEqual(f.counts(),{admits:0,cancels:1});assert.equal(u.editor.text,'@\n:exit');u.phase='idle';f.output.columns=30;u.key(undefined,{name:'return'});assert.deepEqual(f.counts(),{admits:0,cancels:1});});
test('C-TUI-A01 selection is inline and stale discovery/capture never overwrites cancelled state',async()=>{const root=await mkdtemp(join(tmpdir(),'wo47-state-'));await mkdir(join(root,'a'));await mkdir(join(root,'b'));await writeFile(join(root,'a/same.txt'),'first');await writeFile(join(root,'b/same.txt'),'second');const {ui}=fixture(root);ui.phase='idle';ui.editor.insert('review ');ui.key('@',{});ui.key(undefined,{name:'g',ctrl:true});assert.equal(ui.editor.text,'review @');await new Promise(r=>setTimeout(r,20));assert.equal(ui.picker,undefined);ui.editor.insert(' ');ui.key('@',{});await wait(()=>!!ui.picker&&!ui.picker.loading);ui.key('a/',{});ui.key(undefined,{name:'tab'});await wait(()=>!ui.picker);assert.equal(ui.selected[0]?.text,'first');assert.equal(ui.entries.length,0);ui.key(undefined,{ctrl:true,name:'p'});assert.ok(ui.overlay?.lines.includes('SHA-256 '+ui.selected[0]!.sha256));ui.key(undefined,{name:'g',ctrl:true});assert.equal(ui.entries.length,0);});
test('C-TUI-A01 transcript focus selects tool items; overlay keys never admit or edit source',()=>{const f=fixture('/tmp');f.ui.phase='idle';f.ui.entries=[{role:'Tool',text:'read',status:'Returned'},{role:'Tool',text:'bash',status:'Returned'}];f.ui.key(undefined,{name:'tab'});assert.equal(f.ui.focus,'transcript');f.ui.key(undefined,{name:'down'});assert.equal(f.ui.toolCursor,1);f.ui.key(undefined,{name:'down'});assert.equal(f.ui.toolCursor,1);f.ui.key(undefined,{name:'return'});assert.match(f.ui.overlay!.title,/View only/);assert.deepEqual(f.counts(),{admits:0,cancels:0});});
test('C-TUI-A02 actual input parser buffers split UTF-8 and bracketed paste without interpreting commands',async()=>{const f=fixture('/tmp');f.ui.start();f.ui.phase='idle';const text='中e\u0301👩‍💻\n@file\n:exit',bytes=Buffer.from('\x1b[200~'+text+'\x1b[201~');for(const byte of bytes)f.input.write(Buffer.from([byte]));await wait(()=>f.ui.editor.text===text);assert.equal(f.ui.picker,undefined);assert.deepEqual(f.counts(),{admits:0,cancels:0});f.ui.dispose();assert.equal(f.input.isRaw,false);});

test('C-TUI-A-R01 SGR wheel is scoped, fragmented reports never edit, paste stays literal',async()=>{
 const f=fixture('/tmp');f.ui.start();f.ui.phase='idle';
 for(const value of ['\x1b[<64;3;3M','\x1b[<65;3;23M','\x1b[<66;3;3M','\x1b[<64;bad;3M','\x1b[<64;3;\rM']){
  for(const byte of value)f.input.write(byte);
 }
 assert.equal(f.ui.editor.text,'');assert.equal(f.counts().admits,0);
 const literal='\x1b[<64;3;3M';f.input.write('\x1b[200~'+literal+'\x1b[201~');assert.equal(f.ui.editor.text,literal);f.ui.dispose();
});
test('C-TUI-A-R03 admitted history restores original draft caret and snapshots',()=>{
 const f=fixture('/tmp');f.ui.phase='idle';const emit=(prompt:string)=>f.presentation.observe({type:'run.started',runId:prompt,task:prompt});emit('first');emit('second');emit('second');
 f.ui.editor.insert('unsent');f.ui.editor.caret=2;const snap={path:'file',bytes:1,sha256:'hash',text:'x'};f.ui.selected=[snap];f.ui.key(undefined,{name:'up'});assert.equal(f.ui.editor.text,'second');assert.deepEqual(f.ui.selected,[]);
 f.ui.key(undefined,{name:'up'});assert.equal(f.ui.editor.text,'second');f.ui.key(undefined,{name:'up'});assert.equal(f.ui.editor.text,'first');f.ui.key(undefined,{name:'g',ctrl:true});assert.equal(f.ui.editor.text,'unsent');assert.equal(f.ui.editor.caret,2);assert.deepEqual(f.ui.selected,[snap]);
});
test('C-TUI-A-R04 picker Enter hints only, Tab captures once without admission',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wo47-tab-'));await writeFile(join(root,'a.txt'),'snapshot');const f=fixture(root);f.ui.start();f.ui.phase='idle';f.input.write('task @');await wait(()=>!!f.ui.picker&&!f.ui.picker.loading);
 f.input.write('\r');await new Promise(r=>setTimeout(r,20));assert.ok(f.ui.picker);assert.equal(f.ui.picker.capturing,false);assert.equal(f.ui.selected.length,0);f.input.write('\t\r\t');await wait(()=>!f.ui.picker);assert.equal(f.ui.selected[0]?.text,'snapshot');assert.equal(f.ui.focus,'composer');assert.equal(f.counts().admits,0);f.ui.dispose();
});

test('C-TUI-A-R03 visual wraps take priority, no-history boundaries retain caret',()=>{
 const f=fixture('/tmp');f.ui.phase='idle';f.ui.editor.insert('中'.repeat(60));const before=f.ui.editor.visual(77);assert.ok(before.row>0);f.ui.key(undefined,{name:'up'});assert.equal(f.ui.editor.visual(77).row,before.row-1);const caret=f.ui.editor.caret;f.ui.key(undefined,{name:'up'});assert.equal(f.ui.editor.caret,caret);assert.equal(f.ui.editor.text,'中'.repeat(60));
});
test('C-TUI-A-R01 quarantines oversized malformed mouse payload and preserves paste',()=>{
 const f=fixture('/tmp');f.ui.start();f.ui.phase='idle';f.input.write('\x1b[<'+('9'.repeat(10000)));f.input.write('\r\t@ignored');f.input.write('M');assert.equal(f.ui.editor.text,'');assert.equal(f.ui.picker,undefined);assert.equal(f.counts().admits,0);f.input.write('safe');assert.equal(f.ui.editor.text,'safe');f.ui.dispose();
});

test('C-TUI-A-R02 CRLF is one source grapheme but retains an inert CR and visible line break',()=>{
 const rows=sourceRows('one\r\ntwo',40);assert.deepEqual(rows.map(r=>r.text),['one\\u000d','two']);assert.equal(rows[1]!.start,4);
});

test('C-TUI-A-R05 every frame split is clock-independent; Ctrl-G drains and paste BEL is literal',async t=>{
 const {FramedInput}=await import('../src/tui/framed-input.ts');t.mock.timers.enable({apis:['setTimeout','Date']});
 const frames=['\x1b[<64;3;3M','\x1b[<65;3;3M','\x1b[A','\x1b[1;5F','\x1b\r','\x1b[200~x\x07\x1b[<64;3;3M\x1b[201~'];
 for(const frame of frames){const expected:unknown[]=[];new FramedInput(e=>expected.push(e)).feed(frame);
  for(let split=1;split<frame.length;split++){const events:unknown[]=[];const p=new FramedInput(e=>events.push(e));p.feed(frame.slice(0,split));for(const delay of [50,350,800,1200,2**40])t.mock.timers.tick(delay);p.feed(frame.slice(split));assert.deepEqual(events,expected);assert.equal(p.state.pending,false);}
 }
 const events:unknown[]=[];const p=new FramedInput(e=>events.push(e));p.feed('\x1b');p.feed('\x07');assert.equal(p.state.pending,true);p.feed('[<64;3;3M');assert.deepEqual(events,[{type:'key',text:undefined,key:{name:'g',ctrl:true}}]);assert.equal(p.state.pending,false);
 events.length=0;p.feed('\x1b[');p.feed('\x07');p.feed('200~ignored\x07\r@\x1b[201~');assert.equal(events.length,1);assert.equal(p.state.pending,false);
});
test('C-TUI-A-R05 frame ceiling and unsupported CSI SS3 control strings quarantine all payload',async()=>{
 const {FramedInput}=await import('../src/tui/framed-input.ts');
 for(const length of [4095,4096,4097,100000]){const events:unknown[]=[];const p=new FramedInput(e=>events.push(e));p.feed('\x1b[<');for(let n=3;n<length;n++){p.feed('9');assert.ok(p.state.retainedBytes<=4096);}assert.equal(p.state.quarantined,length>4096);p.feed('\r\t@');p.feed('M');assert.equal(p.state.pending,false);assert.deepEqual(events,[]);}
 for(const frame of ['\x1b[999~','\x1bOA','\x1bx','\x1b]title\x1b\\','\x1bPbody\r\t@\x1b\\','\x1bXbody\x1b\\','\x1b^body\x1b\\','\x1b_body\x1b\\']){const events:unknown[]=[];const p=new FramedInput(e=>events.push(e));for(const c of frame)p.feed(c);assert.deepEqual(events,[],frame);assert.equal(p.state.pending,false,frame);}
});
test('C-TUI-A-R05 pending ESC keeps picker intact; Ctrl-G closes without late wheel or text; cancellation remains effective',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date']});const f=fixture('/tmp');f.ui.start();f.ui.phase='idle';f.ui.editor.insert('draft');f.input.write('\x1b');t.mock.timers.tick(2**40);assert.equal(f.ui.editor.text,'draft');assert.equal(f.ui.inputState.pending,true);f.input.write('\x07');f.input.write('[<64;3;3M');assert.equal(f.ui.editor.text,'draft');assert.equal(f.ui.inputState.pending,false);
 f.ui.phase='running';f.input.write('\x1b[<');f.input.write('\x03');f.input.write('\x03');assert.equal(f.counts().cancels,1);f.input.write('64;3;3M');assert.equal(f.ui.editor.text,'draft');f.ui.dispose();
});

test('copy selects retained output across tasks and views without admitting work or resolving approvals', async t => {
 const {ui, input, output, presentation, counts}=fixture('/tmp');
 let bytes='';
 output.on('data',chunk=>{bytes+=chunk.toString();});
 ui.start();
 t.after(()=>ui.dispose());
 const inject=(record:Record<string,unknown>)=>presentation.observe(record as Parameters<typeof presentation.observe>[0]);
 const command=(value:string)=>input.write(value+'\r');
 const files=new Set<string>();
 t.after(async()=>{const {rm}=await import('node:fs/promises');const {dirname}=await import('node:path');for(const file of files)await rm(dirname(file),{recursive:true,force:true});});
 const copy=async()=>{
  input.write('\x19');
  const file=(ui as unknown as {lastCopyFile:string}).lastCopyFile;
  files.add(file);
  const fs=await import('node:fs/promises');
  assert.equal((await fs.stat(file)).mode&0o777,0o600);
  const text=await fs.readFile(file,'utf8');
  input.write('\x07');
  return text;
 };
 assert.doesNotMatch(bytes,/\x1b\[\?100[026]h|\x1b\]52;/);

 const long='起点 👩‍💻\n'+'  const path = "a\\b";\n'.repeat(65)+'末尾';
 for(const [runId,answer] of [['one',long],['two','next answer']] as const){
  inject({type:'run.started',runId,task:runId});
  inject({type:'model.turn_started',runId,turn:1});
  presentation.progress!({runId,turn:1,text:answer} as Parameters<NonNullable<typeof presentation.progress>>[0]);
  inject({type:'model.turn_settled',runId,text:answer});
  for(const isError of [false,true]){
   const id=String(isError);
   inject({type:'tool.started',runId,toolCallId:id,toolName:'bash',arguments:{api_key:'private_canary'}});
   inject({type:'tool.settled',runId,toolCallId:id,toolName:'bash',isError,text:runId+' '+(isError?'failure':'success')+'\nsecond line',details:{hidden:'private_canary'}});
  }
 }
 ui.editor.insert('unsent-private-draft');
 assert.doesNotMatch(bytes,/\x1b\]52;/);
 const all=await copy();
 assert.equal(all.split(long).length,2);
 for(const label of ['one success','one failure','two success','two failure'])assert.ok(all.includes(label+'\nsecond line'));
 assert.doesNotMatch(all,/private_canary|unsent-private-draft|\x1b/);
 assert.equal(ui.editor.text,'unsent-private-draft');
 ui.editor.clear();command(':details');
 const details=await copy();assert.match(details,/Full tool result\ntwo failure\nsecond line/);
 assert.doesNotMatch(details,/private_canary|one success/);
 input.write('\x07');
 const ac=new AbortController();
 const decision=(ui as unknown as {requestApproval(r:object,s:AbortSignal):Promise<{decision:string}>}).requestApproval(
  {requestId:'approval-1',tool:'bash',workspace:'/tmp',reason:'shell_host_authority',target:'test operation',metadata:[]},ac.signal);
 assert.match(await copy(),/test operation/);
 assert.ok(ui.approval,'copy must leave approval pending');
 ac.abort();assert.equal((await decision).decision,'deny');
 assert.deepEqual(counts(),{admits:0,cancels:0});
});

test('large retained output stays complete in the private file and sends no clipboard control',async t=>{
 const {copyOutput}=await import('../src/tui/copy-output.ts');
 const {readFile,rm}=await import('node:fs/promises');
 const {dirname}=await import('node:path');
 const expected='中\tfile\\name\n'.repeat(8192);
 const controls:string[]=[];
 const receipt=copyOutput('\x1b[31m'+expected+'\x1b[0m',s=>controls.push(s));
 assert.ok(receipt.file);const file=receipt.file;
 t.after(()=>rm(dirname(file),{recursive:true,force:true}));
 assert.deepEqual(controls,[]);
 assert.match(receipt.lines.join('\n'),/skipped/);
 assert.equal(await readFile(file,'utf8'),expected);
});

test('split UTF-8 paste normalizes only actual CRs while controls, commands and literal escapes remain data',()=>{
 const {ui,input,sent,counts}=fixture(tmpdir());
 ui.start();
 try {
  const source='中e\u0301👩‍💻\r\n:exit\r@file\n\\u000d\x03\x07\x1b[2J\r';
  const expected='中e\u0301👩‍💻\n:exit\n@file\n\\u000d\x03\x07\x1b[2J\n';
  for(const byte of Buffer.from('\x1b[200~'+source+'\x1b[201~'))input.write(Buffer.from([byte]));
  assert.equal(ui.editor.text,expected);
  assert.equal(ui.picker,undefined);
  assert.deepEqual(counts(),{admits:0,cancels:0});
  input.write('\x1b\r');
  input.write('行');
  assert.deepEqual(sent,[]);
  input.write('\r');
  assert.deepEqual(sent,[expected+'\n行']);
 } finally {ui.dispose();}
});

test('failure and cancellation replace provisional deltas with the returned partial result only',async t=>{
 const {ui,input,output,presentation,counts}=fixture(tmpdir());
 let raw='';
 output.on('data',chunk=>{raw+=String(chunk);});
 ui.start();t.after(()=>ui.dispose());
 const {readFile,rm}=await import('node:fs/promises');
 const {dirname}=await import('node:path');
 for(const status of ['cancelled','model_error','incomplete'] as const){
  const runId=status;
  ui.phase='running';
  presentation.observe({type:'run.started',runId,task:'next task '+status});
  presentation.observe({type:'model.turn_started',runId,turn:1});
  const delta=(text:string)=>presentation.progress!({runId,turn:1,text} as never);
  delta('private-transient');delta('late');
  if(status==='cancelled')input.write('\x03');
  else presentation.observe({type:'model.turn_settled',runId,turn:1,text:'',failure:{}} as never);
  const finalText=status==='cancelled'?'':'returned '+status;
  presentation.settle({runId,status,finalText,toolCalls:0} as never);
  const settled=raw;
  delta('after settlement');
  await new Promise<void>(done=>setImmediate(done));
  assert.equal(raw,settled);
  assert.equal(ui.entries.at(-1)?.text,finalText);
  assert.match(ui.entries.at(-1)!.status,/Partial response/);
 }
 assert.equal(counts().cancels,1);
 ui.phase='idle';
 input.write('\x19');
 const file=(ui as unknown as {lastCopyFile:string}).lastCopyFile;
 t.after(()=>rm(dirname(file),{recursive:true,force:true}));
 const copied=await readFile(file,'utf8');
 assert.doesNotMatch(copied,/private-transient|late|after settlement/);
 assert.match(copied,/returned model_error/);
 assert.match(copied,/returned incomplete/);
});

async function interactive(t:TestContext, turns=8){
 const root=await mkdtemp(join(tmpdir(),'pan-turn-'));
 const archiveStore=await RunArchiveStore.open(join(root,'memory'));
 const {adapter,faux}=scriptedAdapter();
 const input=Object.assign(new PassThrough(),{isTTY:true,isRaw:false,setRawMode(value:boolean){this.isRaw=value;}});
 const output=Object.assign(new PassThrough(),{isTTY:true,columns:40,rows:12});
 let rendered='';
 output.on('data',chunk=>{rendered+=chunk;});
 const presentation=createCompactPresentation();
 await writeFile(join(root,'marker.txt'),'must-not-read');
 const events:SessionObservation[]=[];
 const hooks={observe:(_event:SessionObservation)=>{},admit:()=>{}};
 const session=new GeneralAgentSession({
  kernel:'native',adapter,tools:createPanTrustedLocalTools(root).tools,authorization:{mode:'strict',workspace:root},limits:{maxModelTurns:turns},systemPrompt:'test',
  memory:{archiveStore,runbook:async()=>{hooks.admit();return {content:'test',revision:'sha256:'+'0'.repeat(64)};}},
  onObservation:event=>{events.push(event);presentation.observe(event);hooks.observe(event);}
 });
 const ui=new DailyWorkspace({input,output,session,presentation,archiveStore,model:'test',provider:'test',thinking:'off',workspace:root});
 ui.start();
 t.after(async()=>{ui.dispose();await session.close();await rm(root,{recursive:true,force:true});});
 const send=(text:string)=>{input.write(text);};
 const idle=()=>wait(()=>ui.phase==='idle');
 const users=()=>faux.state.requests.map(r=>r.context.messages.flatMap(m=>m.role==='user'?m.content.map(c=>c.type==='text'?c.text:'image'):[]));
 return {ui,input,send,idle,adapter,faux,hooks,users,events,archiveStore,screen:()=>rendered};
}

test('TURN/1 F1 U1 · mixed queue at 40x12, same session, sealed FIFO, unsubmitted draft retained',async t=>{
 const f=await interactive(t);
 const sealed:string[]=[];
 const settle=f.archiveStore.beginRun.bind(f.archiveStore);
 f.archiveStore.beginRun=async(...args)=>{
  const writer=await settle(...args);
  const seal=writer.settle.bind(writer);
  writer.settle=async(...args)=>{const result=await seal(...args);sealed.push(writer.runId);return result;};
  return writer;
 };
 const admittedAfter:number[]=[];
 f.hooks.admit=()=>{admittedAfter.push(sealed.length);};
 f.faux.setResponses([
  ()=>{f.send('later1\x06now\x14later2\x06draft');return response('answer');},
  response('corrected'),response('one'),response('two')
 ]);
 f.send('initial\r');
 await f.idle();
 assert.deepEqual(f.users(),[['initial'],['initial','now'],['initial','now','later1'],['initial','now','later1','later2']]);
 assert.equal(new Set(f.faux.state.requests.map(r=>r.sessionId)).size,1);
 assert.equal(new Set(sealed).size,3);
 assert.deepEqual(admittedAfter,[0,1,2]);
 assert.equal(f.ui.editor.text,'draft');
 assert.match(f.screen(),/Ctrl-T Steer.*Ctrl-F Follow-up/);
 assert.match(f.screen(),/Pending Steer 1 \/ Follow 2/);
 assert.match(f.screen(),/Steer sent/);
 assert.deepEqual(f.ui.history,['initial','now','later1','later2']);
});

test('TURN/1 D1 · held on cancel, model failure, exhausted turn, late steer or failed follow-up admission',async t=>{
 for(const why of ['cancel','failure','limit','late','admission']){
  const f=await interactive(t,why==='limit'?1:8);
  let done=false;
  const queue=()=>{f.send(why==='admission'?'queued\x06draft':'steer\x14queued\x06draft');};
  f.hooks.observe=event=>{
   if(why==='late'&&event.type==='run.terminal'&&!done){done=true;queue();}
  };
  let admitted=0;
  f.hooks.admit=()=>{if(++admitted===2&&why==='admission')throw Error('admission denied');};
  f.faux.setResponses([
   ()=>{
    if(why!=='late')queue();
    if(why==='cancel')f.send('\x03');
    return response('first');
   },
   why==='failure'?response('',{stopReason:'error'}):response('fresh'),response('fresh')
  ]);
  f.send('initial\r');
  await f.idle();
  assert.equal(f.ui.editor.text,why==='late'?'steerqueueddraft':'draft',why);
  assert.equal(f.users().length,why==='failure'?2:1,why);
  if(why!=='late'){
   f.send('\x02');
   assert.match(f.ui.overlay!.lines.join(' '),/Held follow-up/);
   f.send('\x02');
   assert.equal(f.ui.editor.text,'draft');
   f.send('\x07');f.send('\x15');f.send('\x02');f.send('\x02');
   assert.equal(f.ui.editor.text,why==='admission'?'queued':'steer');
  }
  f.send('\x15fresh\r');
  await f.idle();
  const latest=f.users().at(-1)!;
  assert.equal(latest.at(-1),'fresh');
  assert.ok(!latest.includes('steer')&&!latest.includes('queued'),why);
 }
});

test('TURN/1 D1 · review, scoped requests, framed paste and overflow stay editable',async t=>{
 const f=await interactive(t);
 let snapshots:string[]=[];
 const proposals=[':exit','/repo https://github.com/a/b','/tmp/shot.png describe','@skill:demo','Compare local a.md with https://example.org/page','x'.repeat(8193)];
 f.faux.setResponses([()=>{
  for(const text of proposals){
   f.ui.editor.text=text;
   f.send('\x14\x06');
   snapshots.push(f.ui.editor.text);
  }
  f.send('\x15\x1b[200~literal\x14\x06\x1b[201~\x14\x06');
  snapshots.push(f.ui.editor.text);
  f.send('\x15\x16safe\x14\x06');
  snapshots.push(f.ui.editor.text);
  f.send('\x07\x15');
  for(let i=0;i<9;i++)f.send('item'+i+'\x06');
  return response('',{stopReason:'error'});
 }]);
 f.send('initial\r');
 await f.idle();
 assert.deepEqual(snapshots,[...proposals,'literal\x14\x06','safe']);
 assert.equal(f.ui.editor.text,'item8');
 assert.match(f.screen(),/Queue full/);
 assert.deepEqual(f.users(),[['initial']]);
 const records=await f.archiveStore.readArchive(f.ui.runId);
 assert.doesNotMatch(JSON.stringify(records),/item0|shot\.png|literal|skill:demo/);
});

test('TURN/1 D1 · approval owns input and a denied read halts automatic follow-ups',async t=>{
 const f=await interactive(t);
 f.faux.setResponses([
  ()=>{
   f.send('queued\x06draft');
   return response(call('read',{path:'marker.txt'},{id:'strict-read'}),{stopReason:'tool_calls'});
  },
  response('declined')
 ]);
 f.send('initial\r');
 await wait(()=>!!f.ui.approval);
 f.send('\x06\x14\x02');
 assert.equal(f.ui.editor.text,'draft');
 assert.equal(f.ui.approval!.choice,0);
 f.send('\r');
 await f.idle();
 assert.deepEqual(f.users(),[['initial'],['initial']]);
 assert.equal(f.ui.editor.text,'draft');
 const records=await f.archiveStore.readArchive(f.ui.runId);
 assert.match(JSON.stringify(records),/approval_denied/);
 assert.doesNotMatch(JSON.stringify(records),/must-not-read|queued|draft/);
 f.send('\x02');
 assert.match(f.ui.overlay!.lines.join(' '),/Held follow-up .*tool error.*queued/);
});

test('TURN/1 D1 · scoped tasks retain busy drafts and explicit exit discards pending work',async t=>{
 const f=await interactive(t);
 f.faux.setResponses([
  ()=>{f.send('draft\x06\x14');return response('restricted');},
  ()=>{f.send('never\x06\x04');return response('stop');}
 ]);
 f.send('Compare local a.md with https://example.org/page\r');
 await f.idle();
 assert.match(f.screen(),/Unavailable here: use idle Enter/);
 assert.equal(f.ui.editor.text,'draft');
 f.send('\x15ordinary\r');
 await f.ui.closed;
 assert.equal(f.users().length,2);
 assert.doesNotMatch(JSON.stringify(f.users()),/never|draft/);
});

test('TURN/1 U1 · capacity follows live queue after partial or full drain, preserving the ninth draft',async t=>{
 for(const scenario of ['partial','complete','reuse']){
  const f=await interactive(t);
  // Inspect the latest primary frame, excluding earlier renders of a genuinely full queue.
  const frame=()=>f.screen().split('\x1b[J').at(-1)!;
  let full='',active='',details='',afterView='',retained='';
  f.hooks.observe=event=>{
   if(event.type!=='model.turn_settled'||event.turn!==2)return;
   active=frame();
   f.send('\x02');
   details=f.ui.overlay!.lines.find(line=>line.startsWith('Pending')||line==='Empty')!;
   f.send('\x07');
   afterView=frame();
   retained=f.ui.editor.text;
   if(scenario==='reuse')f.send('\x14');
  };
  f.faux.setResponses([
   ()=>{
    for(let i=0;i<8;i++)f.send('queue'+i+(i===7&&scenario==='partial'?'\x06':'\x14'));
    f.send('extra\x06');
    full=frame();
    return response('initial answer');
   },response('steered'),response('done')
  ]);
  f.send('initial\r');
  await f.idle();
  assert.match(full,/Queue full/);
  assert.equal(retained,'extra');
  const hint=scenario==='partial'?/Pending Follow 1/:/Ctrl-T Steer.*Ctrl-F Follow-up/;
  assert.match(active,hint);
  assert.match(afterView,hint);
  assert.match(details,scenario==='partial'?/Pending follow-up .*queue7/:/^Empty$/);
  assert.doesNotMatch(frame(),/Queue full/);
  assert.match(frame(),/idle/);
  assert.equal(f.ui.editor.text,scenario==='reuse'?'':'extra');
  assert.equal(f.users().at(-1)!.filter(text=>text==='extra').length,scenario==='reuse'?1:0);
 }
});

test('ROUTE/1 I1 G1 busy Enter uses local timing cues with no classifier and follows after seal',async t=>{
 const f=await interactive(t);
 let inferred=0;
 f.adapter.forkIsolated=()=>{inferred++;return f.adapter;};
 f.faux.setResponses([
  ()=>{f.send('完成后再运行测试\r');f.send("Don't edit files yet\r");return response('partial');},
  response('corrected'),response('next')
 ]);
 f.send('initial\r');
 await f.idle();
 assert.equal(inferred,0);
 assert.deepEqual(f.users(),[['initial'],['initial',"Don't edit files yet"],['initial',"Don't edit files yet",'完成后再运行测试']]);
 assert.equal(f.events.filter(e=>e.type==='run.started').length,2);
 assert.match(f.screen(),/Enter sends.*paid model/);
 assert.match(f.screen(),/Pending Steer 1 \/ Follow 1/);
});

test('ROUTE/1 G1 D1 final text waits, decision belongs to one input, override/cancel reject late results',async t=>{
 for(const action of ['steer','follow_up','dismiss','cancel','exit']){
  const f=await interactive(t);
  let resolve!:(outcome:ReturnType<typeof response>)=>void;
  let signal:AbortSignal|undefined;
  f.adapter.forkIsolated=()=>({...f.adapter,exchange:async request=>{
   signal=request.signal;
   return new Promise(done=>{resolve=done;});
  }});
  f.faux.setResponses([
   ()=>{f.send('use another path\rnext draft');return response('done');},
   response('second'),response('third')
  ]);
  f.send('initial\r');
  await wait(()=>!!signal&&f.events.some(e=>e.type==='model.turn_settled'));
  assert.ok(!f.events.some(e=>e.type==='run.terminal'));
  assert.match(f.screen(),/Classifying.*use another path/);
  assert.equal(f.ui.editor.text,'next draft');
  f.send(({steer:'\x14',follow_up:'\x06',dismiss:'\x07',cancel:'\x03',exit:'\x04'})[action]!);
  if(action==='exit')await f.ui.closed;
  else await f.idle();
  assert.equal(signal?.aborted,true);
  resolve(response(action==='follow_up'?'steer':'follow_up'));
  await new Promise(done=>setImmediate(done));
  assert.equal(f.ui.editor.text,'next draft');
  const sent=action==='steer'||action==='follow_up';
  assert.deepEqual(f.users(),sent?[['initial'],['initial','use another path']]:[['initial']]);
  assert.equal(f.events.filter(e=>e.type==='run.started').length,action==='follow_up'?2:1);
  if(action==='dismiss'||action==='cancel'){
   f.send('\x02');
   assert.match(f.ui.overlay!.lines.join(' '),/Held draft.*use another path/);
   f.send('\x07');
   f.send('\x15new task\r');
   await f.idle();
   assert.deepEqual(f.users().at(-1),['initial','new task']);
  }
 }
});

test('ROUTE/1 G1 D1 stalled decision blocks both tool calls, follow resumes approval, steer pairs both skips',async t=>{
 for(const label of ['steer','follow_up']){
  const f=await interactive(t);
  let resolve!:(outcome:ReturnType<typeof response>)=>void;
  f.adapter.forkIsolated=()=>({...f.adapter,exchange:()=>new Promise(done=>{resolve=done;})});
  f.faux.setResponses([
   ()=>{f.send('consider the alternative\r');return response(
    ['one','two'].map(id=>call('read',{path:'marker.txt'},{id})),{stopReason:'tool_calls'});},
   response('after calls'),response('next task')
  ]);
  f.send('initial\r');
  await wait(()=>!!resolve&&f.events.some(e=>e.type==='model.turn_settled'));
  assert.equal(f.ui.approval,undefined);
  assert.ok(!f.events.some(e=>e.type==='tool.started'));
  resolve(response(label));
  if(label==='follow_up'){
   for(const id of ['one','two']){
    await wait(()=>f.ui.approval?.request.callId===id);
    f.send('\x1b[B\r');
   }
  }
  await f.idle();
  const paired=f.faux.state.requests[1]!.context.messages.filter(m=>m.role==='tool_result');
  assert.deepEqual(paired.map(m=>[m.toolCallId,m.isError]),[['one',label==='steer'],['two',label==='steer']]);
  assert.equal(f.events.filter(e=>e.type==='tool.started').length,label==='steer'?0:2);
  assert.equal(f.events.filter(e=>e.type==='tool.skipped').length,label==='steer'?2:0);
  assert.equal(f.users().length,label==='steer'?2:3);
  assert.equal(f.users().at(-1)?.at(-1),'consider the alternative');
 }
});

test('ROUTE/1 G1 D1 decision during tool start logging prevents execution, preserves paired settlement',async t=>{
 const f=await interactive(t);
 let resolve!:(outcome:ReturnType<typeof response>)=>void;
 f.adapter.forkIsolated=()=>({...f.adapter,exchange:()=>new Promise(done=>{resolve=done;})});
 f.hooks.observe=event=>{if(event.type==='tool.started')f.send('clarification\r');};
 f.faux.setResponses([response(call('read',{path:'marker.txt'},{id:'one'}),{stopReason:'tool_calls'}),response('ok')]);
 f.send('initial\r');
 await wait(()=>!!resolve);
 assert.equal(f.ui.approval,undefined);
 resolve(response('steer'));
 await f.idle();
 assert.equal(f.ui.approval,undefined);
 const archive=await f.archiveStore.readArchive(f.ui.runId);
 assert.match(JSON.stringify(archive),/steered/);
 assert.doesNotMatch(JSON.stringify(archive),/must-not-read|Classify timing/);
});

test('ROUTE/1 D1 recover from API failure, malformed result, conflict and exhausted inference budget',async t=>{
 for(const kind of ['api','malformed','tool','length','error','conflict','budget','ambiguous']){
  const f=await interactive(t,kind==='budget'?2:8);
  let calls=0;
  f.adapter.forkIsolated=()=>({...f.adapter,exchange:async()=>{
   calls++;
   if(kind==='api')throw Error('private-canary');
   if(kind==='error')return response('',{stopReason:'error',errorMessage:'private-canary'});
   if(kind==='tool')return response(call('read',{path:'marker.txt'},{id:'skip'}),{stopReason:'tool_calls'});
   if(kind==='length')return response('steer',{stopReason:'length'});
   return response(kind==='ambiguous'?'ambiguous':'steer\nfollow_up');
  }});
  const text=kind==='conflict'?'完成后再测，现在先别写代码':'use the alternative';
  f.faux.setResponses([()=>{f.send(text+'\r');return response('done');},response('second')]);
  f.send('initial\r');
  await f.idle();
  assert.equal(calls,kind==='conflict'||kind==='budget'?0:1);
  assert.doesNotMatch(f.screen(),/private-canary/);
  assert.match(f.screen(),/Steer · (Unavailable|Invalid|Mixed timing|Limit|Unsure)/);
  assert.equal(f.ui.editor.text,'');
  assert.deepEqual(f.users(),[['initial'],['initial',text]]);
  assert.equal(f.events.filter(e=>e.type==='run.started').length,1);
 }
});

test('ROUTE/1 D1 protected drafts, paste tails, commands and limits cannot send',async t=>{
 const f=await interactive(t);
 let calls=0;
 f.adapter.forkIsolated=()=>{calls++;return f.adapter;};
 const probes=[':exit','PAN_AGENT_ATTACHED_TASK_V2\n{}','/repo https://github.com/a/b','/tmp/shot.png describe',
  '@skill:demo','password=private-canary','sk-123456789123456','x'.repeat(8193)];
 const retained:string[]=[];
 f.faux.setResponses([()=>{
  for(const text of probes){
   f.ui.editor.text=text;
   f.send('\r');
   retained.push(f.ui.editor.text);
  }
  f.send('\x15\x1b[200~先不要改\x1b[201~\r\x14\x06');
  retained.push(f.ui.editor.text);
  return response('done');
 }]);
 f.send('initial\r');
 await f.idle();
 assert.deepEqual(retained,[...probes,'先不要改']);
 assert.equal(calls,0);
 assert.deepEqual(f.users(),[['initial']]);
});

test('ROUTE/1 D1 repair · mixed scope automatically steers before the actual tool boundary',async t=>{
 for(const text of ['完成后再运行测试，但当前请终止所有写入。','Audit the changes. Lock the workspace.']){
  const f=await interactive(t);
  let calls=0;
  f.adapter.forkIsolated=()=>({...f.adapter,exchange:async()=>{calls++;return response('follow_up');}});
  f.faux.setResponses([
   ()=>{f.send(text+'\r');return response(call('read',{path:'marker.txt'},{id:'probe'}),{stopReason:'tool_calls'});},
   response('updated')
  ]);
  f.send('initial\r');
  await f.idle();
  assert.equal(calls,text.startsWith('Audit')?1:0);
  assert.match(f.screen(),/Steer · (Mixed timing|Unsure)/);
  assert.ok(!f.events.some(e=>e.type==='tool.started'));
  assert.deepEqual(f.users(),[['initial'],['initial',text]]);
  assert.equal(f.events.filter(e=>e.type==='tool.skipped').length,1);
  assert.equal(f.events.filter(e=>e.type==='run.started').length,1);
 }
});

test('ENTER/1 F1 unsupported inference defaults to steering, exhausted conversation holds it',async t=>{
 for(const turns of [1,8]){
  const f=await interactive(t,turns);
  f.adapter.forkIsolated=undefined;
  f.faux.setResponses([()=>{f.send('inspect another file\r');return response('done');},response('ok')]);
  f.send('initial\r');
  await f.idle();
  assert.match(f.screen(),/Steer · Unavailable/);
  assert.deepEqual(f.users(),turns===1?[['initial']]:[['initial'],['initial','inspect another file']]);
  if(turns===1){
   f.send('\x02');
   assert.match(f.ui.overlay!.lines.join(' '),/Held steer .*turn limit.*inspect another file/);
  }
 }
});

test('ENTER/1 G1 change a queued choice in either direction while the original exchange is still running',async t=>{
 const f=await interactive(t);
 const text='Stop now, summarize later';
 f.faux.setResponses([
  ()=>{
   f.send(text+'\r');
   f.send('Next, add tests\r');
   f.send('draft');
   f.send('\x02');
   f.send('\x1b[D');
   f.send('\x06');
   f.send('\x02');
   f.send('\x14');
   return response('first');
  },
  response('steered'),response('followed')
 ]);
 f.send('initial\r');
 await f.idle();
 assert.deepEqual(f.users(),[['initial'],['initial','Next, add tests'],['initial','Next, add tests',text]]);
 assert.equal(f.events.filter(e=>e.type==='run.started').length,2);
 assert.equal(f.ui.editor.text,'draft');
 assert.match(f.screen(),/Left\/Right.*Ctrl-T/);
});

test('ENTER/1 G1 a delayed queue key cannot change an in-flight snapshot, even for repeated text',async t=>{
 const f=await interactive(t);
 const text='Next, summarize';
 f.faux.setResponses([
  ()=>{
   f.send(text+'\r');
   f.send(text+'\x14');
   f.send('\x02');
   return response('first');
  },
  ()=>{
   // The second item was selected, then reserved by this exchange.
   f.send('\x06');
   f.send('\x1b[D');
   f.send('\x14'); // move the earlier follow-up into the next turn
   return response('second');
  },response('third')
 ]);
 f.send('initial\r');
 await f.idle();
 assert.deepEqual(f.users(),[['initial'],['initial',text],['initial',text,text]]);
 assert.equal(f.events.filter(e=>e.type==='run.started').length,1);
 assert.equal(f.events.filter(e=>e.type==='user.steered').length,2);
});
