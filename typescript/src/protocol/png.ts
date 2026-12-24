// Single-frame screenshot subset. Bound both the encoded and decompressed
// sizes. Never rely on filename, MIME, or the eight signature bytes alone.
import { crc32, inflateSync } from "node:zlib";

export const maxPngBytes = 5 * 1024 * 1024;
export const maxPngPixels = 16_000_000;
const ensure = (ok: boolean) => { if (!ok) throw Error("invalid_png"); };

export function inspectPng(bytes: Buffer): {width:number; height:number} {
  ensure(bytes.length <= maxPngBytes && bytes.subarray(0,8).toString("hex") === "89504e470d0a1a0a");
  let width = 0, height = 0, channels = 0, color = 0;
  let palette = 0, ended = false, afterData = false;
  const data: Buffer[] = [];
  for (let i=8, chunks=0; i<bytes.length; chunks++) {
    ensure(!ended && chunks<4096 && i+12<=bytes.length);
    const n=bytes.readUInt32BE(i), end=i+8+n;
    ensure(end+4<=bytes.length && crc32(bytes.subarray(i+4,end))===bytes.readUInt32BE(end));
    const tag=bytes.toString("latin1",i+4,i+8), body=bytes.subarray(i+8,end);
    ensure(/^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(tag));
    if (chunks===0) {
      ensure(tag==="IHDR" && n===13);
      width=body.readUInt32BE(0); height=body.readUInt32BE(4); color=body[9]!;
      channels=[1,0,3,1,2,0,4][color]??0;
      ensure(width>0 && height>0 && width<=8192 && height<=8192 && width*height<=maxPngPixels);
      ensure(channels>0 && body[8]===8 && body.readUIntBE(10,3)===0);
    } else if (tag==="PLTE") {
      ensure(!palette && !data.length && color!==0 && color!==4 && n>=3 && n<=768 && n%3===0);
      palette=n/3;
    } else if (tag==="IDAT") {
      ensure(!afterData && (color!==3 || palette>0));
      data.push(body);
    } else if (tag==="IEND") {
      ensure(n===0 && data.length>0);
      ended=true;
    } else {
      ensure(/^[a-z]/.test(tag) && !["acTL","fcTL","fdAT"].includes(tag));
      if (data.length) afterData=true;
    }
    i=end+4;
  }
  ensure(ended);
  const stride=1+width*channels, expected=stride*height;
  const compressed=Buffer.concat(data);
  // Reject a second stream or hidden trailing bytes inside IDAT as well.
  const decoded=inflateSync(compressed,{maxOutputLength:expected,info:true}) as unknown as
    {buffer:Buffer;engine:{bytesWritten:number}};
  ensure(decoded.engine.bytesWritten===compressed.length);
  const raw=decoded.buffer;
  ensure(raw.length===expected);
  for(let i=0;i<expected;i+=stride) ensure(raw[i]!<=4);
  return {width,height};
}
