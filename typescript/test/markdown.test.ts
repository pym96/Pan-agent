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

test('CODE/1 C++ tokens are presentation only, including escapes and continuing comments',()=>{
 for(const lang of ['cpp','C++','cxx title=demo']){
  const lines=['ReportSubject(const ReportSubject& other) = delete;',
   'auto* p = new ReportSubject; // error',
   'auto n = 42; const char* s = "a\\" // **literal**"; /* comment',
   'if ("x") */ return 0;'];
  const rows=markdownRows(['~~~~'+lang,...lines,'~~~~','auto'].join('\n'),Infinity);
  const color=(line:number)=>paintMarkdown(rows[line]!.cells,Infinity,true).text;
  assert.match(color(1),/\x1b\[1;35mconst\x1b/);
  assert.match(color(1),/\x1b\[1;35mdelete\x1b/);
  assert.match(color(2),/\x1b\[2;39m\/\/ error\x1b/);
  assert.match(color(3),/\x1b\[33m42\x1b/);
  assert.match(color(3),/\x1b\[32m"a\\\\\" \/\/ \*\*literal\*\*"\x1b/);
  assert.match(color(4),/\x1b\[2;39mif \("x"\) \*\/\x1b/);
  assert.match(color(4),/\x1b\[1;35mreturn\x1b/);
  assert.equal(color(6),'auto');
  for(const [i,line] of lines.entries()){
   const safe=terminalText(line);
   assert.equal(stripVTControlCharacters(color(i+1)),safe);
   assert.equal(paintMarkdown(rows[i+1]!.cells,Infinity,false).text,safe);
  }
 }
});
test('CODE/1 labels select only known grammars and fence state stays local',()=>{
 for(const [lang,keyword,open,comment] of [
  ['js','const','\x60','//'],['typescript','interface','\x60','//'],['py','def','"""','#']
 ] as const){
  const body=keyword+' count123 = '+open+'中👩‍💻\n'+comment+' return'+open+' '+comment+' done';
  const lines=['~~~'+lang,body,'~~~','~~~'+lang,open+'unterminated','~~~','~~~'+lang,keyword,'~~~'];
  const rows=markdownRows(lines.join('\n'),Infinity);
  const color=(n:number)=>paintMarkdown(rows[n]!.cells,Infinity,true).text;
  assert.ok(color(1).includes('\x1b[1;35m'+keyword+'\x1b'));
  assert.ok(color(1).includes('count123'));
  assert.ok(color(2).includes('\x1b[32m'+comment+' return'+open+'\x1b'));
  assert.ok(color(2).includes('\x1b[2;39m'+comment+' done\x1b'));
  assert.ok(color(8).includes('\x1b[1;35m'+keyword+'\x1b'));
 }
 for(const label of ['','constructor','__proto__','cppx','cpp\x1b]52;c;evil\x07']){
  const rows=markdownRows('~~~'+label+'\nconst s = "hello"; // 2\n~~~',Infinity);
  const colored=rows.map(r=>paintMarkdown(r.cells,Infinity,true).text);
  assert.equal(colored[1],'\x1b[22;39m\x1b[36mconst s = "hello"; // 2\x1b[22;39m');
  assert.ok(!colored.join('').includes('\x1b]'));
 }
});
test('CODE/1 display handles long incomplete, mixed fences, hostile controls and narrow wraps',()=>{
 const body='  const s = "界👩‍💻é\x1b[2J\u202e\x07'+'\\'.repeat(6000)+'\n~~~\n```\n  // literal';
 const rows=markdownRows('````cpp\n'+body+'\n````\n# End',12);
 const displayed=rows.slice(1,-2).map(row=>{
  const color=paintMarkdown(row.cells,12,true);
  assert.equal(stripVTControlCharacters(color.text),row.text);
  assert.equal(color.used,paintMarkdown(row.cells,12,false).used);
  assert.doesNotMatch(color.text,/\x1b\[2J|\u202e|\x07/);
  assert.ok(color.text.endsWith('\x1b[22;39m'));
  return row.text;
 }).join('');
 assert.equal(displayed,body.split('\n').map(terminalText).join(''));
 assert.equal(rows.at(-1)?.text,'▌ End');
});

test('CODE/1 settled TUI keeps long source lines, source copy and plain mode identical',async t=>{
 const source=['~~~cpp','  const char* msg = "several words must stay on the same source line"; // 42','~~~'].join('\n');
 const rendered:string[]=[];
 for(const color of [true,false]){
  const old=process.env.NO_COLOR,term=process.env.TERM;
  if(color)delete process.env.NO_COLOR;else process.env.NO_COLOR='1';
  process.env.TERM='xterm';
  const f=fixture();
  if(old===undefined)delete process.env.NO_COLOR;else process.env.NO_COLOR=old;
  if(term===undefined)delete process.env.TERM;else process.env.TERM=term;
  f.output.columns=40;f.output.rows=12;
  f.presentation.observe({type:'run.started',runId:'fixture',task:'inspect'});
  f.presentation.observe({type:'model.turn_started',runId:'fixture',turn:1} as never);
  f.presentation.settle({status:'completed',finalText:source,runId:'fixture',toolCalls:0} as never);
  assert.equal(f.frame().includes('\x1b[1;35mconst'),color);
  const visible=stripVTControlCharacters(f.frame());
  assert.ok(visible.includes('│ '+source.split('\n')[1]));
  rendered.push(visible.slice(visible.indexOf('Pan · Completed')));
  assert.equal(f.ui.entries.find(e=>e.role==='Pan')?.text,source);
  f.ui.key(undefined,{name:'y',ctrl:true});
  const file=(f.ui as unknown as {lastCopyFile:string}).lastCopyFile;
  t.after(()=>rm(dirname(file),{recursive:true,force:true}));
  const copied=await readFile(file,'utf8');
  assert.ok(copied.includes(source));assert.ok(!copied.includes('\x1b'));
  assert.equal(f.requests(),0);
 }
 assert.equal(rendered[0],rendered[1]);
});
