/** External terminal text is reversible. LF is only admitted by framed displays. */
const unsafePoint = /[\\\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\p{Cs}]/u;
const unsafePoints = new RegExp(unsafePoint, 'gu');
export function terminalText(value: string): string {
 return value.replace(unsafePoints, point => point === '\\' ? '\\\\' : '\\u' + point.codePointAt(0)!.toString(16).padStart(4,'0'));
}
export function identifierPreview(value: string): string {
 let length = 0, result = '';
 for (const point of value) {
  const token = terminalText(point);
  const size = token === point ? 1 : token.length;
  if (length + size > 80) return result + '…';
  result += token; length += size;
 }
 return result;
}
const segmenter = new Intl.Segmenter('en', {granularity:'grapheme'});
export function graphemes(s:string):string[] {
 // Printable ASCII has no combining characters or CRLF pairs.
 return /^[ -~]*$/.test(s) ? s.split('') : Array.from(segmenter.segment(s), g=>g.segment);
}
/** Input is one source grapheme. Escaping can expand it or change its boundaries. */
export function displayGraphemes(g:string):string[] {
 return unsafePoint.test(g) ? graphemes(terminalText(g)) : [g];
}
export function width(s:string):number {
 if (s.length===1 && s.charCodeAt(0)<128) return 1;
 if (!s || /^\p{Mark}+$/u.test(s)) return 0;
 return /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3|[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u.test(s)?2:1;
}
export function clipCells(s:string,cells:number):{text:string;used:number} {
 let value='',used=0;
 for(const g of graphemes(s)){
  const size=width(g);
  if(used+size>cells)break;
  value+=g;used+=size;
 }
 return {text:value,used};
}
export function clip(s:string,cells:number):string {
 return clipCells(s,cells).text;
}
export function wrap(s:string,columns:number):string[] {
 const lines:string[]=[''];let used=0;
 for(const g of graphemes(s)){
  if(g==='\n'){lines.push('');used=0;continue;}
  const size=width(g);
  if(used+size>columns){lines.push('');used=0;}
  lines[lines.length-1]+=g;used+=size;
 }
 return lines;
}
function lowerBound(sorted:ArrayLike<number>, value:number):number {
 let lo=0, hi=sorted.length;
 while(lo<hi){
  const mid=Math.floor((lo+hi)/2);
  if(sorted[mid]!<value)lo=mid+1;else hi=mid;
 }
 return lo;
}

function project(text:string):string {
 return text.split('\n').map(terminalText).join('\n');
}

class CaretPositions {
 readonly rows:Uint32Array;
 readonly cols:Uint32Array;
 constructor(size:number){
  this.rows=new Uint32Array(size);
  this.cols=new Uint32Array(size);
 }
 record(i:number,row:number,col:number,columns:number):void {
  this.rows[i]=row+(col===columns?1:0);
  this.cols[i]=col===columns?0:col;
 }
}

interface DraftLayout {
 columns:number;
 lines:string[];
 positions:CaretPositions;
 escaped:boolean;
 withTrailingRow?:string[];
 navigation?:CaretPositions;
}

function draftLayout(text:string, stops:readonly number[], columns:number):DraftLayout {
 const visible=project(text), lines:string[]=[];
 const positions=new CaretPositions(stops.length);
 let offset=0;
 // Escaping a control can join two display graphemes across a source boundary.
 // Keep offsets in the projected string so its wrapping matches the terminal.
 const projectedStops=visible===text?stops:stops.map((end,i)=>{
  if(i>0)offset+=project(text.slice(stops[i-1],end)).length;
  return offset;
 });
 let row=0, col=0, next=1, start=0;
 for(const {segment:g,index} of segmenter.segment(visible)){
  const end=index+g.length;
  while(next<stops.length && projectedStops[next]!<end){
   const cells=width(g.slice(0,projectedStops[next]!-index));
   const wrapped=col+cells>columns;
   positions.record(next++,row+Number(wrapped),wrapped?cells:col+cells,columns);
  }
  if(g==='\n'){lines.push(visible.slice(start,index));start=end;row++;col=0;}
  else {
   const cells=width(g);
   if(col+cells>columns){lines.push(visible.slice(start,index));start=index;row++;col=0;}
   col+=cells;
  }
  if(projectedStops[next]===end)positions.record(next++,row,col,columns);
 }
 lines.push(visible.slice(start));
 return {columns,lines,positions,escaped:visible!==text};
}

/** UTF-16 offsets at the public interface, grapheme indices inside the editor. */
export class DailyEditor {
 private draft='';
 private boundaries=[0];
 private index=0;
 private layout?:DraftLayout;

 get text():string{return this.draft;}
 set text(value:string){this.replace(value,this.caret);}
 get caret():number{return this.boundaries[this.index]!;}
 set caret(offset:number){this.index=this.nearestIndex(offset);}
 stops():number[]{return [...this.boundaries];}

 private nearestIndex(offset:number):number {
  const stops=this.boundaries;
  const right=Math.min(lowerBound(stops,offset),stops.length-1);
  if(right>0 && offset-stops[right-1]!<stops[right]!-offset)return right-1;
  return right;
 }
 private replace(value:string,offset:number,afterInsertion=false):void {
  if(value!==this.draft){
   this.draft=value;
   this.layout=undefined;
   this.boundaries=Array.from(segmenter.segment(value),g=>g.index);
   this.boundaries.push(value.length);
  }
  // Insertion advances past its new cluster. Deletion chooses the nearest
  // surviving boundary (toward the end on ties).
  this.index=afterInsertion?lowerBound(this.boundaries,offset):this.nearestIndex(offset);
 }
 insert(value:string):void {
  const offset=this.caret;
  this.replace(this.draft.slice(0,offset)+value+this.draft.slice(offset),offset+value.length,true);
 }
 move(delta:number):void {this.index=Math.max(0,Math.min(this.boundaries.length-1,this.index+delta));}
 backspace():void {
  if(!this.index)return;
  const start=this.boundaries[this.index-1]!;
  this.replace(this.draft.slice(0,start)+this.draft.slice(this.caret),start);
 }
 clear():void {this.replace('',0);}

 private atWidth(columns:number){
  if(this.layout?.columns!==columns)this.layout=draftLayout(this.draft,this.boundaries,columns);
  return this.layout;
 }
 private navigationPositions(columns:number):CaretPositions {
  const layout=this.atWidth(columns);
  if(!layout.escaped)return layout.positions;
  if(layout.navigation)return layout.navigation;
  // Vertical movement has always measured each escaped source grapheme on
  // its own, treating CRLF as a single line break.
  const positions=new CaretPositions(this.boundaries.length);
  let row=0,col=0;
  for(let i=1;i<this.boundaries.length;i++){
   const g=this.draft.slice(this.boundaries[i-1],this.boundaries[i]);
   if(g.endsWith('\n')){row++;col=0;}
   else for(const visible of displayGraphemes(g)){
    const cells=width(visible);
    if(col+cells>columns){row++;col=0;}
    col+=cells;
   }
   positions.record(i,row,col,columns);
  }
  layout.navigation=positions;
  return positions;
 }
 vertical(delta:number,columns=Number.MAX_SAFE_INTEGER):boolean {
  const {rows,cols}=this.navigationPositions(columns);
  const target=rows[this.index]!+delta, col=cols[this.index]!;
  let best=lowerBound(rows,target);
  if(rows[best]!==target)return false;
  for(let i=best+1;rows[i]===target;i++){
   if(Math.abs(cols[i]!-col)<Math.abs(cols[best]!-col))best=i;
  }
  this.index=best;return true;
 }
 visual(columns:number):{lines:readonly string[];row:number;col:number} {
  const layout=this.atWidth(columns);
  const row=layout.positions.rows[this.index]!,col=layout.positions.cols[this.index]!;
  const lines=row===layout.lines.length?(layout.withTrailingRow??=[...layout.lines,'']):layout.lines;
  return {lines,row,col};
 }
}

/** Reversible display rows retain source grapheme coordinates, including escaped controls. */
export function sourceRows(text:string,columns:number):{text:string;start:number;end:number}[] {
 const rows=[{text:'',start:0,end:0}];let cells=0;
 graphemes(text).forEach((g,offset)=>{
  if(g==='\n'){rows[rows.length-1]!.end=offset+1;rows.push({text:'',start:offset+1,end:offset+1});cells=0;return;}
  for(const visible of displayGraphemes(g==='\r\n'?'\r':g)){
   const size=width(visible);
   if(cells+size>columns){rows.push({text:'',start:offset,end:offset});cells=0;}
   const row=rows[rows.length-1]!;
   row.text+=visible;row.end=offset+1;cells+=size;
  }
  if(g==='\r\n'){rows.push({text:'',start:offset+1,end:offset+1});cells=0;}
 });return rows;
}
