import type { TuiOptions } from "./tui.ts";

export const hostWarning = "WARNING · FULL ACCESS · no sandbox. Shell runs as your host user without approval and can access protected files, other directories and the network. Browser launches do not prompt. Exit to revoke.";
export const modeHelp = "Choose at launch with --mode adaptive (default), strict (ask each time), auto (sandboxed Shell without prompts) or full-access (unsandboxed host). :details shows current limits.";

export function modeDetails(options:TuiOptions):string[] {
  const {mode,executionMode,deniedTools=[],session} = options;
  if (!mode) return [];
  const full=mode==="full-access";
  const fallback=options.fallback?.status;
  if (fallback) return [fallback,"Only reviewed workspace files and exact pwd. Each call asks. No browser or web reads."];
  const offline=executionMode?.endsWith("offline");
  const lines=[
    "Session mode: "+mode+" · "+(full?"HOST":"native sandbox")+" · expires on exit",
    full ? hostWarning : mode==="strict" ? "Approve each model tool action separately. Shell trust and host fallback disabled."
      : mode==="auto" ? "Shell and ordinary workspace files run without prompts. No host fallback."
      : session.shellTrusted ? "Shell trusted for this session. :trust off revokes Shell trust." : "Shell asks before execution. Ordinary existing files run without prompts.",
    full ? "Direct file checks, retrieval and report approvals remain. Shell is not constrained by these checks."
      : "Shell children stay sandboxed. Sensitive and outside files denied. Retrieval disabled.",
    offline ? "Offline. Web reads and browser disabled." : "Bounded public HTTP(S) GET. Browser: "+(mode==="strict" || deniedTools.includes("open_url") ? "disabled." : full ? "host, automatic." : "host, confirm exact link once."),
  ];
  if (deniedTools.length)lines.push("Denied tools: "+deniedTools.join(", "));
  if (options.commandDenyCount)lines.push("Shell deny patterns: "+options.commandDenyCount);
  if (options.reportNotice)lines.push(options.reportNotice);
  return lines;
}
