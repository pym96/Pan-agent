/** Lexical colors only. These cells are source graphemes, before terminal escaping and wrapping. */
export type CodeToken = 'keyword' | 'string' | 'number' | 'comment';
type Cell = { text:string; token?:CodeToken };

const common = 'break case catch class const continue default do else enum export false for if import new private protected public return static switch this throw true try void while';
const cpp = new Set((common+' alignas alignof and asm auto bool char char8_t char16_t char32_t concept consteval constexpr constinit const_cast co_await co_return co_yield decltype delete double dynamic_cast explicit extern final float friend inline int long mutable namespace noexcept not nullptr operator or override register reinterpret_cast requires short signed sizeof static_assert static_cast struct template thread_local typedef typeid typename union unsigned using virtual volatile wchar_t xor').split(' '));
const js = new Set((common+' as async await extends debugger delete finally from function get in instanceof let null of set super typeof undefined var with yield').split(' '));
const ts = new Set([...js,...'abstract any asserts bigint boolean declare implements infer interface is keyof module namespace never number object readonly satisfies string symbol type unknown'.split(' ')]);
const py = new Set('False None True and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield'.split(' '));

function keywords(label:string) {
 switch(label.toLowerCase()){
  case 'cpp': case 'c++': case 'cxx': return cpp;
  case 'js': case 'javascript': return js;
  case 'ts': case 'typescript': return ts;
  case 'py': case 'python': return py;
 }
}

/** Each opening fence owns its continuation state. No guessing from the code itself. */
export function codeHighlighter(info:string) {
 const words=keywords(info.split(/\s+/,1)[0]!);
 if(!words)return;
 let end='';
 return (line:Cell[])=>{
  const at=(i:number)=>line[i]?.text??'';
  let i=0;
  while(i<line.length){
   const start=i;
   const c=at(i);
   let token:CodeToken;
   if(!end){
    if(words!==py&&c==='/'&&at(i+1)==='*'){
     end='*/';
     i+=2;
    }else if(c==='"'||c==="'"||((words===js||words===ts)&&c==='`')){
     end=words===py&&at(i+1)===c&&at(i+2)===c?c.repeat(3):c;
     i+=end.length;
    }
   }
   if(end){
    token=end==='*/'?'comment':'string';
    while(i<line.length){
     if(token==='string'&&at(i)==='\\'){i+=2;continue;}
     if(at(i)===end[0]&&(end.length<2||at(i+1)===end[1])&&(end.length<3||at(i+2)===end[2])){
      i+=end.length;
      end='';
      break;
     }
     i++;
    }
   }else if(words===py ? c==='#' : c==='/'&&at(i+1)==='/'){
    token='comment';
    i=line.length;
   }else if(/^[\p{ID_Start}_$]/u.test(c)){
    do {i++;} while(/^[\p{ID_Continue}$]/u.test(at(i)));
    // Skip long identifiers without copying them. Every keyword fits 16 cells.
    if(i-start>16||!words.has(line.slice(start,i).map(cell=>cell.text).join('')))continue;
    token='keyword';
   }else if(/^[0-9]/.test(c)||c==='.'&&/^[0-9]/.test(at(i+1))){
    token='number';
    i++;
    while(/^[\w.]/.test(at(i))||/^[+-]/.test(at(i))&&/^[eE]/.test(at(i-1))
      ||words===cpp&&at(i)==="'"&&/^[0-9a-f]/i.test(at(i+1)))i++;
   }else {i++;continue;}
   for(let j=start;j<i&&j<line.length;j++)line[j]!.token=token;
  }
  // A final backslash scans one past the line and continues an ordinary literal.
  if((end==='"'||end==="'")&&i===line.length)end='';
 };
}
