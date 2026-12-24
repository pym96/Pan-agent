// Preload in the installed process only. Intercept desktop handoffs before
// importing Pan. Never invoke an actual browser or a model service.
import child from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { appendFileSync } from "node:fs";
import { promisify } from "node:util";

const original=child.execFile;
function intercept(file, args, options, callback) {
  if (file !== "/usr/bin/open" && file !== "/usr/bin/gio")
    return original(file,args,options,callback);
  appendFileSync(process.env.PAN_LAUNCH_LOG,JSON.stringify({file,args,cwd:options.cwd,
    shell:options.shell,envKeys:Object.keys(options.env)})+"\n");
  const failure=args.at(-1).includes("/failed") ? Error("private-launcher-canary") : null;
  callback(failure,"","");
}
const stub=promisify(intercept);
const real=promisify(original);
intercept[promisify.custom]=(file,...args)=>
  file==="/usr/bin/open"||file==="/usr/bin/gio" ? stub(file,...args) : real(file,...args);
child.execFile=intercept;
syncBuiltinESMExports();

await import("./mcp-tui-model.mjs");
