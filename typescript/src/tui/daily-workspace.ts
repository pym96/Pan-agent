import { TurnRouting, privateInput } from '../runtime/turn-routing.ts';
import { imageDraft, type ImageInput } from '../input/image.ts';
import { ImageReview, imageHelp, imageLimits } from './image-review.ts';
import { hostWarning, modeDetails, modeHelp } from './session-mode.ts';
import { homedir } from 'node:os';
import { SkillReview } from './skill-review.ts';
import { repositoryQuestion, requestsBrowser, skillRequests } from '../runtime/repository-overview.ts';
import { copyOutput } from './copy-output.ts';
import { credentialGuidance } from './credential-guidance.ts';
import { markdownRows, paintMarkdown, type StyledCell } from './markdown.ts';
import { StringDecoder } from 'node:string_decoder';
import type { ReadStream, WriteStream } from 'node:tty';
import { readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { captureAttachment, discoverAttachmentPaths, validateAttachmentLimit } from '../input/attachments.ts';
import { prepareAttachedTask, decodeTaskInput, type AttachmentSnapshot } from '../input/task-envelope.ts';
import type { SessionObservation, TaskRunResult } from '../runtime/session.ts';
import type { SessionProgress } from '../runtime/agent-kernel.ts';
import type { TuiOptions } from './tui.ts';
import { terminalText, attachWorkspace, skillDetails } from './presentation.ts';
import { DailyEditor, clip, wrap, graphemes, width } from './daily-editor.ts';
import { FramedInput } from './framed-input.ts';
import { ToolActivity } from './tool-activity.ts';
import type { InputKey } from './terminal-input.ts';
import type { ApprovalRequest, ApprovalDecision, ApprovalChoice } from '../runtime/authorization.ts';

const minimumColumns=40;
const turnHelp=[
 'Busy Enter sends plain text. Pan chooses Steer or Follow-up using timing cues, then may ask your provider (extra cost).',
 'Uncertain timing or classification failure defaults to Steer. Private topics can require an explicit choice.',
 'Ctrl-B shows pending items. Use Left/Right then Ctrl-T or Ctrl-F to change timing before Pan acts on the message.',
 'While routing, new tools wait. Ctrl-T or Ctrl-F decides the pending item. Ctrl-G dismisses it and resumes work. New typing stays separate.',
 'Up to 4 extra calls per task, within its model budget. Each sends the input, current task excerpt and phase, with a 5s timeout. Never enter secrets.',
 'Busy: Ctrl-T steers this task at its next model call. Work already running may finish. Unstarted calls are skipped.',
 'Ctrl-F queues a follow-up task after successful archive sealing. Each task uses normal checks and may incur provider charges.',
 'Plain text only. Up to 8 items, 8 KiB each. Use idle Enter for commands, restricted tasks, attachments and review.',
 'Ctrl-B or :queue shows the queue. In that view Ctrl-B restores the first held item to an empty idle draft. Check :details before retrying. Exit discards the queue.'
];
type Queued={kind:'steer'|'follow-up';text:string;locked?:boolean;fallback?:string};
type Held={kind:string;text:string;reason:string};
function ordinaryText(text:string,mode:TuiOptions["mode"]):boolean {
 return !/^(?:[:]|PAN_AGENT_ATTACHED_TASK_)/.test(text.trimStart()) &&
  !imageDraft(text)&&!skillRequests(text).length&&!repositoryQuestion(text)&&
  !(mode==="full-access"&&requestsBrowser(text));
}

type Focus='composer'|'attachments'|'transcript';
type Entry={role:'You'|'Pan'|'Tool'|'Notice';text:string;status:string;bindings?:string[]};
type FrameRow={text:string;kind?:string;painted?:boolean};
type Overlay={title:string;lines:string[];offset:number;focus:Focus;assistantText?:string;copyLines?:()=>readonly string[];
 answerLayout?:{source:string;columns:number;rows:string[]}};
type Picker={editor:DailyEditor;names:readonly string[];index:number;loading:boolean;capturing:boolean;abort:AbortController};
// A terminal can split a joined emoji or assign cells to a mark that the
// editor considers zero-width. Reserve up to two cells per non-ASCII point
// for removable rows. This is a capacity bound, never a cursor coordinate.
function physicalWidth(text:string):number {
 let cells=0;
 for(const point of text)cells+=point.charCodeAt(0)<128?1:2;
 return cells;
}

function fitLine(text:string,columns:number):string {
 let line='',used=0;
 for(const g of graphemes(text)){
  used+=physicalWidth(g);
  if(used>columns)break;
  line+=g;
 }
 return line;
}

// Clip around the caret, keeping the next editable cluster in view. Reuse
// the previous visual row for word context only when the current row fits.
function draftWindow(view:ReturnType<DailyEditor['visual']>,budget:number):{left:string;right:string} {
 // At an exact right edge the editor exposes a trailing empty row.
 // In the one-line composer keep the end of that draft on screen.
 const trailing=view.row>0&&view.row===view.lines.length-1&&view.lines[view.row]==='';
 const row=trailing?view.row-1:view.row;
 const current=graphemes(view.lines[row]??'');
 let caret=trailing?current.length:0,col=0;
 while(caret<current.length&&col<view.col)col+=width(current[caret++]!);
 // An oversized cluster remains intact in the source and in Ctrl-Y.
 for(let i=0;i<current.length;i++)if(physicalWidth(current[i]!)>budget)current[i]='…';
 let start=caret,used=physicalWidth(current[caret]??'');
 while(start>0){
  const size=physicalWidth(current[start-1]!);
  if(used+size>budget)break;
  start--;used+=size;
 }
 let left=current.slice(start,caret).join('');
 const previous=view.lines[row-1];
 const right=fitLine(current.slice(caret).join(''),budget-physicalWidth(left));
 if(previous&&current.length&&!start){
  const prefix=graphemes(previous);
  let available=budget-physicalWidth(left+right),begin=prefix.length;
  for(let i=prefix.length-1;i>=0&&available>=0;i--){
   if(prefix[i]===' ')begin=i+1;
   available-=physicalWidth(prefix[i]!);
  }
  left=prefix.slice(begin).join('')+left;
 }
 return {left,right};
}

// Insert display breaks only when a space precedes a word that fits on a
// fresh row. Opaque tokens and code still wrap and reflow in the terminal.
function proseRows(cells:StyledCell[],columns:number,preview=false):StyledCell[][] {
 const rows:StyledCell[][]=[];
 let row:StyledCell[]=[],used=2;
 const flush=()=>{rows.push(row);row=[];used=2;};
 const size=preview?physicalWidth:width;
 // Keep a short request after a long leading URL together on its own line.
 const leadingUrl=cells.slice(0,8).map(c=>c.text).join('').match(/^https?:\/\//i);
 const urlBreak=leadingUrl&&cells.reduce((n,c)=>n+size(c.text),2)>columns
  ?cells.findIndex(c=>c.text===' '):-1;
 for(let i=0;i<cells.length;i++){
  const cell=cells[i]!;
  if(cell.text===' '&&cell.style!=='code'&&row.length){
   let word=0;
   for(let j=i+1;j<cells.length&&cells[j]!.text!==' '&&word<=columns;j++)word+=size(cells[j]!.text);
   if(i===urlBreak||(word&&word<=columns-2&&used+1+word>columns)){flush();continue;}
  }
  const span=size(cell.text);
  if(preview&&span>columns-2){
   if(row.length)flush();
   row.push({text:'…'});used++;continue;
  }
  if(used+span>columns){
   if(preview)flush();
   else used=0;
  }
  row.push(cell);used+=span;
 }
 if(row.length||!rows.length)flush();
 return rows;
}

// Bound both work and output per refresh. Dropping the first cluster of a
// truncated prefix avoids starting on a partial surrogate or combining mark.
function previewRows(source:string,limit:number,columns:number):string[] {
 if(/[\ud800-\udbff]$/.test(source))source=source.slice(0,-1);
 const suffix=source.length<=1024?source:graphemes(source.slice(-1024)).slice(1).join('');
 const lines=suffix.replace(/\n+$/,'').split('\n').slice(-limit);
 const rows=lines.flatMap(line=>{
  const cells=graphemes(terminalText(line)).map(text=>({text}));
  return proseRows(cells,columns-1,true).map(row=>'│ '+row.map(c=>c.text).join(''));
 });
 return rows.slice(-limit);
}

// On shrink, xterm reflows history but leaves the cursor's active line
// to the application. Keep the first wide row through the draft joined by
// native soft wraps so the removable area keeps its physical row count.
// CHA puts a blank in the reserved last cell. The next printable glyph
// triggers wrapping, including on the empty spacer before the draft.
function previewFrame(rows:string[],columns:number):string {
 let continuation=false;
 return rows.map((row,index)=>{
  // The gap and styled heading always fit the minimum supported width.
  if(index>=2&&physicalWidth(row)>=minimumColumns)continuation=true;
  if(!continuation)return row+'\r\n';
  return (row||' ')+'\x1b['+columns+'G ';
 }).join('');
}

/** TTY-only projection. Session, capture authority and archive implementation remain external. */
export class DailyWorkspace {
 readonly editor=new DailyEditor();
 phase:'idle'|'running'|'cancelling'|'command'|'closed'='idle';
 focus:Focus='composer'; selected:AttachmentSnapshot[]=[]; chip=0;
 entries:Entry[]=[]; picker?:Picker; overlay?:Overlay;
 safePaste=false; notice='Ready · Operations requiring permission ask before execution';
 approval?:{request:ApprovalRequest;choice:number;choices:ApprovalChoice[];settle:(choice:ApprovalChoice)=>void};
 toolCursor=0;
 private readonly activities=new Map<Entry,ToolActivity>();
 private activityEntry?:Entry;
 private task='';
 // One submission order, even if an item changes timing. Selection is
 // bound to the item itself, never a mutable index or possibly repeated text.
 private queue:Queued[]=[];
 private queueChoice?:Queued;
 private get steers(){return this.queue.filter(item=>item.kind==='steer');}
 private get follows(){return this.queue.filter(item=>item.kind==='follow-up');}
 private reserveSteers():void {for(const item of this.steers)item.locked=true;}
 private held:Held[]=[];
 private following=false;
 private interactive=false;
 private turnError='';
 private routing?:TurnRouting;
 private routePhase:'model'|'tool'='model';
 private toolFault=false;
 private queueView?:Overlay;
 private imageReview?:ImageReview;
 private skillReview?:SkillReview;
 private activityView?:ToolActivity;
 private copyReceipt?:{lines:string[];offset:number};
 private lastCopyFile?:string;
 readonly history:string[]=[];historyIndex?:number;private stash?:{text:string;caret:number;selected:AttachmentSnapshot[];chip:number};
 runId='none';
 private committed=0;
 private modal=false;
 private active?:Entry;private closing=false;private liveTail='';
 private previewHeight=0;
 private refresh?:NodeJS.Immediate;
 private readonly input:ReadStream;private readonly output:WriteStream;
 private pasteFrame=false;
 private barrier=false;private readonly raw:boolean;
 private replaying=false;
 private done!:()=>void;readonly closed=new Promise<void>(resolve=>{this.done=resolve;});
 private readonly limit:number;private readonly color:boolean;
 private readonly options:TuiOptions;
 private readonly decoder=new StringDecoder("utf8");
 constructor(options:TuiOptions) {
  this.options=options;
  this.input=(options.input??process.stdin) as ReadStream;this.output=(options.output??process.stdout) as WriteStream;this.raw=this.input.isRaw===true;
  this.limit=validateAttachmentLimit(options.maxAttachmentBytes);this.color=process.env.NO_COLOR===undefined && process.env.TERM!=='dumb';
  options.presentation!.attach(line=>{if(this.replaying)return;if(this.overlay)this.overlay.lines.push(line);else this.notice=line;this.draw();});
  attachWorkspace(options.presentation!,{observe:e=>this.observe(e),progress:e=>this.progress(e),settle:r=>this.settle(r)});
  options.session.setApprovalChannel?.((request,signal)=>this.requestApproval(request,signal));
 }
 private async requestApproval(request:ApprovalRequest,signal:AbortSignal):Promise<ApprovalDecision>{
  // A running tool may reach its consent prompt after Enter. Never let
  // pending decision keys act on a consent prompt or the reverse.
  while(this.routing?.barrier)await this.routing.barrier;
  if(this.steers.length){this.reserveSteers();return {requestId:request.requestId,decision:'deny'};}
  if(this.closing||this.phase==='cancelling'||signal.aborted)return Promise.resolve({requestId:request.requestId,decision:'deny'});
  this.copyReceipt=undefined;const previous=this.overlay,focus=this.focus;
  const choices:ApprovalChoice[]=this.options.mode!=='strict'&&request.tool==='bash'&&request.reason!=='sandbox_fixed_container'&&request.reason!=='host_fallback_operation'?['deny','allow-once','trust-shell']:['deny','allow-once'];
  this.overlay={title:'Approval required',lines:['Choices: Deny / Allow once',...(choices.includes('trust-shell')?['Or: Trust shell for this session']:[]),`Tool: ${terminalText(request.tool)}`,`Workspace: ${terminalText(request.workspace)}`,`Reason: ${request.reason}`,'Operation / target (scroll to inspect all):',terminalText(request.target),...request.metadata,`Request: ${request.requestId}`,...(request.tool==='bash'&&request.reason==='shell_host_authority'?['Shell has host-user file/process/network authority, including protected and outside-workspace resources. Session trust applies ONLY to Shell; :trust off revokes it.']:[]),'End of operation details'],offset:0,focus};
  if(request.tool==='open_url'||request.tool==='web_fetch'){
   this.overlay={title:request.tool==='open_url'?'open_url · Host browser outside sandbox':'web_fetch · Public HTTP(S) GET',
    lines:[terminalText(request.target),...request.metadata],offset:0,focus};
  }
  return new Promise(resolve=>{
   let settled=false;
   const settle=(decision:ApprovalChoice)=>{if(settled)return;settled=true;signal.removeEventListener('abort',abort);this.approval=undefined;this.overlay=previous;this.focus=focus;this.barrier=true;resolve({requestId:request.requestId,decision});this.draw();};
   const abort=()=>settle('deny');this.approval={request,choice:0,choices,settle};signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();this.draw();
  });
 }
 start():void {this.input.setRawMode(true);this.output.write('\x1b[?2004h\x1b[?25h\r'+this.header()+'\r\n'+this.intro().join('\r\n')+'\r\n');this.input.on('data',this.data);this.input.on('end',this.end);this.output.on('resize',this.resize);this.input.resume();this.draw();}
 dispose():void {this.clearRefresh();this.phase='closed';this.imageReview?.cancel();this.closeSkills();this.picker?.abort.abort();this.input.off('data',this.data);this.input.off('end',this.end);this.output.off('resize',this.resize);this.input.setRawMode(this.raw);this.input.pause();this.output.write(this.primaryLine()+this.commitTranscript()+'\x1b[0m\x1b[?2004l\x1b[?25h');if(this.lastCopyFile)this.output.write(`Last copied text file: ${terminalText(this.lastCopyFile)}\n`);this.output.write(`Pan closed · Run ${terminalText(this.runId)} · Archives ${terminalText(this.options.archiveStore?.root??'not configured')}\n`);}
 private readonly resize=()=>{
  this.imageReview?.resize();
  if(this.approval&&this.overlay){
   this.approval.choice=0;
   this.overlay.offset=0;
  }
  this.draw();
 };
 exitCode = 0;
 readonly interruptAndExit = () => {
  this.exitCode = 130;
  this.end();
 };
 private readonly end=()=>{
  this.closing=true;
  if(this.options.executionMode==='trusted-local')this.options.session.stopAcceptingTasks();
  if(this.phase==='running'||this.phase==='cancelling')this.cancel();else this.finish();
 };
 private finish():void {this.phase='closed';this.imageReview?.cancel();this.closeSkills();this.picker?.abort.abort();this.done();}
 private readonly parser=new FramedInput(event=>{
  if(this.imageReview&&event.type!=='key')return;
  if(event.type==='key')this.key(event.text,event.key);
  else if(event.type==='paste-start'){if(!this.approval&&!this.copyReceipt){this.closeSkills();this.closePicker(false);this.overlay=undefined;}}
  else {this.pasteFrame=true;if(this.approval||this.copyReceipt)return;this.editor.insert(event.text);this.focus='composer';this.notice='Pasted draft · Not submitted';this.draw();}
 });
 get inputState(){return this.parser.state;}
 private readonly data=(data:Buffer|string):void=>{
  this.pasteFrame=false;this.barrier=false;const before=this.inputState;this.parser.feed(typeof data==='string'?data:this.decoder.write(data));const after=this.inputState;this.pasteFrame=false;
  if(before.pending!==after.pending||(before.mode==='paste')!==(after.mode==='paste'))this.draw();
 };
 private restoreHistory():void {
  if(this.stash){this.editor.text=this.stash.text;this.editor.caret=this.stash.caret;this.selected=this.stash.selected;this.chip=this.stash.chip;}
  this.stash=undefined;this.historyIndex=undefined;this.notice='Not submitted · draft restored';
 }
 private recall(delta:number):void {
  if(!this.history.length)return;
  if(this.historyIndex===undefined){if(delta>0)return;this.stash={text:this.editor.text,caret:this.editor.caret,selected:this.selected,chip:this.chip};this.historyIndex=this.history.length;}
  const next=Math.max(0,this.historyIndex+delta);if(next>=this.history.length){this.restoreHistory();return;}
  this.historyIndex=next;this.editor.text=this.history[next]!;this.editor.caret=delta<0?0:this.editor.text.length;this.selected=[];this.chip=0;this.notice='History draft — not submitted';
 }
 private supported():boolean{return (this.output.columns??80)>=minimumColumns&&(this.output.rows??24)>=12;}
 private cancel():void {
  if(this.phase!=='running')return;
  this.phase='cancelling';
  this.turnError='';
  this.options.session.cancel();
  this.approval?.settle('deny');
  this.closePicker(false);
  this.overlay=undefined;
  this.notice='Cancelling · Ctrl-C to exit';
  this.draw();
 }
 private cycle(reverse=false):void {const choices:Focus[]=['composer',...(this.selected.length?['attachments' as const]:[]),...(this.entries.length?['transcript' as const]:[])];const i=choices.indexOf(this.focus);this.focus=choices[(i+(reverse?-1:1)+choices.length)%choices.length]!;this.draw();}
 private activityOverlay():void {const entry=this.entries.filter(e=>this.activities.has(e))[this.toolCursor];const a=entry&&this.activities.get(entry);if(!a)return;this.activityView=a;this.overlay={title:'Tool activity · view only',lines:a.lines,copyLines:()=>a.copyLines,offset:0,focus:this.focus};this.draw();}
 private updateActivity():void {const entry=this.activityEntry,a=entry&&this.activities.get(entry);if(!a||!entry)return;entry.text=a.summary;if(this.overlay?.title==='Tool activity · view only'&&this.activityView===a)this.overlay.lines=a.lines;}
 private matches():readonly string[]{return this.picker?.names.filter(n=>n.includes(this.picker!.editor.text))??[];}
 private openPicker():void {const p:Picker={editor:new DailyEditor(),names:[],index:0,loading:true,capturing:false,abort:new AbortController()};this.picker=p;this.draw();void discoverAttachmentPaths(this.options.workspace).then(names=>{if(this.picker!==p)return;p.names=names;p.loading=false;this.draw();},()=>{if(this.picker!==p)return;this.picker=undefined;this.notice='Attachment discovery failed · draft retained';this.draw();});}
 private closePicker(literal:boolean):void {const p=this.picker;if(!p)return;this.picker=undefined;p.abort.abort();if(literal)this.editor.insert('@'+p.editor.text);this.notice='Not submitted · picker closed';this.draw();}
 private select():void {const p=this.picker;if(!p||p.loading||p.capturing)return;const path=this.matches()[p.index];if(path===undefined)return;this.barrier=true;if(this.selected.some(s=>s.path===path)){this.closePicker(false);this.notice='Already selected · Not submitted';return;}
  p.capturing=true;this.draw();void captureAttachment(this.options.workspace,path,this.limit-this.selected.reduce((n,s)=>n+s.bytes,0),p.abort.signal).then(snapshot=>{if(this.picker!==p)return;this.selected.push(snapshot);this.picker=undefined;this.focus='composer';this.notice='Attached · Not submitted · Enter Send';this.draw();},()=>{if(this.picker!==p)return;this.picker=undefined;this.notice='Attachment capture denied · draft retained';this.draw();});
 }
 private preview():void {const item=this.selected[this.chip]??this.selected.at(-1);if(!item){this.notice='No attachments selected';this.draw();return;}this.overlay={title:'Snapshot preview · Not submitted',lines:[terminalText(item.path),`${item.bytes} bytes`,`SHA-256 ${item.sha256}`,'Send includes this snapshot as user data and stores it in the Run Archive.',...item.text.split('\n').map(s=>'│ '+terminalText(s))],copyLines:()=>[item.path,`${item.bytes} bytes`,'SHA-256 '+item.sha256,item.text],offset:0,focus:this.focus};this.draw();}
 private remove():void {this.selected.splice(this.chip,1);this.chip=Math.min(this.chip,Math.max(0,this.selected.length-1));if(!this.selected.length)this.focus='composer';this.notice='Not submitted · attachment removed';this.draw();}
 private intro():string[] {return ['Write a task. Ctrl-Y copies output; :help lists commands. Ctrl-K searches skill names. @ opens files; Tab attaches; Enter sends.','Provider: '+terminalText(this.options.provider),'Workspace: '+terminalText(this.options.workspace),this.options.executionMode?.startsWith('native-')?`NATIVE ${this.options.executionMode.startsWith('native-linux')?'LINUX':'MACOS'} SANDBOX · shared workspace · ${this.options.executionMode.endsWith('offline')?'offline':'bounded HTTP(S) GET'} · retrieval disabled`:this.options.executionMode==='sandbox'?'DOCKER SANDBOX · offline container · retrieval disabled':'Host-user tools; Ctrl-D revokes this host session and exits.',this.options.executionMode?.startsWith('native-')?'Each task verifies its backend before the model runs. Sensitive/outside files are denied.':this.options.mode==='full-access'?hostWarning:'Protected/outside/uncertain files and Shell ask before execution.',...(this.options.reportNotice?[this.options.reportNotice]:[])];}
 private copyView():void {
  let lines:string[];
  if(this.overlay){
   const view=this.overlay;
   lines=[view.title,...(view.copyLines?.()??view.lines)];
   if(view.assistantText!==undefined)lines.push(view.assistantText);
  }else if(this.picker){
   lines=['File picker',...this.matches()];
  }else{
   lines=this.entries.map(entry=>{
    const activity=this.activities.get(entry);
    const content=activity?[entry.text,...activity.copyLines].join('\n'):[entry.text,...(entry.bindings??[])].join('\n');
    return [entry.role+(entry.status?' · '+entry.status:''),content].join('\n');
   });
   if(!lines.length)lines=this.intro();
   lines.push(this.notice);
  }
  const receipt=copyOutput(lines.join(this.overlay||this.picker?'\n':'\n\n'),control=>this.output.write(control));
  if(receipt.file)this.lastCopyFile=receipt.file;
  this.copyReceipt={lines:receipt.lines.map(terminalText),offset:0};
  this.draw();
 }
 key(text:string|undefined,key:InputKey={}):void {
  if(this.closing||this.phase==='closed')return;
  const enter=key.name==='return'||key.name==='enter';
  if((enter||key.name==='tab')&&this.barrier)return;
  if(enter&&this.pasteFrame&&this.phase==='running')return;
  if(key.ctrl&&key.name==='d'){this.end();return;}
  if(key.ctrl&&key.name==='c'){
   if(this.phase==='running'){this.cancel();return;}
   this.interruptAndExit();return;
  }
  const turnKey=key.ctrl&&['b','t','f'].includes(key.name??'');
  if(turnKey&&(this.pasteFrame||this.barrier||this.approval||this.picker||this.copyReceipt||this.imageReview||this.skillReview||this.safePaste))return;
  if(turnKey&&key.name==='b'&&this.supported()&&(!this.overlay||this.overlay===this.queueView)){
   if(this.overlay)this.restoreQueued();
   else this.showQueue();
   return;
  }
  if(this.imageReview){
   if((!this.supported()||this.barrier)&&!(key.ctrl&&key.name==='g'))return;
   this.barrier=true;
   this.imageReview.key(key,enter);
   return;
  }
  if(this.skillReview){
   if(!this.supported()&&!(key.ctrl&&key.name==='g'))return;
   if(this.barrier&&!(key.ctrl&&key.name==='g'))return;
   if(enter||key.name==='tab'||key.ctrl&&['p','n','g'].includes(key.name!))this.barrier=true;
   this.skillReview.key(text,key,enter);
   return;
  }
  if(this.copyReceipt){
   if(enter||key.ctrl&&key.name==='g'){this.copyReceipt=undefined;this.barrier=true;}
   else if(key.name==='up'||key.name==='pageup')this.copyReceipt.offset=Math.max(0,this.copyReceipt.offset-1);
   else if(key.name==='down'||key.name==='pagedown')this.copyReceipt.offset++;
   this.draw();return;
  }
  if(key.ctrl&&key.name==='y'){this.copyView();return;}
  if(this.approval){const p=this.approval;
   if(key.ctrl&&key.name==='g'){p.settle('deny');return;}
   if(!this.supported())return;
   const link=this.linkPage();
   if(link&&link.pages>1){
    if(key.name==='pagedown'||key.name==='pageup'){
     this.overlay!.offset=Math.max(0,Math.min(link.pages-1,link.page+(key.name==='pagedown'?1:-1)));
     p.choice=0;this.draw();return;
    }
    if(link.page<link.pages-1&&(key.name==='right'||key.name==='down'))return;
   }
   if(enter){p.settle(p.choices[p.choice]!);return;}
   if(key.name==='up'||key.name==='left')p.choice=Math.max(0,p.choice-1);
   else if(key.name==='down'||key.name==='right')p.choice=Math.min(p.choices.length-1,p.choice+1);
   else if(this.overlay&&(key.name==='pageup'||key.name==='pagedown'))this.overlay.offset=Math.max(0,this.overlay.offset+(key.name==='pageup'?-5:5));
   this.draw();return;
  }
  if(this.routing?.pending&&this.overlay&&this.overlay===this.queueView&&turnKey&&this.supported()){
   this.overlay=this.queueView=undefined;
   this.barrier=true;
   this.routing.choose(key.name==='t'?'steer':'follow_up');
   return;
  }
  if(this.overlay&&this.overlay===this.queueView&&this.supported()&&!this.routing?.pending&&
    (turnKey||key.name==='left'||key.name==='right')){
   this.adjustQueue(key.name!);
   return;
  }
  if(this.routing?.pending&&!this.overlay&&!this.picker){
   if(!this.supported()||this.pasteFrame||this.barrier)return;
   if(key.ctrl&&['t','f','g'].includes(key.name??'')){
    this.barrier=true;
    this.routing.choose(key.name==='t'?'steer':key.name==='f'?'follow_up':'dismiss');
    return;
   }
   // Keep the submitted item immutable. Typing and paste edit the next draft.
   if(enter||key.name==='tab'||key.ctrl&&['v','p'].includes(key.name??''))return;
  }
  if(key.ctrl&&key.name==='v'&&!this.picker&&!this.overlay){this.safePaste=!this.safePaste;this.focus='composer';this.draw();return;}
  if(this.overlay){if(enter||key.ctrl&&key.name==='g'){this.focus=this.overlay.focus;this.overlay=undefined;this.barrier=true;}else if(key.name==='up'||key.name==='pageup')this.overlay.offset=Math.max(0,this.overlay.offset-(key.name==='up'?1:5));else if(key.name==='down'||key.name==='pagedown')this.overlay.offset+=key.name==='down'?1:5;this.draw();return;}
  if(key.ctrl&&key.name==='k'&&this.phase==='idle'&&!this.safePaste&&this.supported()){
   this.closePicker(false);this.openSkills([]);return;
  }
  if(this.picker){const p=this.picker;if(key.ctrl&&key.name==='g'){this.closePicker(true);return;}if(enter){this.notice='Tab Attach · Ctrl-G Back';this.draw();return;}if(p.capturing)return;if(key.name==='tab'&&!key.shift){this.select();return;}
   if(key.name==='up'||key.name==='tab'&&key.shift)p.index=Math.max(0,p.index-1);else if(key.name==='down')p.index=Math.min(Math.max(0,this.matches().length-1),p.index+1);else if(key.name==='left')p.editor.move(-1);else if(key.name==='right')p.editor.move(1);else if(key.name==='backspace'){p.editor.backspace();p.index=0;}else if(this.printable(text,key)){p.editor.insert(text!);p.index=0;}this.draw();return;}
  if(key.ctrl&&key.name==='g'){if(this.historyIndex!==undefined)this.restoreHistory();this.focus='composer';this.safePaste=false;this.draw();return;}
  if(key.name==='tab'){this.cycle(key.shift);return;}
  if(key.ctrl&&key.name==='p'){this.preview();return;}if(key.ctrl&&key.name==='r'){if(this.selected.length){this.chip=this.selected.length-1;this.remove();}return;}
  if(this.focus!=='composer'){
   if(enter){if(this.focus==='attachments')this.preview();else if(this.entries.some(e=>this.activities.has(e)))this.activityOverlay();else void this.command(':details');this.barrier=true;}
   else if(key.name==='backspace'&&this.focus==='attachments')this.remove();
   else if(key.name==='up'||key.name==='down'){
    const delta=key.name==='up'?-1:1;
    if(this.focus==='attachments')this.chip=Math.max(0,Math.min(this.selected.length-1,this.chip+delta));
    else {const tools=this.entries.filter(e=>e.role==='Tool');this.toolCursor=Math.max(0,Math.min(tools.length-1,this.toolCursor+delta));}
   }
   this.draw();return;
  }
  if(turnKey){this.enqueue(key.name==='t');return;}
  this.turnError='';
  if(enter){if(key.meta||this.safePaste){this.editor.insert('\n');this.draw();return;}this.send();return;}
  if(text==='@'&&!this.routing?.pending&&!this.safePaste&&!key.meta&&!key.ctrl&&/(?:^|\s)$/.test(this.editor.text.slice(0,this.editor.caret))){this.openPicker();return;}
  if(key.name==='left')this.editor.move(-1);else if(key.name==='right')this.editor.move(1);else if(key.name==='up'||key.name==='down'){const delta=key.name==='up'?-1:1;if(!this.editor.vertical(delta,Math.max(1,(this.output.columns??80)-3)))this.recall(delta);}else if(key.name==='backspace')this.editor.backspace();else if(key.ctrl&&key.name==='u')this.editor.clear();else if(key.name==='home'||key.ctrl&&key.name==='a')this.editor.caret=0;else if(key.name==='end'||key.ctrl&&key.name==='e')this.editor.caret=this.editor.text.length;else if(this.printable(text,key))this.editor.insert(text!);this.draw();
 }
 private printable(text:string|undefined,key:InputKey):boolean{return !!text&&!key.ctrl&&!key.meta&&!/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)&&(!key.name||key.name==='space'||Array.from(key.name).length===1);}
 private closeSkills():void {
  this.skillReview?.cancel();
  this.skillReview=undefined;
 }
 private openSkills(requests:string[]):void {
  const prompt=this.editor.text;
  this.focus='composer';
  this.barrier=true;
  this.skillReview=new SkillReview({
   workspace:this.options.workspace,policy:this.options.skillPolicy??{home:homedir()},
   prompt,requests,attachments:this.selected,limit:this.limit,
   draw:()=>this.draw(),
   close:()=>{this.closeSkills();this.draw();},
   insert:name=>{
    this.closeSkills();
    this.editor.insert(' @skill:'+name+' ');
    this.draw();
   },
   submit:task=>{
    this.closeSkills();
    if(this.phase==='idle'&&this.supported()&&this.editor.text===prompt)this.dispatch(task);
    else this.draw();
   },
  });
  void this.skillReview.start();
 }
 private get editable():Queued[] {
  return this.phase==='running'&&this.routing?.active&&!this.routing.pending?this.queue.filter(item=>!item.locked):[];
 }
 private adjustQueue(key:string):void {
  const items=this.editable;
  const index=this.queueChoice?items.indexOf(this.queueChoice):-1;
  this.barrier=true;
  this.queueView!.offset=0;
  if(key==='left'||key==='right'){
   this.queueChoice=index<0?items.at(-1):items[(index+(key==='left'?-1:1)+items.length)%items.length];
  }else if(index>=0){
   const item=items[index]!;
   item.kind=key==='t'?'steer':'follow-up';
   item.fallback=undefined;
   this.focus=this.queueView!.focus;
   this.overlay=this.queueView=undefined;
  }
  this.draw();
 }
 private queueLines():string[] {
  const items=[
   ...(this.routing?.pending?[this.routing.reason+' · '+terminalText(this.routing.pending)]:[]),
   ...this.held.map(item=>'Held '+item.kind+' ('+item.reason+') · '+terminalText(item.text)),
   ...this.queue.map(item=>(item.locked?'In use':'Pending')+' '+item.kind+' · '+terminalText(item.text))
  ];
  const editable=this.editable;
  if(editable.length){
   const index=this.queueChoice?editable.indexOf(this.queueChoice):-1;
   const chosen=editable[index];
   if(chosen)items.unshift('Left/Right · Ctrl-T Steer Ctrl-F Next',
    '> '+(index+1)+'/'+editable.length+' '+chosen.kind+' · '+terminalText(chosen.text));
   else items.unshift('Left/Right to select a pending item');
  }
  return [...(items.length?items:['Empty']),...(this.routing?.accounting?[this.routing.accounting]:[]),...turnHelp];
 }
 private showQueue():void {
  this.barrier=true;
  this.queueChoice=this.editable.at(-1);
  this.overlay=this.queueView={title:'Task queue · Ctrl-G close',lines:this.queueLines(),offset:0,focus:this.focus};
  this.draw();
 }
 private restoreQueued():void {
  this.barrier=true;
  if(this.phase!=='idle'||!this.held.length||this.editor.text||this.selected.length||this.historyIndex!==undefined){
   this.queueView!.offset=0;
   this.queueView!.title=this.held.length?'Restore needs empty idle draft':'No held items · Ctrl-G close';
  }else{
   this.editor.insert(this.held.shift()!.text);
   this.focus='composer';
   this.overlay=this.queueView=undefined;
   this.notice='Restored · Not submitted';
   this.turnError='';
  }
  this.draw();
 }
 private get queueFull():boolean {
  return this.held.length+this.queue.length>=8;
 }
 private enqueue(steer?:boolean):void {
  const text=this.editor.text;
  if(!this.supported())return;
  if(this.phase!=='running')this.turnError='Idle: Enter sends a task';
  else if(!this.interactive)this.turnError='Unavailable here: use idle Enter';
  else if(steer===undefined&&!this.routing?.active)this.turnError='Wait for task admission';
  else if(!text.trim())this.turnError='Write a plain text draft';
  else if(Buffer.byteLength(text)>8192)this.turnError='Over 8 KiB: shorten or use idle Enter';
  else if(this.selected.length||!ordinaryText(text,this.options.mode)||/(?:^|\s)@\S/.test(text))this.turnError='Review needed: use idle Enter';
  else if(privateInput(text))this.turnError='Check private text · draft retained';
  else if(!this.queueFull){
   this.editor.clear();
   if(this.historyIndex!==undefined)this.restoreHistory();
   this.turnError='';
   if(steer===undefined){this.routing!.submit(text,this.routePhase);return;}
   this.queue.push({kind:steer?'steer':'follow-up',text});
  }
  this.draw();
 }
 private routed(choice:'steer'|'follow_up'|'dismiss',text:string,fallback?:string):void {
  if(choice==='dismiss'){
   const restore=!this.editor.text&&!this.selected.length&&this.historyIndex===undefined;
   if(restore)this.editor.insert(text);
   else this.held.push({kind:'draft',text,reason:'dismissed'});
   this.turnError=restore?'Dismissed · draft restored':'Dismissed · Ctrl-B to recover';
  }else{
   this.queue.push({kind:choice==='steer'?'steer':'follow-up',text,fallback});
   this.turnError='';
  }
  this.draw();
 }
 private routeHint():string {
  if(this.phase!=='running'||!this.interactive)return '';
  if(this.routing?.pending)return fitLine('Paused | '+this.routing.reason+' | '+terminalText(this.routing.pending),39);
  const last=this.queue.at(-1);
  if(last?.fallback&&!last.locked)return 'Steer · '+last.fallback+' · Ctrl-B timing';
  return this.routing?.active?'Enter sends · may use paid model':'Starting task';
 }
 private queueHint():string {
  if(this.phase==='cancelling')return '';
  if(this.routing?.pending)return 'Ctrl-T Steer Ctrl-F Follow Ctrl-G Back';
  // Acknowledgment frees space without a keystroke, even during an active run.
  if(this.phase==='running'&&this.interactive&&this.queueFull&&this.editor.text)return 'Queue full: Ctrl-B to inspect';
  if(this.turnError)return this.turnError;
  const pending=this.follows.length-Number(this.following);
  const state=[];
  if(this.steers.length)state.push('Steer '+this.steers.length);
  if(pending)state.push('Follow '+pending);
  if(state.length)return 'Pending '+state.join(' / ')+'  Ctrl-B';
  if(this.phase==='running')return this.interactive?'Ctrl-T Steer  Ctrl-F Follow-up  Ctrl-B':'Single task: wait for idle Enter';
  return this.held.length?'Held '+this.held.length+' · Ctrl-B review and restore':'';
 }
 private send():void {
  if(!this.supported()){this.notice='Resize terminal · Not submitted';this.draw();return;}
  if(this.phase==='running'&&this.interactive){this.enqueue();return;}
  if(['running','cancelling','command'].includes(this.phase)){this.notice='Busy — draft retained';this.draw();return;}
  const text=this.editor.text;
  if(!text.trim()){this.notice='Write a task · Not submitted';this.draw();return;}
  this.barrier=true;
  const draft=imageDraft(text);
  if(draft){
   const close=()=>{this.imageReview?.cancel();this.imageReview=undefined;};
   this.imageReview=new ImageReview({
    draft, options:this.options, limit:this.limit, mixed:this.selected.length>0,
    draw:()=>this.draw(), close:()=>{close();this.draw();},
    submit:image=>{
     close();
     if(this.phase==='idle'&&this.supported()&&this.editor.text===text)this.dispatch(draft.prompt,image);
     else this.draw();
    }
   });
   this.draw();
   return;
  }
  // Pasted multiline colon text is a task on explicit send, never a command script.
  if(text.trim().startsWith(':')&&!text.includes('\n')){this.editor.clear();void this.command(text.trim());return;}
  const requests=skillRequests(text);
  if(requests.length){this.openSkills(requests);return;}
  let prepared:string;try{prepared=prepareAttachedTask(text,this.selected);}catch{this.notice='Task preparation denied · draft retained';this.draw();return;}
  this.dispatch(prepared);
 }
 private dispatch(prepared:string,image?:ImageInput,following?:Queued):void {
  const before={text:this.editor.text,caret:this.editor.caret,selected:this.selected,chip:this.chip},admitted=this.history.length;
  this.queueChoice=undefined;
  this.following=!!following;
  this.interactive=!!this.options.session.interactiveTurns&&!image&&!this.options.fallback?.status&&ordinaryText(prepared,this.options.mode);
  this.routePhase='model';
  this.routing=this.interactive?new TurnRouting((choice,text,fallback)=>this.routed(choice,text,fallback),()=>this.draw()):undefined;
  this.toolFault=false;
  this.turnError='';
  if(!following){
   this.editor.clear();this.selected=[];this.chip=0;
   if(this.historyIndex!==undefined)this.restoreHistory();
  }
  this.phase='running';this.notice='Running · next draft is not submitted';this.draw();
  const workspace=this;
  const steering=this.interactive?{
   routing:this.routing,
   get pending(){return workspace.steers.map(item=>item.text);},
   reserve:()=>this.reserveSteers(),
   acknowledge:(count:number)=>{
    // Earlier follow-ups can become steers during an exchange. Only
    // the reserved steers belong to its acknowledgement.
    const sent=this.steers.filter(item=>item.locked).slice(0,count);
    this.queue=this.queue.filter(item=>!sent.includes(item));
   }
  }:undefined;
  let result:TaskRunResult|undefined;
  void this.options.session.runTask(prepared,image,steering).then(value=>{
   if(image&&value.status==='model_error')this.entries.push({role:'Notice',status:'Attachment request failed',
    text:image.kind==='png'?'Review the provider settings or reattach and choose Ctrl-O for local text recognition.':'Check the provider settings or ask with a short description.'});
   this.options.presentation!.settle(value);
   result=value;
  }).catch(error=>{
   if(!following&&this.history.length===admitted&&!this.editor.text&&!this.selected.length){
    this.editor.text=before.text;this.editor.caret=before.caret;this.selected=before.selected;this.chip=before.chip;
   }
   if(this.active){this.active.status='Partial response · local failure';this.active.text=error instanceof Error?error.message:String(error);this.active=undefined;}
   this.notice='Local error · inspect the diagnostic';
  }).finally(()=>{
   if(this.closing){this.finish();return;}
   const reason=this.phase==='cancelling'?'cancelled':!result?'local error':result.status!=='completed'?result.status:
    !result.archiveSealed?'unsealed':this.toolFault?'tool error':this.steers.length?'steer arrived too late':'';
   if(following&&result?.status==='completed'&&result.archiveSealed)this.queue=this.queue.filter(item=>item!==following);
   this.following=false;
   this.interactive=false;
   if(reason){
    for(const {text} of this.steers)this.held.push({kind:'steer',text,reason:result?.reason==='turn_limit'?'turn limit':reason});
    for(const {text} of this.follows)this.held.push({kind:'follow-up',text,reason});
    this.queue=[];
    this.turnError='';
   }else if(this.follows.length){
    const next=this.follows[0]!;
    next.locked=true;
    this.dispatch(next.text,undefined,next);
    return;
   }
   this.phase='idle';this.draw();
  });
 }
 private async command(text:string):Promise<void> {
  if(text===':queue'){this.showQueue();return;}
  if(text===':skills'){this.openSkills([]);return;}
  if(text===':copy'){this.copyView();return;}
  if(text===':exit'){this.end();return;}
  if(text===':preview'||text===':attachments'){this.preview();return;}
  const focus=this.focus;
  const view:Overlay={title:'View only · '+text.split(' ')[0],lines:[],offset:0,focus};
  this.overlay=view;
  try{
   if(text===':fallback'||text.startsWith(':fallback ')){
    const choice=text.slice(10);
    view.lines.push(this.options.fallback?.choose(choice)??'Fallback unavailable for this execution mode.');
   }
   else if(text===':trust off'){this.options.session.revokeShellTrust();view.lines.push(this.options.mode==='auto'||this.options.mode==='full-access'?'Launch mode unchanged. Exit to revoke automatic Shell access.':'Shell session trust revoked. Next command requires Allow once.');}
   else if(text===':details'){const lines=[...modeDetails(this.options),imageLimits(this.limit),this.options.provider==='kimi-code'?'Image review · vision or local OCR text · no tools':'Image review · local OCR text only on DeepSeek · no tools'];view.lines.push(...lines);view.copyLines=()=>lines;this.options.presentation!.details(line=>lines.push(line));if(focus==='transcript'){const tool=this.entries.filter(e=>e.role==='Tool')[this.toolCursor];if(tool)view.offset=Math.max(0,view.lines.findIndex(line=>line.includes(tool.text)));}}
   else if(text===':help')view.lines.push(...(this.options.mode?[modeHelp]:[]),'In native public mode, ask a question about a public document. The model can call web_fetch to read it.','Public GitHub overview: /repo https://github.com/OWNER/REPO (read-only).',...(this.options.mode==='adaptive'?['After native setup is unavailable: :fallback cancel / once / task; select a scope and submit a new task. Each host action needs approval.']:[]),'Idle Enter sends a nonblank draft.',...turnHelp,'Alt-Enter: newline. Ctrl-V: safe paste/edit mode; Ctrl-G exits it.','@ file picker; arrows choose; Tab attaches; Enter only hints; Ctrl-P preview; Ctrl-R remove.','Ctrl-K or :skills searches local skill names. In a skill comparison Enter opens snapshot review, Tab selects, Ctrl-N skips, Ctrl-G cancels. Send shares selected text with the model and archive.','Drag to select text. Ctrl-Y copies the full transcript or current view (including retained tool output). :copy also works from the composer.','Use the terminal scrollbar or wheel to read earlier conversation. Up/Down: prompt history at draft edges.','Compatibility: raw Esc reserves a frame prefix, never Back. Ctrl-G backs out; pending tails drain before raw typing resumes. Paste enters literal data.','Ctrl-C exits while idle, including pickers and views. During a task Ctrl-C cancels, then Ctrl-C exits. Ctrl-D exits even with pending input; :exit quits. :details / :runs / :replay ID are view only.',imageHelp);
   else if(text===':context')view.lines.push(`Context messages ${this.options.session.contextMessageCount}`);
   else if(text===':runs'){
    const store=this.options.archiveStore;
    if(!store)view.lines.push('Archives not configured');
    else{
     const entries=await readdir(join(store.root,'runs'),{withFileTypes:true});
     if(this.overlay!==view)return;
     view.lines.push('Archived records · view only');
     if(!entries.length)view.lines.push('No submitted run yet');
     for(const e of entries)if(e.isDirectory()&&/^[A-Za-z0-9_-]+$/.test(e.name))view.lines.push(terminalText(e.name));
    }
   }
   else if(text.startsWith(':replay ')){
    const id=text.slice(8).trim(),store=this.options.archiveStore;
    if(!store||!/^[A-Za-z0-9_-]+$/.test(id))throw Error();
    const dir=join(store.root,'runs',id);
    if(!(await lstat(dir)).isDirectory())throw Error();
    for(const f of ['manifest.json','events.jsonl'])if(!(await lstat(join(dir,f))).isFile())throw Error();
    const records=await store.readArchive(id);
    if(this.overlay!==view||this.closing)return;
    this.replaying=true;
    try{this.options.presentation!.replay(records,id);}finally{this.replaying=false;}
    const activity=ToolActivity.replay(records,id);
    const final=records.filter(e=>(e.type==='model.turn_settled'||e.type==='repository.overview')&&typeof e.text==='string').at(-1);
    const task=records.find(e=>e.type==='run.started')?.task;
    const status=records.find(e=>e.type==='run.terminal')?.status;
    const evidence=typeof task==='string'?activity.evidence(task,status):undefined;
    const bindings=typeof task==='string'?skillDetails(decodeTaskInput(task)):[];
    const header=['REPLAY · view only',activity.settledSummary,...(evidence?[evidence.text]:[]),...bindings];
    const partial=status==='model_error'||status==='incomplete'||status==='cancelled';
    const response=partial?'Partial response · '+status+' · :details':evidence?'Model response':'Final response';
    for(const record of records){
     if(record.type==='user.steered'&&Array.isArray(record.texts))
      for(const text of record.texts)if(typeof text==='string')header.push('Steer · '+terminalText(text));
     if(record.type==='tool.skipped'&&record.reason==='steered'&&typeof record.toolName==='string')
      header.push('Skipped for steer · '+terminalText(record.toolName));
    }
    view.lines=[...header,...activity.lines];
    view.copyLines=()=>[...header,...activity.copyLines,...(final?[response]:[])];
    if(final){view.lines.push(response);view.assistantText=String(final.text);}
   }
   else view.lines.push('Unknown command · no execution');
  }catch{view.lines.push('Archive unavailable · no execution');}
  if(this.overlay===view)this.draw();
 }
 private observe(event:SessionObservation):void {
  if(event.type==='run.started'){this.liveTail='';this.runId=event.runId;this.task=event.task;this.activityEntry=undefined;const decoded=decodeTaskInput(event.task);this.history.push(decoded?.prompt??event.task);this.entries.push({role:'You',text:decoded?.prompt??event.task,bindings:skillDetails(decoded),status:decoded?`${decoded.attachments.length} attached snapshot(s)`:this.following?'Follow-up':''});this.active={role:'Pan',text:'',status:event.taskKind==='repository_overview'?'Reading public repository':'Waiting for model'};this.entries.push(this.active);}
  if(event.type==='run.terminal')this.interactive=false;
  if(event.type==='tool.settled'&&event.isError&&!(event.outcome?.kind==='failure'&&event.outcome.code==='steered'))this.toolFault=true;
  if(event.type==='user.steered'&&this.active){
   for(const text of event.texts){
    this.history.push(text);
    this.entries.splice(this.entries.indexOf(this.active),0,{role:'You',text,status:'Steer sent'});
   }
  }
  if(event.type==='tool.skipped'&&this.active)
   this.entries.splice(this.entries.indexOf(this.active),0,{role:'Notice',text:event.toolName,status:'Skipped for steer'});
  if(event.type==='model.turn_started'&&this.active){
   this.routePhase='model';
   this.liveTail='';this.active.text='';this.active.status='Waiting for model';
  }
  if(event.type==='model.turn_settled'&&this.active){
   this.active.text=event.failure?'':event.text;
   this.liveTail=this.active.text.slice(-2048);
   this.active.status=event.failure?'Partial response':'Received · provisional';
   const hint=credentialGuidance(event.failure,this.options.provider,this.options.credentialSource);
   if(hint)this.entries.push({role:'Notice',status:'Configuration required',text:hint});
  }
  if(event.type==='tool.started'&&event.runId===this.runId){
   this.routePhase='tool';
   this.liveTail='';if(this.active)this.active.status='Tool activity';
   if(!this.activityEntry||this.activities.get(this.activityEntry)?.runId!==event.runId){const entry:Entry={role:'Tool',text:'',status:'Activity'};this.entries.push(entry);this.activityEntry=entry;this.activities.set(entry,new ToolActivity(event.runId));}this.activities.get(this.activityEntry)!.observe(event);this.updateActivity();}
  if(event.type==='tool.settled'&&this.activityEntry&&this.activities.get(this.activityEntry)?.runId===event.runId){this.activities.get(this.activityEntry)!.observe(event);this.updateActivity();}
  this.draw();
 }
 private clearRefresh():void {
  if(this.refresh)clearImmediate(this.refresh);
  this.refresh=undefined;
 }
 private progress(event:SessionProgress):void {
  if(!this.active||this.phase==='cancelling'||this.phase==='closed')return;
  const first=!this.liveTail;
  this.active.status='Responding · provisional';
  this.active.text+=event.text;
  this.liveTail=(this.liveTail+event.text.slice(-2048)).slice(-2048);
  // Paint first text synchronously and coalesce bursts without delaying
  // input, tool changes, or settlement. No pending paint survives a draw.
  if(this.modal)return;
  if(first)this.draw();
  else this.refresh??=setImmediate(()=>this.draw());
 }
 private settle(result:TaskRunResult):void {
  const activity=this.activityEntry && this.activities.get(this.activityEntry);
  activity?.seal();
  if(activity&&this.activityEntry)this.activityEntry.text=activity.settledSummary;
  const evidence=(activity??new ToolActivity(result.runId)).evidence(this.task,result.status);
  if(evidence)this.entries.push({role:'Notice',status:evidence.title,text:evidence.text});
  if(result.status!=='completed' && result.toolCalls>0 &&
    !(activity?.runId===result.runId && activity.confirmedReadOnly(result.toolCalls))){
   this.entries.push({role:'Notice',status:'Check prior effects',text:`${result.toolCalls} admitted tool call(s). Inspect :replay ${result.runId} and the workspace before submitting another task. Pan has not retried these actions.`});
  }
  const status=result.status==='completed'?(evidence?'Model turn ended':'Completed'):`Partial response · ${terminalText(result.status)}`;
  if(this.active){
   this.liveTail='';
   // Keep any returned partial result. An empty result must also
   // replace the transient preview on cancellation or failure.
   this.active.text=result.finalText;
   this.active.status=status;
   this.active=undefined;
  }
  this.notice=evidence?status+' · :details':status==='Completed'?'Completed · next draft Not submitted':status;
  this.draw();
 }
 private chips():string[]{return this.selected.map((item,i)=>{const parts=item.path.split('/');let n=1;while(n<parts.length&&this.selected.some((other,j)=>j!==i&&other.path.split('/').slice(-n).join('/')===parts.slice(-n).join('/')))n++;return `${this.focus==='attachments'&&i===this.chip?'>':''}[${terminalText(parts.slice(-n).join('/'))}]`;});}
 private primaryLine():string {
  const restore=this.modal?'\x1b[?1049l':'';
  this.modal=false;
  const up=this.previewHeight?'\x1b['+this.previewHeight+'A':'';
  this.previewHeight=0;
  return restore+'\r'+up+'\x1b[J';
 }
 private header():string {
  const host=this.options.mode==='full-access'?' · FULL ACCESS · HOST':this.options.executionMode==='trusted-local'?' · HOST (trusted-local)':'';
  const mode=this.options.fallback?.status||(this.options.executionMode?.startsWith('native-')?(this.options.executionMode.endsWith('offline')?'Native offline':'Native GET'):'');
  return ['Pan · Compat'+host,this.options.mode==='full-access'?'':this.options.mode,this.options.sessionTaskLabel,this.options.sessionNpmTest?'NPM TEST':'',this.options.sessionAuto?'SESSION AUTO':'',mode,terminalText(this.options.model)].filter(Boolean).join(' · ');
 }
 private assistantRows(source:string,columns:number):string[] {
  return markdownRows(source,columns).map(row=>'│ '+paintMarkdown(row.cells,columns,this.color).text);
 }
 private label(text:string):string {
  return this.color?'\x1b[1m'+text+'\x1b[0m':text;
 }
 private promptRows(heading:string,text:string,columns:number):string[] {
  const rows=[this.color?'\x1b[1m  '+heading+'\x1b[22m':'── '+heading+' ────'];
  let fence=false;
  for(const line of text.split('\n')){
   const safe=terminalText(line);
   const marker=/^ {0,3}(```|~{3,})/.test(line);
   if(marker||fence||/^    /.test(line))rows.push('› '+safe);
   else for(const row of proseRows(graphemes(safe).map(text=>({text})),columns))rows.push('› '+row.map(c=>c.text).join(''));
   if(marker)fence=!fence;
  }
  return rows;
 }
 private commitTranscript():string {
  const output:string[]=[];
  const line=(text='')=>output.push(text,'\r\n');
  const columns=Math.max(minimumColumns,this.output.columns??80);
  while(this.committed<this.entries.length){
   const entry=this.entries[this.committed]!;
   if(entry===this.active)break;
   this.committed++;
   const role=this.activities.has(entry)?'Tools':entry.role;
   const heading=[role,entry.status].filter(Boolean).join(' · ');
   line();
   if(role==='You'){
    // primaryLine already cleared this unused tail. Tint it before
    // writing, then clear only the unused part after the final CRLF.
    // The terminal owns soft wrapping, including the last column.
    if(this.color)output.push('\x1b[38;5;231;48;5;24m\x1b[J');
    for(const row of this.promptRows(heading,entry.text,columns))line(row);
    if(this.color)output.push('\x1b[0m\x1b[J');
    continue;
   }
   line(this.label(heading));
   if(entry.role==='Pan'){
    for(const {cells} of markdownRows(entry.text,Infinity)){
     for(const row of proseRows(cells,columns))line('│ '+paintMarkdown(row,Infinity,this.color).text);
    }
   }else if(this.activities.has(entry))line('│ '+entry.text);
   else for(const text of entry.text.split('\n'))line('│ '+terminalText(text));
  }
  return output.join('');
 }
 private liveRows(columns:number):string[] {
  const active=this.active;
  if(!this.supported()||this.phase==='cancelling')return [];
  if(!active)return [];
  if(active.status==='Tool activity'){
   const activity=this.activityEntry&&this.activities.get(this.activityEntry);
   const action=activity?.liveAction??'Activity';
   const label='Tools · '+action;
   return ['',this.label(physicalWidth(label)<minimumColumns?label:'Tools · View activity')];
  }
  const heading=this.label('Pan · '+active.status);
  if(!this.liveTail)return ['',heading];
  const limit=Math.min(8,Math.floor((this.output.rows??24)/3));
  return ['',heading,...previewRows(this.liveTail,limit,columns),''];
 }
 private drawConversation(columns:number, view:ReturnType<DailyEditor['visual']>):void {
  const {left,right}=draftWindow(view,columns-3);
  const state=columns<60&&this.focus==='composer'?`  · ${this.phase} · `:`  · ${this.focus} · ${this.phase} · `;
  let info=this.notice;
  if(!this.supported())info='Pan · Resize terminal (min 40 x 12)';
  else if(this.inputState.pending)info=this.inputState.mode==='paste'?'Pasting · literal data':'Input sequence pending · Ctrl-G Back';
  else if(this.focus==='attachments')info=this.chips().join(' ')+' · Enter Preview';
  else if(this.focus==='transcript'){
   const tools=this.entries.filter(e=>e.role==='Tool');
   info=tools.length?`Tool activity ${this.toolCursor+1}/${tools.length} · Enter to inspect`:'Enter: Run details';
  }else if(this.phase==='cancelling')info=this.notice;
  else if(this.active)info='Ctrl-C cancel';
  else if(this.historyIndex!==undefined)info='History draft — not submitted';
  else if(this.editor.text)info='Not submitted · Enter Send';
  else if(info==='Pasted draft · Not submitted')info='Ready';
  const prefix=this.primaryLine()+this.commitTranscript();
  const preview=this.liveRows(columns);
  const hint=this.queueHint();
  if(hint&&this.supported()&&this.focus==='composer'){
   const route=this.routeHint();
   if(route)preview.push(route);
   preview.push(hint);
  }
  this.previewHeight=preview.length;
  const chips=this.selected.length?' '+this.chips().join(' '):'';
  const remaining=columns-3-physicalWidth(left+right);
  const status=fitLine((this.options.mode==='full-access'?' HOST · ':'')+state+info+chips,remaining).replace(/ · *$/,'');
  // Save and restore within this write. The terminal knows where the
  // rendered prefix ends even when it joins emoji differently than Intl.
  const line=this.supported()?'> '+left+'\x1b7'+right+status+'\x1b8':fitLine(info,columns-1)+'\r';
  this.output.write(prefix+previewFrame(preview,columns)+line+'\x1b[?25h');
 }
 // The entire canonical destination must be displayed before Allow can be selected.
 // Page by terminal height, resetting to denial and the first page on any resize.
 private linkPage(){
  if(!this.overlay||!this.approval||!['open_url','web_fetch'].includes(this.approval.request.tool))return;
  const w=Math.max(1,(this.output.columns??80)-2), h=Math.max(1,(this.output.rows??24)-5);
  const lines=this.overlay.lines.flatMap(line=>wrap(line,w));
  const page=this.overlay.offset;
  return {page,pages:Math.ceil(lines.length/h),lines:lines.slice(page*h,(page+1)*h)};
 }
 draw():void {
  this.clearRefresh();
  if(this.phase==='closed')return;
  if(this.queueView&&this.overlay===this.queueView){
   this.queueView.lines=this.queueLines();
   if(this.held.length&&!this.editor.text&&!this.selected.length&&this.phase==='idle')this.queueView.title='Ctrl-B restore first · Ctrl-G close';
  }else if(!this.approval)this.queueView=undefined;
  const w=Math.max(1,this.output.columns??80),h=Math.max(1,this.output.rows??24);
  const view=this.editor.visual(Math.max(1,w-3));
  if(!this.imageReview&&!this.skillReview&&!this.overlay&&!this.copyReceipt&&!this.picker&&!this.safePaste&&!this.editor.text.includes('\n')){
   this.drawConversation(w,view);return;
  }
  // Temporary, potentially sensitive views occupy a separate buffer. The
  // primary line and its terminal-owned scrollback survive opening and resize.
  const enter=this.modal?'':this.primaryLine()+'\x1b[?1049h';
  this.modal=true;
  const composer=Math.min(view.lines.length,Math.max(1,Math.floor(h/3)));
  const rows:FrameRow[]=[];
  let cursor={row:0,col:0};
  const link=this.copyReceipt?undefined:this.linkPage();
  if(!this.supported())rows.push({text:'Pan · Resize terminal (min 40 x 12)'});
  else if(link){
   rows.push({text:'Approval required · '+(this.options.mode??'')},{text:this.overlay!.title},
    ...link.lines.map(text=>({text:'│ '+text})),
    {text:'Page '+(link.page+1)+'/'+link.pages+(link.pages>1?' · PgUp/Dn to review':'')},
    {text:link.page<link.pages-1?'Deny · Review all pages to allow':this.approval!.choice?'Selected: Allow once':'Selected: Deny'},
    {text:'Arrows choose · Enter OK · Ctrl-G Deny'});
  }
  else if(this.imageReview){
   for(const text of this.imageReview.lines(w,h))rows.push({text});
  }
  else if(this.skillReview){
   for(const text of this.skillReview.lines(w,h))rows.push({text});
  }
  else {
   rows.push({text:this.header()+' · '+(this.overlay?'preview':this.picker?'picker':'composer')+' · '+this.phase});
   const matches=this.matches(),p=this.picker;const pickerRows=p?Math.min(7,Math.max(3,h-5-composer-1)):0;const bodyRows=h-5-composer-pickerRows;
   let body:FrameRow[]=[];
   if(this.copyReceipt){
    const receipt=this.copyReceipt,lines=['Copy output',...receipt.lines].flatMap(line=>wrap(line,w-3));
    receipt.offset=Math.min(receipt.offset,Math.max(0,lines.length-bodyRows));
    body=lines.slice(receipt.offset,receipt.offset+bodyRows).map(text=>({text}));
   }else if(this.overlay){
    const overlay=this.overlay;
    const lines:FrameRow[]=[];
    const end=overlay.offset+bodyRows;
    // Wrapping the visible prefix is sufficient both to fill the screen and to clamp at EOF.
    for(let i=-1;i<overlay.lines.length && lines.length<end;i++){
     const logicalLine=i<0?overlay.title:overlay.lines[i]!;
     for(const text of wrap(logicalLine,w-3))lines.push({text:'│ '+text});
    }
    let answerRows:readonly string[]=[];
    if(lines.length<end && overlay.assistantText!==undefined){
     const source=overlay.assistantText, columns=w-3;
     if(overlay.answerLayout?.source!==source || overlay.answerLayout.columns!==columns){
      overlay.answerLayout={source,columns,rows:this.assistantRows(source,columns)};
     }
     answerRows=overlay.answerLayout.rows;
    }
    overlay.offset=Math.min(overlay.offset,Math.max(0,lines.length+answerRows.length-bodyRows));
    body=lines.slice(overlay.offset,overlay.offset+bodyRows);
    const answerStart=Math.max(0,overlay.offset-lines.length);
    for(const text of answerRows.slice(answerStart,answerStart+bodyRows-body.length))body.push({text,painted:true});
   }
   rows.push(...body.slice(-bodyRows));
   if(p){const safe=terminalText(p.editor.text),before=terminalText(p.editor.text.slice(0,p.editor.caret));const col=graphemes(before).reduce((n,g)=>n+width(g),0);const start=Math.max(0,col-(w-5));let off=0,skipped=0;const visible=graphemes(safe).filter(g=>{const n=off;off+=width(g);if(n<start){skipped=off;return false;}return true;}).join('');rows.push({text:`File ${p.capturing?'Capturing':p.loading?'Loading':`${matches.length? p.index+1:0}/${matches.length}`} · Tab Attach · Ctrl-G Back`});cursor={row:rows.length,col:Math.min(w-1,2+col-skipped)};rows.push({text:'@ '+visible,kind:'focus'});const count=pickerRows-2;const begin=Math.max(0,p.index-count+1);for(let i=0;i<count;i++){const index=begin+i;rows.push({text:matches[index]===undefined?'':`${index===p.index?'>':' '} ${terminalText(matches[index]!)}`,kind:index===p.index?'focus':undefined});}}
   rows.push({text:'─'.repeat(w),kind:'secondary'});
   const chips=this.chips();let chipText=chips.join(' ');if(this.focus==='attachments')chipText=chips.slice(this.chip).join(' ');rows.push({text:!chipText&&!this.overlay&&!this.safePaste&&!p&&this.queueHint()?this.queueHint():chipText?clip(chipText,w-1)+(graphemes(chipText).reduce((n,g)=>n+width(g),0)>w-1?'…':''):'No attachments',kind:this.focus==='attachments'?'focus':'secondary'});
   const busy=this.phase==='running'||this.phase==='cancelling';rows.push({text:this.approval?'Selected: '+({'deny':'Deny','allow-once':'Allow once','trust-shell':'Trust shell for this session'}[this.approval.choices[this.approval.choice]!]):busy?(!this.overlay&&!this.safePaste&&!p&&this.routeHint()|| (this.phase==='cancelling'?'Cancelling · Ctrl-C to exit':'Busy — draft retained · Ctrl-C cancel')):this.historyIndex!==undefined?'History draft — not submitted':this.safePaste?'SAFE PASTE / EDIT · Ctrl-G exits; then Enter Send':this.editor.text.trim()?'Not submitted · Enter Send':'Not submitted · Write a task',kind:'secondary'});
   const start=Math.max(0,view.row-composer+1);const editorRow=rows.length;for(let i=0;i<composer;i++)rows.push({text:(i===0?'> ':'  ')+(view.lines[start+i]??''),kind:this.focus==='composer'?'focus':undefined});
   if(!p)cursor={row:editorRow+view.row-start,col:2+view.col};
   rows.push({text:this.copyReceipt?'Enter/Ctrl-G Back · Up/Down Scroll':this.approval?'Arrows choose · Enter confirm · PgUp/Dn scroll · Ctrl-G Deny · Ctrl-C Cancel':this.inputState.pending?(this.inputState.mode==='paste'?'Pasting · literal data':'Input sequence pending · Ctrl-G Back'):this.overlay?'Enter/Ctrl-G Close · Up/Down Scroll · Ctrl-Y Copy view':p?'Tab Attach · Ctrl-G Back · Enter Hint':this.safePaste?'SAFE PASTE: Enter newline · Ctrl-G exits':this.focus==='attachments'?'Enter Preview · Backspace Remove · Tab Focus':/:exit|denied|failed|Already selected|^Partial response|^Completed/.test(this.notice)?this.notice:'Ctrl-C Quit · Ctrl-Y Copy · Ctrl-G Back · @ Files · Ctrl-V Paste',kind:'secondary'});
  }
  let frame=enter+'\x1b[?25l\x1b[H\x1b[J';
  for(const [i,row] of rows.slice(0,h).entries()){
   const style=!this.color?'':row.kind==='focus'?'\x1b[38;2;0;215;215m':row.kind==='secondary'?'\x1b[38;2;155;155;155m':'';
   frame+=`\x1b[${i+1};1H`+style+(row.painted?row.text:clip(row.text,w))+'\x1b[0m';
  }
  this.output.write(frame+`\x1b[${Math.min(h,cursor.row+1)};${Math.min(w,cursor.col+1)}H\x1b[?25h`);
 }
}
export async function runDailyWorkspace(options:TuiOptions):Promise<number>{
 const ui=new DailyWorkspace(options);
 process.on('SIGINT',ui.interruptAndExit);
 try {
  try { ui.start(); await ui.closed; }
  finally { ui.dispose(); await options.session.close(); }
  return ui.exitCode;
 } finally { process.off('SIGINT',ui.interruptAndExit); }
}
