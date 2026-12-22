import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { RunArchiveStore } from '../src/memory/run-archive.ts';
import { stripVTControlCharacters } from 'node:util';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { markdownRows, paintMarkdown } from '../src/tui/markdown.ts';
import { width, graphemes, wrap, terminalText } from '../src/tui/daily-editor.ts';
import { DailyWorkspace } from '../src/tui/daily-workspace.ts';
import { createCompactPresentation } from '../src/tui/presentation.ts';
import type { TuiOptions } from '../src/tui/tui.ts';
const sample='# Recovery report\n- **Passed**: 7 tests\n1. Read `main.db`\n```python\nprint("**literal**")\n```\n中文 👩‍💻 🇨🇳 1️⃣';
const plain=(s:string,w=77)=>markdownRows(s,w).map(r=>r.text).join('\n');
test('Markdown subset, literal fenced contents, safe partial delimiters and fallback',()=>{
 assert.equal(plain(sample),'▌ Recovery report\n• Passed: 7 tests\n1. Read ‹main.db›\n┌ code · python\nprint("**literal**")\n└\n中文 👩‍💻 🇨🇳 1️⃣');
 for(const text of ['**partial','`partial','##','```js\n**literal','[link](https://example.com)','<script>literal</script>'])assert.ok(plain(text).includes(text.startsWith('```')?'**literal':text));
 for(let i=0;i<=sample.length;i++)assert.doesNotThrow(()=>markdownRows(sample.slice(0,i),37));
 const rows=markdownRows('**strong** and `code`',80);assert.ok(rows[0]!.cells.some(c=>c.style==='bold'));assert.ok(rows[0]!.cells.some(c=>c.style==='code'));
});
test('cell-aware wrapping keeps CJK/emoji/code intact, source anchors ordered, and escapes hostile controls',()=>{
 const text='# 中文👩‍💻🇨🇳1️⃣\n```js\n'+'中👩‍💻🇨🇳1️⃣'.repeat(60)+'\n```\n\x1b]52;c;attack\x07\x1b[2J\u202e';
 for(const cols of [10,37,77,117]){
  const rows=markdownRows(text,cols);
  assert.ok(rows.every(r=>graphemes(r.text).reduce((n,g)=>n+width(g),0)<=cols));
  assert.ok(rows.every((r,i)=>i===0||r.start>=rows[i-1]!.start));
  const rendered=rows.map(r=>paintMarkdown(r.cells,cols,false).text).join('');
  assert.ok(!rendered.includes('\x1b'));assert.ok(!rendered.includes('\x07'));assert.ok(rendered.includes('\\u001b'));assert.ok(rendered.includes('\\u202e'));
  assert.ok(rendered.includes('中👩‍💻🇨🇳1️⃣'.repeat(60)));
 }
});
test('expanded escapes retain source offsets, styles and adjacent combining marks',()=>{
 const rows=markdownRows('**a\\\u0301**\r\n👩‍💻🇨🇦',1);
 assert.deepEqual(rows.map(r=>[r.text,r.start,r.end]),[
  ['a',0,3],['\\',3,4],['\\\u0301',3,4],
  ['\\',6,7],['u',6,7],['0',6,7],['0',6,7],['0',6,7],['d',6,8],
  ['👩‍💻',8,9],['🇨🇦',9,11],
 ]);
 assert.deepEqual(rows.slice(0,3).map(r=>r.cells[0]?.style),['bold','bold','bold']);
 assert.deepEqual(paintMarkdown(rows[2]!.cells,1,true),{text:'\x1b[22;39m\x1b[1m\\\u0301\x1b[22;39m',used:1});
 assert.deepEqual(paintMarkdown(rows.at(-1)!.cells,1,false),{text:'',used:0});
 assert.deepEqual(paintMarkdown(rows.at(-1)!.cells,2,false),{text:'🇨🇦',used:2});
 const control=markdownRows('\x1b\u0301',Infinity)[0]!;
 assert.deepEqual(control.cells.map(c=>c.text),['\\','u','0','0','1','b','\u0301']);
});

test('terminal escapes preserve valid surrogate pairs and cover every unsafe range',()=>{
 const input='\x00\x1f \\~\x7f\x9f\xa0\u2027\u2028\u202e\u202f\u2065\u2066\u2069\u206a\ud800👩‍💻\udfff';
 const safe='\\u0000\\u001f \\\\~\\u007f\\u009f\xa0\u2027\\u2028\\u202e\u202f\u2065\\u2066\\u2069\u206a\\ud800👩‍💻\\udfff';
 assert.equal(terminalText(input),safe);
 for(const cols of [1,2,40,80,Infinity])assert.equal(markdownRows(input,cols).map(r=>r.text).join(''),safe);
});

