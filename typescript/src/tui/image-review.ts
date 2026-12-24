import { homedir } from "node:os";
import { capturePng, imagePath, type ImageDraft, type ImageInput } from "../input/image.ts";
import { recognizeScreenshot } from "../input/image-ocr.ts";
import { maxPngBytes } from "../protocol/png.ts";
import { terminalText, wrap } from "./daily-editor.ts";
import type { InputKey } from "./terminal-input.ts";
import type { TuiOptions } from "./tui.ts";

export const imageHelp = 'Paste /absolute/path to/image.png followed by a question. Enter reviews, Tab loads locally, Enter sends, Ctrl-G cancels.';
export function imageLimits(limit:number) {
 return 'One 8-bit non-interlaced PNG, up to '+Math.min(limit,maxPngBytes)+' bytes, 8192 per side, 16 MP. No aliases. OCR output up to 32 KiB.';
}

interface Review {
 draft: ImageDraft;
 options: TuiOptions;
 mixed: boolean;
 limit: number;
 draw():void;
 close():void;
 submit(snapshot:ImageInput):void;
}

/** A visible path review authorizes one read. Sending needs a second decision. */
export class ImageReview {
 private readonly review: Review;
 private readonly controller = new AbortController();
 private path = "";
 private vision = false;
 private loading = false;
 private warning = "";
 private snapshot?: ImageInput;
 private size = "";
 private page = 0;
 private pages = 1;
 constructor(review:Review) {
  this.review = review;
  const {provider, model} = review.options;
  this.vision = provider==="kimi-code" && ["kimi-for-coding","k3-256k"].includes(model);
  if (review.mixed) this.warning = "Remove other attachments before attaching a PNG.";
  else if (!review.draft.prompt) this.warning = "Include a question after the file path.";
  else if (!this.vision && provider!=="deepseek") this.warning = "This model has no image route. Describe the screenshot instead.";
  else if (review.options.skillPolicy?.denyRead || review.options.deniedTools?.includes("read"))
   this.warning = "Read denied by settings. Describe the screenshot instead.";
  else {
   try { this.path = imagePath(review.draft.path); }
   catch { this.warning = "Use an absolute, unprotected PNG path and a question."; }
  }
 }
 cancel() { this.controller.abort(); this.snapshot=undefined; }
 resize() { this.page=0; }
 private async load(ocr:boolean) {
  const {draft, options, limit, draw} = this.review;
  const {signal} = this.controller;
  this.loading = true;
  draw();
  let stage = "read";
  try {
   const {bytes,width,height} = await capturePng(draft,options.workspace,options.skillPolicy??{home:homedir()},limit,signal);
   this.size = width+" × "+height+" · "+bytes.length+" bytes";
   stage="ocr";
   const result:ImageInput = ocr ? {kind:"ocr",text:await recognizeScreenshot(bytes,signal)}
    : {kind:"png",data:bytes.toString("base64")};
   if (!signal.aborted) this.snapshot=result;
  } catch {
   this.warning = stage==="ocr"
    ? "Local OCR returned no usable text. Paste the visible text or describe the image."
    : "Cannot attach. Check the file, permissions and size, or export a smaller regular PNG.";
  } finally {
   this.loading=false;
   this.page=0;
   if (!signal.aborted) draw();
  }
 }
 key(key:InputKey,enter:boolean) {
  if (this.controller.signal.aborted) return;
  if (key.ctrl && key.name==="g") { this.review.close(); return; }
  if (this.loading) return;
  if (key.name==="pageup" || key.name==="up") this.page=Math.max(0,this.page-1);
  else if (key.name==="pagedown" || key.name==="down") this.page=Math.min(this.pages-1,this.page+1);
  else if (!this.warning && this.page===this.pages-1) {
   if (this.snapshot && enter) { this.review.submit(this.snapshot); return; }
   if (!this.snapshot && (key.name==="tab" || (key.ctrl && key.name==="o"))) {
    void this.load(!this.vision || !!key.ctrl);
    return;
   }
  }
  this.review.draw();
 }
 lines(w:number,h:number):string[] {
  const {draft,options,limit}=this.review;
  const content = this.warning ? [this.warning,imageLimits(limit)] : [
   "File · "+this.path,
   "Question · "+draft.prompt,
   options.provider+" / "+options.model+" · One turn only, no history or tools.",
   "Pan archives the question and answer. Answers may quote sensitive content.",
   ...(this.snapshot ? [this.size, this.snapshot.kind==="png"
     ? "Send the original PNG including metadata."
     : "Send only this local OCR text, no pixels:",...(this.snapshot.kind==="ocr" ? this.snapshot.text.split("\n").map(line=>"│ "+line) : [])]
    : [imageLimits(limit),"Tab authorizes Pan to read this file outside the tool sandbox.",
       this.vision ? "Tab for vision · Ctrl-O for local OCR instead" : "Text-only model · Tab runs local OCR. Review text before sending."])
  ];
  const lines=content.flatMap(block=>block.split("\n").flatMap(line=>wrap(terminalText(line),w-3)));
  const count=h-4;
  this.pages=Math.max(1,Math.ceil(lines.length/count));
  const next=this.page<this.pages-1;
  return [
   this.warning ? "Image unavailable · Not sent" : this.loading ? "Loading locally · Not sent" :
    this.snapshot?.kind==="png" ? "1 image attached · Not sent" : this.snapshot ? "OCR text only · Not sent" : "Review PNG · Not loaded",
   ...lines.slice(this.page*count,(this.page+1)*count),
   ...(this.pages>1 ? ["Page "+(this.page+1)+"/"+this.pages+" · PgUp/Dn"] : []),
   (this.warning || this.loading ? "" : next ? "PgDn to review · " : this.snapshot ? "Enter Send · " : "Tab Load · ")+"Ctrl-G Cancel"
  ];
 }
}
