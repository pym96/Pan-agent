import { execFile } from "node:child_process";

// Apple Vision, using only system frameworks. Fixed source, binary stdin,
// no user path in argv or temp file, no shell or runtime downloads.
const vision = `
ObjC.import('Foundation')
ObjC.import('Vision')
const data=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
const handler=$.VNImageRequestHandler.alloc.initWithDataOptions(data,$.NSDictionary.dictionary)
const request=$.VNRecognizeTextRequest.alloc.init
request.recognitionLevel=0
request.recognitionLanguages=$(['zh-Hans','en-US'])
const err=Ref()
if (!handler.performRequestsError($.NSArray.arrayWithObject(request),err)) throw Error("OCR failed")
const lines=[]
for (let i=0;i<request.results.count;i++) {
  const best=request.results.objectAtIndex(i).topCandidates(1)
  if (best.count) lines.push(ObjC.unwrap(best.firstObject.string))
}
lines.join("\\n")`;

export function recognizeScreenshot(bytes:Buffer, signal:AbortSignal):Promise<string>{
  const mac=process.platform==="darwin";
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(Error("ocr_unavailable"));
    const child=execFile(mac?"/usr/bin/osascript":"/usr/bin/tesseract",
      mac?["-l","JavaScript","-e",vision]:["stdin","stdout"],
      {shell:false,cwd:"/",env:{PATH:"/usr/bin:/bin",LANG:"en_US.UTF-8"},
       encoding:"utf8",signal,timeout:15000,maxBuffer:32768},(error,stdout)=>{
        if(error || signal.aborted || !stdout.trim() || stdout.includes("\ufffd")) return fail();
        resolve(stdout.trim());
      });
    child.stdin?.on("error",fail);
    child.stdin?.end(bytes);
  });
}