function fixture(extra:Partial<TuiOptions>={}){
 const input=Object.assign(new PassThrough(),{isTTY:true,isRaw:false,setRawMode(v:boolean){this.isRaw=v;}});
 const output=Object.assign(new PassThrough(),{isTTY:true,columns:80,rows:35});let frame='';output.on('data',b=>{frame+=String(b);});
 const presentation=createCompactPresentation();let requests=0;let approval:((r:unknown,s:AbortSignal)=>Promise<unknown>)|undefined;const session={setApprovalChannel(channel:typeof approval){approval=channel;},cancel(){},close:async()=>{},contextMessageCount:0,runTask(){requests++;throw Error('No calls');}};
 const ui=new DailyWorkspace({input,output,presentation,session,workspace:'/tmp',provider:'fixture',model:'fixture',...extra} as unknown as TuiOptions);
 return {ui,presentation,input,output,frame:()=>frame,requests:()=>requests,approval:()=>approval};
}
test('actual workspace renders assistant only, retains raw input and tool rows, handles stream/resize/NO_COLOR',()=>{
 const old=process.env.NO_COLOR;process.env.NO_COLOR='';const f=fixture();if(old===undefined)delete process.env.NO_COLOR;else process.env.NO_COLOR=old;
 f.presentation.observe({type:'run.started',runId:'fixture',task:'**raw user**'});
 f.presentation.observe({type:'model.turn_started',runId:'fixture',turn:1} as never);
 for(const text of ['# Hello\n**str','ong**\n```js\n**literal**\n```'])f.presentation.progress!({type:'text_delta',text,runId:'fixture',turn:1} as never);
 assert.ok(f.frame().includes('Pan · Responding · provisional\r\n│ # Hello\r\n│ **str'),'first delta immediately visible');
 f.presentation.settle({status:'completed',finalText:'# Hello\n**strong**\n```js\n**literal**\n```',runId:'fixture',toolCalls:0} as never);
 assert.ok(f.frame().includes('▌ Hello'));assert.ok(f.frame().includes('**raw user**'));assert.ok(f.frame().includes('**literal**'));
 assert.ok(!f.frame().includes('\x1b[1m'));assert.ok(!f.frame().includes('\x1b[36m'));
 f.ui.entries.push({role:'Tool',status:'Returned',text:'**literal tool** `command`'});f.ui.draw();assert.ok(f.frame().includes('**literal tool** `command`'));
 const raw=f.ui.entries.find(e=>e.role==='Pan')!.text;
 for(const columns of [40,120,80]){f.output.columns=columns;f.ui.draw();assert.equal(f.ui.entries.find(e=>e.role==='Pan')!.text,raw);}
 assert.equal(f.requests(),0);
});
async function seal(store:RunArchiveStore,id:string,answer:string){
 const writer=await store.beginRun(id);
 await writer.append({type:'run.started',runId:id,task:'fixture'});
 await writer.append({type:'model.turn_settled',runId:id,text:answer});
 await writer.append({type:'run.terminal',runId:id,status:'completed'});
 await writer.settle('terminal','completed');
}
test('sealed replay scrolls every wrapped Markdown row with terminal keys and clamps after resize',async t=>{
 const root=await mkdtemp(join(tmpdir(),'md-replay-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=await RunArchiveStore.open(root);
 const answer=[sample,...Array.from({length:29},(_,i)=>'line '+i),('界é👩‍💻').repeat(40)+' END'].join('\n');
 await seal(store,'r',answer);
 const records=await store.readArchive('r');
 const f=fixture({archiveStore:store});
 f.output.columns=40;f.output.rows=12;
 let frame='';f.output.on('data',chunk=>{frame=String(chunk);});
 f.ui.start();t.after(()=>f.ui.dispose());
 f.input.write(':replay r\r');
 for(let i=0;i<100&&f.ui.overlay?.assistantText===undefined;i++)await new Promise(r=>setTimeout(r,5));
 const view=f.ui.overlay!;
 assert.equal(view.assistantText,answer);
 const checkBody=(expected:string[],offset:number)=>{
  const body=[...frame.matchAll(/\x1b\[(\d+);1H([^]*?)\x1b\[0m/g)]
   .map(m=>stripVTControlCharacters(m[2]!)).filter(row=>row.startsWith('│ '));
  assert.equal(view.offset,offset);
  assert.deepEqual(body,expected.slice(offset,offset+f.output.rows-6));
 };
 for(const [columns,rows] of [[40,12],[100,25],[40,12]] as const){
  f.output.columns=columns;f.output.rows=rows;f.output.emit('resize');
  const expected=[...[view.title,...view.lines].flatMap(line=>wrap(line,columns-3)),...markdownRows(answer,columns-3).map(row=>row.text)].map(line=>'│ '+line);
  const end=Math.max(0,expected.length-(rows-6));
  for(let i=0;i<=end;i++)f.input.write('\x1b[5~');
  checkBody(expected,0);
  for(let offset=1;offset<=end;offset++){f.input.write('\x1b[B');checkBody(expected,offset);}
  f.input.write('\x1b[6~');checkBody(expected,end);
  f.input.write('\x1b[A');checkBody(expected,Math.max(0,end-1));
  f.input.write('\x1b[5~');checkBody(expected,Math.max(0,end-6));
  f.input.write('\x1b[6~');checkBody(expected,Math.min(end,Math.max(0,end-6)+5));
 }
 view.offset=0;
 view.assistantText='Changed answer';
 f.ui.draw();
 assert.match(frame,/Changed answer/);
 assert.doesNotMatch(frame,/Recovery report/);
 view.assistantText=answer;
 f.ui.draw();
 assert.match(frame,/Recovery report/);
 assert.deepEqual(await store.readArchive('r'),records);
 assert.equal(f.requests(),0);
});

test('a closed archive command cannot replace the current screen or its copied text',async t=>{
 const root=await mkdtemp(join(tmpdir(),'md-switch-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=await RunArchiveStore.open(root);
 await seal(store,'old','First answer');await seal(store,'new','Second answer');
 let release!:()=>void;
 const pending=new Promise<void>(resolve=>{release=resolve;});
 const read=store.readArchive.bind(store);
 t.mock.method(store,'readArchive',async(id:string)=>{
  if(id==='old')await pending;
  return read(id);
 });
 const f=fixture({archiveStore:store});
 const command=t.mock.method(f.ui as unknown as {command(text:string):Promise<void>},'command');
 const open=(text:string)=>{
  f.input.write(text+'\r');
  return command.mock.calls.at(-1)!.result!;
 };
 f.ui.start();t.after(()=>f.ui.dispose());
 const old=open(':replay old');
 f.input.write('\x07');
 await open(':replay new');
 const current=f.frame();
 assert.match(current,/Second answer/);
 release();await old;
 assert.equal(f.frame(),current);
 f.input.write('\x19');
 const file=(f.ui as unknown as {lastCopyFile:string}).lastCopyFile;
 t.after(()=>rm(dirname(file),{recursive:true,force:true}));
 const copy=await readFile(file,'utf8');
 assert.match(copy,/Second answer$/);assert.doesNotMatch(copy,/First answer/);
 f.input.write('\x07');
 for(const previous of [':runs',':replay missing']){
  f.input.write('\x07');
  const late=open(previous);
  f.input.write('\x07');
  await open(':context');
  const context=f.frame();
  await late;
  assert.equal(f.frame(),context);
  assert.deepEqual(f.ui.overlay?.lines,['Context messages 0']);
 }
 assert.equal(f.requests(),0);
});

test('approval prompts remain literal and TERM=dumb suppresses generated Markdown styles',async()=>{
 const term=process.env.TERM;const color=process.env.NO_COLOR;process.env.TERM='dumb';delete process.env.NO_COLOR;const f=fixture();if(term===undefined)delete process.env.TERM;else process.env.TERM=term;if(color!==undefined)process.env.NO_COLOR=color;
 f.ui.entries=[{role:'Pan',text:'# Heading\n**bold**',status:'Completed'}];f.ui.draw();assert.ok(f.frame().includes('▌ Heading'));assert.ok(!f.frame().includes('\x1b[1m'));
 const pending=f.approval()!({requestId:'approval',tool:'bash',workspace:'/tmp',reason:'test',target:'**remove** `file`',metadata:[]},new AbortController().signal);
 assert.ok(f.frame().includes('**remove** `file`'));f.ui.key(undefined,{name:'g',ctrl:true});await pending;assert.equal(f.requests(),0);
});
