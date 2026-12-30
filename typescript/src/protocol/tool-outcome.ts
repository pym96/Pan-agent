import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { JsonObject, ToolResult } from "./canonical-protocol.ts";

// Only these literals can be projected as error diagnostics. The producer
// supplies a cause, never text to interpolate or a request to retry.
const errors = {
  invalid_input: ["input", "correct_arguments", "Check the tool's input schema."],
  tool_unavailable: ["input", "use_available_tool", "Choose a tool offered for this task."],
  scope_denied: ["policy", "stay_in_scope", "Use only the user's named files and public URLs. Do not guess alternatives."],
  permission_denied: ["policy", "stop", "Policy forbids this action."],
  approval_denied: ["policy", "stop", "The operator declined this action."],
  approval_unavailable: ["policy", "ask_operator", "This action requires approval."],
  approval_invalidated: ["policy", "ask_operator", "Authorization is no longer valid."],
  file_not_found: ["resource", "ask_for_path", "File missing. Ask for the correct path or contents before trying again."],
  repeated_read: ["resource", "stop", "No new evidence. Read skipped. Answer from earlier sources and state what is missing."],
  repeated_missing: ["resource", "ask_for_path", "Earlier missing file unchanged. Read skipped. Ask for the path or contents."],
  unsupported_target: ["resource", "check_target", "Target rejected. Use a permitted regular file."],
  file_error: ["resource", "check_target", "File operation failed. Check access and target."],
  edit_conflict: ["resource", "read_current_file", "Match unique non-overlapping text in the current file."],
  browser_unavailable: ["execution", "stop", "Browser unavailable. Offer the public link for manual copying. Do not retry."],
  browser_failed: ["execution", "stop", "Browser handoff uncertain. Check the browser or copy the link. Do not retry."],
  shell_exit: ["execution", "check_command", "Command exited unsuccessfully."],
  shell_timeout: ["execution", "check_command", "Command timed out."],
  shell_failed: ["execution", "check_command", "Shell execution failed."],
  steered: ["execution", "stop", "Skipped before execution. Follow the new user instruction."],
  cancelled: ["execution", "stop", "Operation cancelled."],
  synthetic_dns: ["policy", "ask_operator", "Synthetic DNS blocked. Check DNS, the macOS VPN route or trusted proxy, or supply the document."],
  proxy_failed: ["transport", "check_connection", "Trusted proxy failed. Check the local HTTPS proxy and port."],
  destination_denied: ["policy", "ask_operator", "Public destination denied. Ask the operator to check DNS or supply the document."],
  document_denied: ["policy", "check_source", "Document rejected. Check the public URL and document format."],
  rate_limited: ["upstream", "wait", "Upstream rate limit reached. Wait before another request."],
  http_forbidden: ["upstream", "check_source", "HTTP 403. Check public access."],
  http_error: ["upstream", "check_source", "Upstream HTTP request failed. Check the source."],
  transport_refused: ["transport", "check_connection", "Connection refused. Check the service and public URL."],
  transport_error: ["transport", "check_connection", "Public document request failed. Check connectivity."],
  transport_timeout: ["transport", "check_connection", "Public document request timed out."],
  mcp_unavailable: ["execution", "ask_operator", "Selected report unavailable."],
  mcp_tool_error: ["execution", "ask_operator", "Report tool failed."],
  mcp_rpc_error: ["execution", "ask_operator", "Report request failed."],
  mcp_call_uncertain: ["execution", "ask_operator", "Report call settlement unknown."],
  invalid_output: ["contract", "stop", "Tool returned invalid output."],
  tool_failed: ["unknown", "stop", "Unclassified tool failure."],
} as const;

export const browserReceipt = "Host launcher accepted the URL. Browser delivery and rendering are unverified. Do not retry.";
export type ToolErrorCode = keyof typeof errors;
type FailureEffect = "none" | "partial" | "unknown";
export function toolFailure(code: ToolErrorCode, effect: FailureEffect = "none") {
  if (typeof code !== "string" || !Object.hasOwn(errors, code) || !["none", "partial", "unknown"].includes(effect)) throw Error("invalid_tool_failure");
  const [category, action, explanation] = errors[code];
  const recovery = effect === "none" ? action : "verify_effects_before_retry";
  return {version: 1, kind: "failure", category, code, explanation, recovery, effect} as const;
}
type Failure = ReturnType<typeof toolFailure>;
type Data =
  | {kind: "content"}
  | {kind: "open_url"}
  | {kind: "read" | "write"; bytes: number}
  | {kind: "edit"; bytes: number; edits: number}
  | {kind: "bash"; exitCode: 0}
  | {kind: "web_fetch"; truncated: boolean; nextOffset?: number}
  | {kind: "page_reference"; offset: number};
