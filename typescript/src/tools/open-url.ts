import { execFile } from "node:child_process";
import { isIP } from "node:net";
import { userInfo } from "node:os";
import { promisify } from "node:util";
import type { AgentTool, AgentToolExecutionResult } from "../protocol/agent-tool.ts";
import { browserReceipt, toolFailure } from "../protocol/tool-outcome.ts";
import { authorizationError, AuthorizationFailure, invocationAuthority } from "../runtime/authorization.ts";
import { publicAddress } from "../sandbox/native/network.ts";
import { publicReadBoundary } from "../runtime/repository-overview.ts";

// Validate syntax and literal destinations only. A separate browser process
// chooses its own resolver, redirects, cookies and network routes.
function publicLink(value:unknown):string | undefined {
  if (typeof value !== "string" || value.length > 4096 ||
      /[\s\\\p{C}]|%(?![0-9a-f]{2})/iu.test(value)) return;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || /[@%]/.test(authority)) return;
  try {
    if (/[\\\p{C}]/u.test(decodeURIComponent(value))) return;
    const url = new URL(value);
    // Reject empty/ambiguous ports, encoded or noncanonical hosts and
    // alternative numeric spellings, including integer IPv4.
    const defaultPort = url.protocol === "https:" ? "443" : "80";
    const raw = authority.toLowerCase();
    if (url.port === "0" || url.href.length > 4096 ||
        (raw !== url.host && (url.port || raw !== url.hostname + ":" + defaultPort))) return;
    const host = url.hostname.replace(/^\[|\]$/g,"");
    if (isIP(host)) return publicAddress(host) ? url.href : undefined;
    if (host.length > 253 || !host.includes(".") ||
        /(?:^|\.)(?:local|localhost|internal|home\.arpa|lan|onion)$/.test(host) ||
        !host.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) return;
    return url.href;
  } catch { return; }
}

const execute = promisify(execFile);
type Launcher = (file:string, args:string[], options:{
  signal:AbortSignal; env:NodeJS.ProcessEnv; cwd:string; shell:false; timeout:number;
}) => Promise<unknown>;

function desktopEnv():NodeJS.ProcessEnv {
  const env:NodeJS.ProcessEnv = {PATH:"/usr/bin:/bin", HOME:userInfo().homedir};
  if (process.platform === "linux") {
    for (const key of ["DISPLAY","WAYLAND_DISPLAY","XDG_RUNTIME_DIR","DBUS_SESSION_BUS_ADDRESS","XAUTHORITY"])
      if (process.env[key]) env[key]=process.env[key];
  }
  return env;
}

export function createOpenUrl(workspace:string, boundary:()=>unknown, launch:Launcher=execute):AgentTool {
  const invalid = "Use one public HTTP(S) link without credentials. Offer a link to copy instead of retrying.";
  return {
    name:"open_url", outputKind:"open_url",
    description:"Only when the user asks to open a page, hand a public HTTP(S) URL to the host browser once per destination per task. Outside the sandbox. Never use Shell to open links. If refused or unavailable, offer the link to copy. Never retry or claim rendering.",
    parameters:{type:"object",properties:{url:{type:"string",maxLength:4096}},required:["url"],additionalProperties:false},
    validate(args) {
      const url = Object.keys(args).length===1 && publicLink(args.url);
      return url ? {ok:true,value:{url}} : {ok:false,error:invalid};
    },
    async execute({arguments:args,signal,toolCallId}): Promise<AgentToolExecutionResult> {
      const link = Object.keys(args).length===1 && publicLink(args.url);
      if (!link) return {content:[{type:"text",text:invalid}],isError:true,failure:toolFailure("invalid_input")};
      const active = boundary();
      const platform = process.platform;
      if (!publicReadBoundary(active) || (platform!=="darwin" && platform!=="linux")) {
        const failure = toolFailure("browser_unavailable");
        return {content:[{type:"text",text:failure.explanation}],isError:true,failure};
      }
      const authority = invocationAuthority();
      let authorization;
      try {
        authorization = await authority.authorizeLink(workspace,"open_url",toolCallId,{url:link},signal);
        if (boundary()!==active || publicLink(link)!==link) throw new AuthorizationFailure("approval_invalidated");
        authority.assertCurrent(authorization,signal);
      } catch(error) {return authorizationError(error);}
      try {
        // No application selector, interpolated command, workspace cwd, PATH
        // lookup or inherited BROWSER, library path, provider keys or hooks.
        await launch(platform==="darwin" ? "/usr/bin/open" : "/usr/bin/gio",
          platform==="darwin" ? [link] : ["open",link],
          {cwd:"/",env:desktopEnv(),shell:false,signal,timeout:10000});
        return {content:[{type:"text",text:browserReceipt}],details:{authorization,status:"launcher_accepted"}};
      } catch {
        const failure=toolFailure("browser_failed","unknown");
        return {content:[{type:"text",text:failure.explanation}],isError:true,failure,details:{authorization}};
      }
    },
  };
}
