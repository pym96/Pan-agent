import { discoverSkills, maxSkillBytes, type SkillPolicy, type SkillSource } from "../input/skill-sources.ts";
import { maxSkills, prepareSkillTask, type AttachmentSnapshot } from "../input/task-envelope.ts";
import { repositoryQuestion } from "../runtime/repository-overview.ts";
import { terminalText, wrap } from "./daily-editor.ts";
import type { InputKey } from "./terminal-input.ts";

type Selection = {source: SkillSource; snapshot: AttachmentSnapshot};
interface ReviewOptions {
 workspace:string;
 policy:SkillPolicy;
 requests:readonly string[];
 prompt:string;
 attachments:readonly AttachmentSnapshot[];
 limit:number;
 draw():void;
 close():void;
 insert(name:string):void;
 submit(task:string):void;
}

// Edit distance ranks suggestions only. Even an exact match needs Tab.
function rank(name:string,query:string){
 if(name===query)return 0;
 const a=name.toLowerCase(), b=query.toLowerCase();
 if(a.includes(b))return 1;
 const threshold=Math.min(3,Math.floor(b.length/3));
 if(!threshold || Math.abs(a.length-b.length)>threshold)return Infinity;
 let row=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=0;i<a.length;i++){
  const next=[i+1];
  for(let j=0;j<b.length;j++)next.push(Math.min(row[j+1]!+1,next[j]!+1,row[j]!+Number(a[i]!==b[j])));
  row=next;
 }
 return row[b.length]!<=threshold ? row[b.length]!+2 : Infinity;
}

/** One immutable draft, one catalog, one final confirmation. Never dispatch from
 * discovery, capture, paste, history, or the completion of a cancelled review. */
export class SkillReview {
 private readonly options:ReviewOptions;
 private readonly controller=new AbortController();
 private readonly chosen=new Map<string,Selection>();
 private entries:SkillSource[]=[];
 private matches:SkillSource[]=[];
 private limited=false;
 private index=0;
 private step=0;
 private query="";
 private message="";
 private busy="";
 private offset=0;
 private preview=false;
 private previewRows?:{width:number;rows:string[]};