export type ToolOutcome = Failure | {
  readonly version: 1; readonly kind: "success"; readonly data: Data;
  readonly effect: "none" | "committed" | "unknown"; readonly recovery: "continue";
};
export type ToolOutputKind = Exclude<Data["kind"], "page_reference">;

function requireOutput(valid: unknown): asserts valid {
  if (!valid) throw Error("invalid_tool_output");
}
function count(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

export const overviewNotice = "Repository overview only. For a specific document, ask for its exact public URL or text.";
export function licenseNotice(status: number, rateLimited: boolean): string {
  return "GitHub API HTTP " + status + (rateLimited ? " (rate limited)" : "") +
    "; retrieved the repository's default-branch LICENSE instead.";
}

const retries = ["connection reset", "timeout", "HTTP 502", "HTTP 503", "HTTP 504", "HTTP 429"] as const;
export type ReadEvidence = {
  attempts: number;
  sent?: number;
  redirects?: number;
  retry?: typeof retries[number];
  fallback?: 403 | 429;
  readme?: {
    raw:string; requestedUrl:string; offset:number; status:number; metadata:boolean; held?:true; apiWait?:number;
    failure?:ToolErrorCode | "prior" | "skipped";
  };
  waitSeconds?: number;
  deferred?: true;
};

type ReadmeRecovery = NonNullable<ReadEvidence["readme"]>;
export function readmeNotice(r:ReadmeRecovery, delivered = true) {
  const reason = "GitHub API HTTP " + r.status + (r.held ? " prior wait" : " rate limit");
  const source = r.failure === "prior" ? "Use earlier raw README" : r.failure ?
    "Raw README unavailable (" + r.failure + ")" : "Using default-branch README.md";
  const metadata = !r.metadata ? "Metadata unavailable." : delivered ? "Metadata retained." : "Metadata not returned.";
  return reason + ". " + source + ". " + metadata +
    (r.apiWait ? " API wait at least " + r.apiWait + "s." : "");
}

// A requested URL alone can include empty text or a redirect. Keep proof
// of actual nonblank source text separate from normal pagination references.
const rawPageKey = (raw:string, offset:number) => JSON.stringify(["raw",raw,offset]);

// A repository read has two separate outcomes. Metadata may be valid even
// when the fallback failed. A held target is never an HTTP attempt.
function readmeSummary(result:ToolResult, receipt:ReadEvidence, r:ReadmeRecovery, pages?:ReadonlyMap<string,string>) {
  const {attempts,sent,retry,redirects,deferred,waitSeconds} = receipt;
  requireOutput(r && typeof r === "object" && Object.keys(r).every(k=>
    ["raw","requestedUrl","offset","status","metadata","held","apiWait","failure"].includes(k)));
  const {raw,status,metadata,held,apiWait,failure} = r;
  const slug = typeof raw === "string" &&
    /^https:\/\/raw\.githubusercontent\.com\/([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?\/[a-zA-Z0-9_.-]{1,100})\/HEAD\/README\.md$/.exec(raw)?.[1];
  const skipped = failure === "prior" || failure === "skipped";
  const upstream = failure === "http_error" || failure === "http_forbidden" || failure === "rate_limited";
  const api = Number(metadata) + Number(!held);
  const rawAttempt = Number(!skipped && !deferred);
  requireOutput(slug && new URL(raw).href === raw && (status===403 || status===429) && typeof metadata==="boolean"
    && (held===undefined || held===true && apiWait)
    && (apiWait===undefined || count(apiWait) && apiWait>0)
    && (failure===undefined || skipped || upstream || ["transport_refused","transport_timeout","transport_error",
      "proxy_failed","document_denied","synthetic_dns","destination_denied","cancelled"].includes(failure))
    && (retry===undefined || !metadata && !held && retries.includes(retry))
    && (redirects===undefined || redirects===1 && failure==="destination_denied")
    && (deferred===undefined || deferred===true && waitSeconds)
    && (waitSeconds===undefined || upstream && count(waitSeconds) && waitSeconds>0)
    && attempts===api + Number(!!retry) + rawAttempt
    && (sent===undefined || count(sent) && sent<=attempts && sent>=api + Number(!!retry?.startsWith("HTTP ")) +
      Number(!!redirects || !failure || upstream && !deferred))
    && result.outcome?.effect==="none");
  const metadataSource = "https://api.github.com/repos/" + slug;
  const matches = (target:unknown) => target===metadataSource+"/readme" && !metadata ||
    typeof target==="string" && target.replace(/\/$/,"").replace(/\.git$/i,"")==="https://github.com/"+slug;
  // Failed reads have no body to establish the source. Require an independent
  // target binding before projecting their optional diagnostics.
  const bound = r.requestedUrl !== undefined || r.offset !== undefined;
  if (bound) requireOutput(matches(r.requestedUrl) && count(r.offset));
  if (failure==="prior") requireOutput(bound && (!pages || pages.has(rawPageKey(raw,r.offset))));
  if (result.outcome.kind==="success") {
    const block = result.content[0];
    requireOutput(result.outcome.data.kind==="web_fetch" && block?.type==="text");
    const page = JSON.parse(block.text);
    requireOutput(matches(page.requestedUrl) && (r.requestedUrl===undefined || r.requestedUrl===page.requestedUrl)
      && page.retry===retry && page.attempts===attempts && page.sent===sent
      && page.notice===readmeNotice(r) && page.source===(failure ? metadataSource : raw)
      && (!failure || metadata && !page.truncated && page.untrustedDocument.includes("Metadata: "+metadataSource))
      && page.scope===undefined && page.untrustedDocument.trim()
      && (metadata && !failure ? typeof page.untrustedMetadata==="string" &&
        page.untrustedMetadata.includes("Metadata: "+metadataSource) : page.untrustedMetadata===undefined));
  } else requireOutput(failure && result.outcome.code===(skipped ? "rate_limited" : failure));
  const text = ["attempts="+attempts, sent!==undefined && "GETs="+sent, retry && "retry after "+retry,
    "README fallback", (bound || !result.isError) && raw, readmeNotice(r,!result.isError), deferred && "prior wait active",waitSeconds && "wait at least "+waitSeconds+"s"]
    .filter(Boolean).join(" · ");
  let degradation = metadata ? "Using raw README" : "Raw README · metadata unavailable";
  if (failure) degradation = !result.isError ? "Metadata only" :
    failure==="prior" ? "Earlier README available" : "README unavailable";
  return {text,waitSeconds,degradation};
}

// Only these typed fields may reach model diagnostics and replay. Missing
// receipts are normal in older archives. Reject contradictory new records.
export function readSummary(result: ToolResult, pages?:ReadonlyMap<string,string>) {
  const receipt = (result.details as JsonObject | undefined)?.webRead;
  if (receipt === undefined || result.toolName !== "web_fetch" || !result.outcome) return;
  requireOutput(receipt && typeof receipt === "object" && !Array.isArray(receipt));
  const evidence = receipt as ReadEvidence;
  if (evidence.readme !== undefined) {
    requireOutput(Object.keys(receipt).every(k=>["attempts","sent","retry","redirects","waitSeconds","deferred","readme"].includes(k)));
    return readmeSummary(result,evidence,evidence.readme,pages);
  }
  const {attempts, sent, retry, redirects, fallback, waitSeconds, deferred} = evidence;
  const outcome = result.outcome;
  const upstream = outcome.kind === "failure" && outcome.category === "upstream";
  requireOutput(Object.keys(receipt).every(k=>["attempts","sent","retry","redirects","fallback","waitSeconds","deferred"].includes(k))
    && (outcome.kind!=="failure" || outcome.code!=="repeated_read" ||
        attempts===0 && sent===0 && !deferred && !waitSeconds)
    && count(attempts) && attempts <= 3 && (attempts > 0 || result.isError)
    && (attempts !== 3 || !!retry && !!fallback)
    && (retry === undefined || attempts >= 2 && retries.includes(retry))
    && (fallback === undefined || retry !== "HTTP 429" && (fallback === 403 || fallback === 429) && attempts === (retry ? 3 : 2))
    && (redirects === undefined || !fallback && count(redirects) && redirects > 0 && redirects <= 6)
    && (deferred === undefined || deferred === true && !!waitSeconds && !fallback)
    && (attempts !== 0 || outcome.kind === "failure" &&
        (deferred || ["cancelled","permission_denied","transport_timeout","repeated_read"].includes(outcome.code)))
    && (sent === undefined || count(sent) && (result.isError || sent > 0) && sent >= (redirects ?? 0) && sent <= attempts + (redirects ?? 0))
    && (waitSeconds === undefined || upstream && count(waitSeconds) && waitSeconds > 0)
    && outcome.effect === "none");
  const compound = attempts === 2 && !retry && !fallback;
  requireOutput(!compound || !redirects && !deferred);
  if (sent !== undefined) {
    // HTTP statuses require an origin GET. Connection failure and timeout
    // can occur before a send. Holding an existing wait sends no final GET.
    const prior = Number(!!retry?.startsWith("HTTP ")) + Number(!!fallback || compound) + (redirects ?? 0);
    const final = Number(outcome.kind === "success" || upstream && !deferred);
    const beforeWait = Number(!!deferred && !redirects && attempts > 0);
    requireOutput(sent >= prior + final + beforeWait);
  }
  if (result.outcome.kind === "success") {
    const block = result.content[0];
    requireOutput(result.outcome.data.kind === "web_fetch" && block?.type === "text");
    const page = JSON.parse(block.text);
    requireOutput(page.retry === retry && page.attempts === (retry ? attempts : undefined));
    const license = /^https:\/\/api\.github\.com\/repos\/([^/?#]+\/[^/?#]+)\/license$/.exec(page.requestedUrl);
    if (fallback !== undefined) {
      requireOutput(license && page.source === "https://raw.githubusercontent.com/" + license[1] + "/HEAD/LICENSE"
        && [true,false].some(limited=>page.notice === licenseNotice(fallback, limited)));
    } else requireOutput(page.notice === undefined || page.notice === overviewNotice);
    requireOutput(compound === (page.notice === overviewNotice));
  }
  const text = ["attempts=" + attempts, sent !== undefined && "GETs=" + sent,
    retry && "retry after " + retry, fallback && "LICENSE fallback after HTTP " + fallback,
    redirects && "redirects=" + redirects, deferred && "prior wait active", waitSeconds !== undefined && "wait at least " + waitSeconds + "s"]
    .filter(Boolean).join(" · ");
  return {text, waitSeconds, degradation:undefined};
}

export function bashResultText(stdout: string, stderr: string, status: string, code: number | null, signal: string | null): string {
  return [stdout, stderr, `[bash status=${status} exit_code=${code} signal=${signal ?? "none"}]`].filter(Boolean).join("\n");
}

export function pageReferenceText(requestedUrl: string, offset: number, nextOffset: number | undefined, prefix: boolean): string {
  const action = nextOffset !== undefined ? "Use the same URL with offset " + nextOffset + " to continue."
    : prefix ? "End of the available GitHub README prefix." : "End of document.";
  return JSON.stringify({requestedUrl, offset, nextOffset,
    notice:"Already read this page in this task. Use the earlier result. " + action});
}

// The original text stays in content exactly once. The typed summary is
// derived from the declared schema, never inferred from a custom tool name.
function outputData(kind: ToolOutputKind, result: ToolResult, args?: JsonObject): Data {
  requireOutput(result.content.length > 0);
  if (kind === "content") return {kind};
  const block = result.content[0];
  requireOutput(result.toolName === kind && block?.type === "text" && result.content.length === 1);
  const d = result.details as JsonObject | undefined;
  if (kind === "open_url") {
    requireOutput(d?.status === "launcher_accepted" && block.text === browserReceipt);
    return {kind};
  }
  if (kind === "web_fetch") {
    const page = JSON.parse(block.text);
    requireOutput(typeof page.requestedUrl === "string" && (!args || page.requestedUrl === args.url));
    if (page.nextOffset !== undefined) requireOutput(count(page.nextOffset) && page.nextOffset > Number(args?.offset ?? 0));
    if (!d) {
      requireOutput(d === undefined && typeof page.notice === "string" && count(page.offset)
        && page.untrustedDocument === undefined && (!args || page.offset === (args.offset ?? 0)));
      return {kind: "page_reference", offset: page.offset};
    }
    requireOutput(typeof page.untrustedDocument === "string" && typeof page.source === "string" && page.source === d.source
      && typeof d.transport === "string" && typeof page.truncated === "boolean" && page.truncated === d.truncated
      && page.truncated === (page.nextOffset !== undefined || page.scope === "GitHub README prefix only")
      && (page.notice === undefined || typeof page.notice === "string"));
    return {kind, truncated: page.truncated, ...(page.nextOffset === undefined ? {} : {nextOffset: page.nextOffset})};
  }
  const audit = d?.authorization as JsonObject | undefined;
  requireOutput(d && audit && audit.callId === result.toolCallId && audit.tool === kind && typeof audit.workspace === "string");
  if (kind === "bash") {
    requireOutput(d.cwd === audit.workspace && d.spawned === true && d.exitCode === 0 && d.signal === null && d.status === "completed"
      && typeof d.stdout === "string" && typeof d.stderr === "string" && typeof d.command === "string"
      && (!args || d.command === args.command));
    if (audit.reason === "host_fallback_operation") {
      const boundary = d.boundary as JsonObject | undefined;
      requireOutput(boundary?.executionMode === "host-fallback" && boundary.callId === result.toolCallId &&
        d.command === "pwd" && d.executable === "/bin/pwd" && d.stderr === "" &&
        d.stdout === d.cwd + "\n" && block.text === d.stdout.trimEnd());
    } else requireOutput(block.text === bashResultText(d.stdout, d.stderr, "completed", 0, null));
    return {kind, exitCode: 0};
  }
  if (args) requireOutput(typeof args.path === "string" && d.path === resolve(audit.workspace, args.path));
  const effects = d.effects as JsonObject | undefined;
  requireOutput(typeof d.path === "string" && d.path.length > 0 && count(d.bytes) && effects &&
    Array.isArray(effects.directories) && effects.directories.every(p => typeof p === "string") &&
    typeof effects.fileCreated === "boolean" && d.status === undefined);
  if (kind === "read") requireOutput(d.bytes === Buffer.byteLength(block.text) &&
    effects.contentWritten === false && !effects.fileCreated && effects.directories.length === 0);
  else {
    requireOutput(effects.contentWritten === true);
    if (kind === "write") requireOutput(!args || typeof args.content === "string" &&
      d.bytes === Buffer.byteLength(args.content) && block.text === `Wrote ${d.bytes} bytes to ${args.path}`);
    else {
      requireOutput(kind === "edit" && count(d.edits) && d.edits > 0 && (!args ||
        Array.isArray(args.edits) && d.edits === args.edits.length && block.text === `Applied ${d.edits} edit(s) to ${args.path}`));
      return {kind, bytes: d.bytes, edits: d.edits};
    }
  }
  return {kind, bytes: d.bytes};
}

export function toolSuccess(kind: ToolOutputKind, result: ToolResult, args?: JsonObject): ToolOutcome {
  const data = outputData(kind, result, args);
  const effect = kind === "write" || kind === "edit" ? "committed"
    : kind === "bash" || kind === "content" || kind === "open_url" ? "unknown" : "none";
  return {version: 1, kind: "success", data, effect, recovery: "continue"};
}

/** Rebuild reference eligibility from paired v1 successes, including on import. */
export function validatePageHistory(result: ToolResult, args: JsonObject, references: Map<string, string>): void {
  const data = result.outcome?.kind === "success" ? result.outcome.data : undefined;
  const recovery = result.toolName === "web_fetch"
    ? ((result.details as JsonObject | undefined)?.webRead as ReadEvidence | undefined)?.readme : undefined;
  if (recovery?.requestedUrl !== undefined) {
    requireOutput(typeof args.url==="string" && new URL(args.url).href===recovery.requestedUrl &&
      (args.offset ?? 0)===recovery.offset);
    if (recovery.failure==="prior") requireOutput(references.has(rawPageKey(recovery.raw,recovery.offset)));
  }
  if (data?.kind !== "web_fetch" && data?.kind !== "page_reference") return;
  const block = result.content[0];
  const offset = args.offset ?? 0;
  requireOutput(block?.type === "text" && typeof args.url === "string" && count(offset));
  const url = new URL(args.url).href;
  const key = JSON.stringify([url, offset]);
  if (data.kind === "page_reference") requireOutput(references.get(key) === block.text);
  else {
    const page = JSON.parse(block.text);
    requireOutput(page.requestedUrl === url);
    if (recovery && !recovery.failure) {
      readSummary(result); // validate source provenance before indexing the raw alias
      references.set(JSON.stringify([recovery.raw,offset]), pageReferenceText(recovery.raw,offset,data.nextOffset,false));
      references.set(rawPageKey(recovery.raw,offset),result.toolCallId);
    } else if (page.source===url && url.startsWith("https://raw.githubusercontent.com/") && page.untrustedDocument.trim()) {
      references.set(rawPageKey(url,offset),result.toolCallId);
    }
    references.set(key, pageReferenceText(url, offset, data.nextOffset, data.truncated));
  }
}

export function validateToolOutcome(result: ToolResult, args?: JsonObject): void {
  const value = result.outcome;
  if (value === undefined) return; // v0 stored context
  requireOutput(result.isError === (value.kind === "failure"));
  const expected = value.kind === "failure" ? toolFailure(value.code, value.effect)
    : toolSuccess(value.data.kind === "page_reference" ? "web_fetch" : value.data.kind, result,
      // Document validation canonicalizes the supplied URL before execution.
      result.toolName === "web_fetch" ? undefined : args);
  // Previously sealed v1 records used this exact pre-VPN operator hint.
  if (value.kind === "failure" && value.code === "synthetic_dns" &&
      isDeepStrictEqual(value,{...expected,explanation:"Synthetic DNS blocked. Check DNS or supply the document. For HTTPS on macOS, check the static loopback proxy and retry."})) return;
  requireOutput(isDeepStrictEqual(value, expected));
}

// Preserve the existing public command result, separate from the diagnostic.
// Require agreement with the native producer's exact public format. Never
// forward arbitrary error content, authorization metadata or exception text.
function shellOutput(result: ToolResult, failure: Failure): string {
  if (result.toolName !== "bash" || failure.code !== "shell_exit" || failure.effect !== "unknown") return "";
  const d = result.details as JsonObject | undefined;
  const block = result.content[0];
  if (block?.type !== "text" || d?.status !== "failed" || d.spawned !== true || d.signal !== null ||
      !count(d.exitCode) || d.exitCode === 0 || d.exitCode > 255 ||
      typeof d.stdout !== "string" || typeof d.stderr !== "string") return "";
  if (bashResultText(d.stdout, d.stderr, "failed", d.exitCode, null) !== block.text) return "";
  const text = block.text.length <= 4096 ? block.text
    : block.text.slice(0, 2048) + "\n[truncated]\n" + block.text.slice(-2048);
  return ` exit_code=${d.exitCode}\nuntrusted_command_output=${JSON.stringify(text)}`;
}

/** Also handle legacy errors imported from a checkpoint. */
export function modelToolError(result: ToolResult): string {
  const failure = result.outcome?.kind === "failure"
    ? toolFailure(result.outcome.code, result.outcome.effect) : toolFailure("tool_failed", "unknown");
  const {code, category, effect, recovery, explanation} = failure;
  const hint = result.toolName === "open_url" ? "No retry. Offer a public link to copy instead. " : result.toolName === "mcp_report" && code === "tool_unavailable" ? "Tool mcp_report not found. "
    : result.toolName === "mcp_report" && code === "invalid_input" ? "mcp_report expects {}. " : "";
  let read = "";
  try { read = readSummary(result)?.text ?? ""; } catch { /* A malformed optional receipt cannot supply model guidance. */ }
  return `${hint}${code} [${category}] ${explanation} effect=${effect} recovery=${recovery}` + shellOutput(result, failure) + (read ? " " + read : "");
}