 constructor(options:ReviewOptions){this.options=options;}
 private get request(){return this.options.requests[this.step];}
 private get reviewing(){return this.options.requests.length>0 && !this.request;}
 private get aborted(){return this.controller.signal.aborted;}
 cancel(){this.controller.abort();this.chosen.clear();}
 async start(){
  const {requests,policy,workspace}=this.options;
  if(requests.length>maxSkills){this.message="Use at most "+maxSkills+" skills per task";this.options.draw();return;}
  this.busy="Finding skill names…";
  this.options.draw();
  try{
   const catalog=await discoverSkills(workspace,policy,this.controller.signal);
   if(this.aborted)return;
   this.entries=catalog.entries;
   this.limited=catalog.limited;
  }catch{
   if(this.aborted)return;
   this.limited=true;
  }
  this.busy="";
  this.filter(this.request??"");
 }
 private filter(query:string){
  this.query=query;
  this.index=0;
  this.message="";
  this.matches=this.entries.map(source=>({source,score:rank(source.name,query)}))
   .filter(({score})=>Number.isFinite(score)).sort((a,b)=>a.score-b.score).map(({source})=>source);
  this.options.draw();
 }
 private next(){this.step++;this.filter(this.request??"");}
 private async capture(source:SkillSource){
  const {attachments,limit}=this.options;
  const selected=[...this.chosen.values()];
  if(selected.some(item=>item.source===source) || attachments.some(item=>item.path==="skills/"+source.label+"/SKILL.md")){
   this.message="Already attached · choose or skip";
   this.options.draw();return;
  }
  this.busy="Reading selected SKILL.md…";
  this.options.draw();
  const remaining=Math.min(maxSkillBytes,limit-attachments.reduce((n,s)=>n+s.bytes,0))
   - selected.reduce((n,item)=>n+item.snapshot.bytes,0);
  try{
   const snapshot=await source.capture(remaining,this.controller.signal);
   if(this.aborted)return;
   this.chosen.set(this.request!,{source,snapshot});
   this.busy="";
   this.next();
  }catch{
   if(this.aborted)return;
   this.busy="";
   this.message="Unavailable or changed · try or skip";
   this.options.draw();
  }
 }
 private async send(){
  const {requests,prompt,attachments}=this.options;
  this.busy="Checking selections…";
  this.options.draw();
  const previous=this.chosen.size;
  for(const [name,item] of this.chosen){
   if(!await item.source.current())this.chosen.delete(name);
   if(this.aborted)return;
  }
  this.busy="";
  if(previous!==this.chosen.size){
   this.offset=0;
   this.previewRows=undefined;
   this.message="Changed source removed · review again";
   this.options.draw();return;
  }
  const task=prepareSkillTask(prompt,[...attachments,...Array.from(this.chosen.values(),item=>item.snapshot)],
   requests.map(requested=>({requested,source:this.chosen.get(requested)?.snapshot.path??null})));
  if(!repositoryQuestion(task)?.comparison?.skillReview){
   this.message="Check public URLs · Ctrl-G to edit";
   this.options.draw();return;
  }
  this.options.submit(task);
 }
 key(text:string|undefined,key:InputKey,enter:boolean){
  if(key.ctrl&&key.name==="g"){
   if(this.preview){this.preview=false;this.offset=0;this.options.draw();}
   else this.options.close();
   return;
  }
  if(this.busy || this.options.requests.length>maxSkills)return;
  if(this.reviewing){
   if(key.ctrl&&key.name==="p"){this.preview=!this.preview;this.offset=0;}
   else if(enter&&!this.preview){void this.send();return;}
   else if(key.name==="up" || key.name==="pageup")this.offset=Math.max(0,this.offset-(key.name==="up"?1:5));
   else if(key.name==="down" || key.name==="pagedown")this.offset+=key.name==="down"?1:5;
   this.options.draw();return;
  }
  const source=this.matches[this.index];
  if(key.name==="tab" && !key.shift && source){
   if(this.request)void this.capture(source);
   else this.options.insert(source.name);
   return;
  }
  if(key.ctrl&&key.name==="n"&&this.request){this.next();return;}
  if(key.ctrl&&key.name==="u")return this.filter("");
  if(key.name==="backspace")return this.filter(this.query.slice(0,-1));
  if(!key.ctrl && !key.meta && text && /^[A-Za-z0-9_-]+$/.test(text))return this.filter((this.query+text).slice(0,64));
  if(key.name==="up")this.index=Math.max(0,this.index-1);
  if(key.name==="down")this.index=Math.min(Math.max(0,this.matches.length-1),this.index+1);
  this.options.draw();
 }
 lines(width:number,height:number):string[]{
  const {requests,attachments}=this.options;
  if(requests.length>maxSkills)return [this.message,"Ctrl-G Back · No submission"];
  if(this.busy)return [this.busy,"Ctrl-G Cancel"];
  if(this.reviewing){
   const rows=this.preview && this.previewRows?.width===width?this.previewRows.rows:requests.flatMap(name=>{
    const item=this.chosen.get(name);
    const lines=["@"+name+" → "+(item?.source.label??"missing")];
    if(this.preview && item){
     lines.push(item.snapshot.bytes+" bytes · SHA-256 "+item.snapshot.sha256);
     for(const line of item.snapshot.text.split("\n"))lines.push("│ "+terminalText(line));
    }
    return lines;
   }).flatMap(line=>wrap(line,width-1));
   if(this.preview)this.previewRows={width,rows};
   const count=height-5;
   this.offset=Math.min(this.offset,Math.max(0,rows.length-count));
   return [this.preview?"Snapshot preview · view only":"Review · "+this.chosen.size+"/"+requests.length+" skills · "+attachments.length+" files",
    "Send to model + archive · kept in chat",
    ...rows.slice(this.offset,this.offset+count),
    this.message||"Read-only evidence · no skill runs",
    rows.length>count?"Up/Down Scroll · Ctrl-P Preview":"Ctrl-P Preview",
    this.preview?"Ctrl-G Back":"Enter Send · Ctrl-G Cancel"];
  }
  const source=this.matches[this.index];
  const label=this.request?"Skill "+(this.step+1)+"/"+requests.length+" · @"+this.request:"Skill catalog · names only";
  const header=[...wrap(label,width-1),"Search: "+this.query.slice(-(width-9)),this.message||
   (source?(source.name===this.request?"Exact":"Candidate")+" "+(this.index+1)+"/"+this.matches.length:"No match · Ctrl-U shows all")];
  const footer=[this.limited?"Limited list · Up/Down · Ctrl-U Clear":"Up/Down Choose · Ctrl-U Clear",
   this.request?"Send exposes text to model + archive":"Tab inserts a name only",
   this.request?"Tab Select · Ctrl-N Skip · Ctrl-G Back":"Ctrl-G Back · Ctrl-U Clear"];
  const rows:string[]=[];
  for(let i=this.index;i<this.matches.length;i++){
   const lines=wrap((i===this.index?"> ":"  ")+this.matches[i]!.label,width-1);
   if(rows.length+lines.length>height-header.length-footer.length)break;
   rows.push(...lines);
  }
  return [...header,...rows,...footer];
 }
}
