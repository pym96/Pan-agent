import { decodeTaskInput, maxSkills } from "../input/task-envelope.ts";
import { documentUrl, Denied, DocumentDenied, DeferredRead, SyntheticDnsDenied, type ObserveRead, ProxyTransportError, UpstreamHttpError, validRepository, type RepositoryPart } from "../sandbox/native/network.ts";
import { EMPTY_USAGE, type KernelRunResult } from "./agent-kernel.ts";

export type RepositoryRead = (slug: string, part: RepositoryPart, signal: AbortSignal, observe?: ObserveRead) => Promise<Buffer>;
interface ComparisonScope {
  readonly skillReview?: true;
  readonly files: ReadonlySet<string>;
  readonly urls: ReadonlySet<string>;
  // Count operator links separately from extra permitted repository endpoints.
  readonly suppliedUrls: ReadonlySet<string>;
}
export interface RepositoryQuestion { slug?: string; problem?: string; modelRead?: true; comparison?: ComparisonScope; }
const usage = "Use /repo https://github.com/OWNER/REPO with the public repository root URL, without credentials, a query or a fragment.";

// Only operator submissions reach this router. Recognizable instructions to change local code
// remain coding tasks; a question about a linked repo cannot inherit local tools from the last turn.
const codingVerb = /(?:^|\b(?:please|kindly|can you|could you|would you|help me|want you to|and|then|use it to)\s+)(?:implement|fix|refactor|build|create|add|modify|update|edit|write|save|remove|delete|install|clone|run|execute|test|patch|port|integrate|replace|commit)\b/i;
const chineseCoding = /(?:^|请|帮我|然后|并且|并)(?:在本地|在当前项目|用它)?(?:实现|修复|重构|编写|修改|创建|安装|克隆|删除|运行|添加)/;
const overviewWords = /\b(?:overview|summari[sz]e|summary|describe|explain|review|tell me about|tell me more|how about|what about|what (?:is|does)|what can you tell me|thoughts on)\b|介绍|总结|概述|分析|怎么看|怎么样|做什么|是干什么/i;
const questionWords = /许可证|授權條款|許可證|开源协议|授权协议|^(?:what|how|where|when|why|who|which|does|is|are|has|can|could|would|should)\b|[?？]|[吗么呢]|有没有|能否|如何|是否|为什么/i;

// Normalize how the overview is requested, then match its subject. Any remaining
// topic (license, API behavior, etc.) belongs to the model's read-only turn.
function broadOverview(words: string): boolean {
  const subject = words.toLowerCase()
    .replace(/^(?:(?:hey|hi)[, ]+)?(?:(?:could|can|would|will) you |(?:i(?:'d| would) like(?: to get)? |i want ))?/, "")
    .replace(/^(?:please |kindly )/, "")
    .replace(/\b(?:in (?:plain english|brief|a few (?:words|sentences)|simple terms)|at a (?:glance|high level)|for me)\b/g, " ")
    .replace(/^(?:(?:give|show|provide|write)(?: (?:me|us))? )/, "")
    .replace(/\b(?:a|an|the|very|quick|quickly|brief|briefly|short|concise|simple|basic|general|overall|high[- ]level|detailed|little|broad|plain[- ]english)\b/g, " ")
    .replace(/(?:[, ]+please|[, ]+thanks)$/, "")
    .replace(/[,\s]+/g, " ").trim();
  const overview = /^(?:overview|summary|description|review)(?: (?:of|on|about))?(?: (?:this |that )?(?:public )?(?:github )?(?:repository|repo|project))?$/;
  const explain = /^(?:summari[sz]e|describe|explain|review|tell me (?:more )?about|what can you tell me about|how about|what about|thoughts on|tell me more)(?: (?:this|that))?(?: (?:public )?(?:github )?(?:repository|repo|project))?$/;
  const purpose = /^what (?:is(?: (?:this|that))?(?: (?:repository|repo|project))?(?: about)?|does (?:(?:this |that )?(?:repository|repo|project) )?do)$/;
  const chinese = /^(?:请|能否|可以|能不能)?(?:帮我)?(?:简单|简要|大致|详细)?(?:介绍|总结|概述|分析)(?:一下)?(?:这个|该)?(?:仓库|项目)?(?:吗)?$|^(?:这个|该)(?:仓库|项目)(?:是做什么的|是干什么的|怎么样)$/;
  return overview.test(subject) || explain.test(subject) || purpose.test(subject) || chinese.test(subject);
}

// Only delimiters outside the URL can end it. Keep all punctuation in
// unquoted URL tokens. Balance a surrounding pair such as Markdown's (URL)
// independently of any parenthesized expressions in the query.
const wrappers = new Map([
  ['"', '"'], ["'", "'"], ["\x60", "\x60"], ["“", "”"], ["‘", "’"],
  ["<", ">"], ["(", ")"], ["（", "）"], ["[", "]"], ["「", "」"],
]);
function referenceSources(prompt: string): {links: string[]; marked: string} {
  const links: string[] = [];
  const scheme = /https?:\/\//gi;
  let start = 0, marked = "";
  for (let match; (match = scheme.exec(prompt));) {
    const opening = prompt[match.index-1] ?? "";
    const closing = wrappers.get(opening);
    let depth = 1;
    let end = scheme.lastIndex;
    while (end < prompt.length && !/\s/u.test(prompt[end]!)) {
      const char = prompt[end]!;
      if (char === closing) {
        // A quote inside e.g. 'https://example.org/?q=O'Reilly' is data.
        if (opening === closing && end+1 < prompt.length && !/[\s,.;:!?，。；：！？)\]]/u.test(prompt[end+1]!)) {
          end++;
          continue;
        }
        if (--depth === 0) break;
      } else if (closing && char === opening) depth++;
      end++;
    }
    const paired = depth === 0;
    links.push(prompt.slice(match.index,end));
    marked += prompt.slice(start, paired ? match.index-1 : match.index).replace(/\0/g," ") + " \0 ";
    start = scheme.lastIndex = paired ? end+1 : end;
  }
  marked += prompt.slice(start).replace(/\0/g," ");
  return {links, marked:marked.trim()};
}

const comparison = /\b(?:compar(?:e|ing|ison|ed|isons)|contrast|versus|vs|diff|differ(?:s|ent|ences?|entiate)?|similar(?:ities)?|same|match(?:es)?|align(?:s)?|discrepanc(?:y|ies)|consisten(?:t|cy)|stack up)\b|比较|对比|对照|区别|差异|差别|差距|相比|不同|相同|相似|一样|一致/i;
// An @ sign describes the spelling of a reference, never its source. Require
// an adjacent local qualifier or a direct comparison operand opposite a URL.
const localQualifier = /(?:(?:^|[\s,:;("“])(?:local|workspace)(?:\s+(?:file|document|path|copy|version|skill|named|called)){0,3}|(?:本地|工作区|当前目录)(?:的|中的|里的)?(?:文件|文档|路径|技能)?)[\s:：]*$/i;
const bareSubject = /^(?:(?:please\s+)?(?:compare|contrast|write (?:a )?(?:brief )?comparison of|(?:what (?:is|are) the )?differences? between|how does|is|does)|请?(?:对比|比较|对照))?\s*$/i;
const pairedBeforeUrl = /^\s*(?:(?:compares?\s+)?(?:with|to)|vs\.?|and|against|versus|differ(?:s|ent)?\s+from|consistent with|matches?|和|与|跟|同|相比)\s*\0[\s.?!，。！？]*$/i;
const pairedAfterUrl = /^(?:compare|contrast|请?(?:对比|比较|对照))\s*\0\s*(?:with|to|vs\.?|and|against|versus|和|与|跟)\s*$/i;
function comparisonFiles(words: string): Set<string> {
  const files = new Set<string>();
  const tokens = /["\x60“]([^"\x60“”\r\n]+)["\x60”]|[^\s,;:!?，。；：！？、"'“”‘’()\[\]<>「」\x60]+/gu;
  const candidates: {path:string; start:number; end:number; mention:boolean}[] = [];
  for (const token of words.matchAll(tokens)) {
    const label = token[1] ?? token[0];
    const prefix = token[1] ? "" : label.match(/^(?:请)?(?:对比|比较|对照)?(?:本地的?|工作区的?)?(?=[@a-zA-Z.])/u)?.[0] ?? "";
    const raw = token[1] ?? label.slice(prefix.length).replace(/(?:和|与|跟|的区别|的差异)$/u,"").replace(/\.$/,"");
    const mention = raw.startsWith("@");
    let path = (mention ? raw.slice(1) : raw).replace(/^\.\//,"");
    if (!path || !/^[\p{L}\p{N}_.+/ -]+$/u.test(path)) continue;
    if (mention && path.endsWith("/")) path += "SKILL.md";
    else if (mention && /^[\w-]+$/u.test(path) && /skill/i.test(words)) path = ".agents/skills/" + path + "/SKILL.md";
    else if (!path.includes("/") && !/\.[a-zA-Z][\w-]*$/.test(path) && !/^(?:README|LICENSE|Makefile)$/i.test(path)) continue;
    if (path.split("/").some(part => !part || part === "." || part === "..")) continue;
    const start = token.index + prefix.length;
    const end = start + (token[1] ? token[0].length : raw.length);
    if (localQualifier.test(words.slice(0,start))) files.add(path);
    candidates.push({path,start,end,mention});
  }
  const first = candidates[0], last = candidates.at(-1);
  if (!first || !last || !comparison.test(words)) return files;
  const before = words.slice(0,first.start);
  const after = words.slice(last.end);
  if (candidates.length === 1) {
    if ((bareSubject.test(before) && pairedBeforeUrl.test(after)) ||
        (pairedAfterUrl.test(before) && /^[\s.?!，。！？]*$/.test(after))) files.add(first.path);
  } else {
    // Preserve a coordinated list like "本地的 @.agents/skills/foo/ and
    // @bar\r 和 URL ...". Any intervening source description breaks the list.
    const coordinated = candidates.every(({mention,start}, i) => mention &&
      (i === 0 || /^\s*(?:and|,|，|和|与|、)\s*$/i.test(words.slice(candidates[i-1]!.end,start))));
    const skillList = candidates.every(({path}) => path.endsWith("/SKILL.md"));
    if (coordinated && (localQualifier.test(before) || (skillList && bareSubject.test(before))) &&
        /^\s*(?:with|against|to|vs\.?|和|与|跟)\s*\0/i.test(after)) {
      for (const {path} of candidates) files.add(path);
    }
  }
  return files;
}

// A mention can suggest a search, never grant a read. Skip URL tokens,
// emails, ordinary filenames and explicit references to remote skills.
export function skillRequests(prompt:string):string[]{
  if(!prompt.includes("@"))return [];
  const {links,marked}=referenceSources(prompt);
  const explicit=/@(?:skill:|(?:\.\/)?\.agents\/skills\/)|skill|技能/i.test(marked);
  const remote=/\b(?:remote|upstream)\b|远程|远端|\b(?:in|from|of)\s+\0/i.test(marked);
  const local=/\b(?:local|workspace)\b|本地|工作区/i.test(marked);
  const compared=comparison.test(marked) && links.length>0;
  const names=new Set<string>();
  const tokens=/(?:^|[\s,，、(（"'\x60“‘「]|本地的?|比较|对比|对照|和|与|跟)@(?:(skill:|(?:\.\/)?\.agents\/skills\/))?([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?:\/(?:SKILL\.md)?)?(?=$|[\s,;:!?，。；：！？、"'\x60”’)）」]|\.(?:\s|$)|和|与|跟|的)/gu;
  for(const match of marked.matchAll(tokens)){
    if(match[1]!=="skill:"){
      if(!local && remote)continue;
      if(!match[1] && !explicit && !compared)continue;
      if(!match[1] && /^(?:README|LICENSE|Makefile)$/i.test(match[2]!))continue;
    }
    names.add(match[2]!);
    if(names.size>maxSkills)break;
  }
  return [...names];
}

// Construct the complete comparison target set before any model or tool runs.
// Queried URLs and individual document endpoints are literal targets only.
function comparisonUrls(links: readonly string[], questionMark?: string): Set<string> {
  const urls = new Set<string>();
  for (const link of links) {
    const url = documentUrl(link);
    urls.add(link);
    urls.add(url.href);
    const root = link === questionMark ? url.href.slice(0,-1) : url.href;
    const slug = root.match(/^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/?$/i)?.[1]?.replace(/\.git$/i, "");
    if (!slug || !validRepository(slug)) continue;
    const api = "https://api.github.com/repos/" + slug;
    urls.add("https://github.com/" + slug);
    urls.add(api);
    urls.add(api + "/readme");
    urls.add(api + "/license");
    urls.add("https://raw.githubusercontent.com/" + slug + "/HEAD/LICENSE");
  }
  return urls;
}

// An extra hint for the unprompted host mode and explicit open questions.
// Never inspect attachment bodies or URLs for intent. Consent is checked separately.
export function requestsBrowser(task:string):boolean {
  const {marked}=referenceSources(decodeTaskInput(task)?.prompt??task);
  if (comparison.test(marked) || /\b(?:do not|don['’]t|never|without|not)\b|不要|别|禁止|无需/i.test(marked))return false;
  return /\bopen\b(?![- ](?:source|issues?\b|pull request))|\blaunch (?:the |my )?browser\b|打开|打開|在浏览器中|在瀏覽器中/i.test(marked);
}

export function repositoryQuestion(task: string): RepositoryQuestion | undefined {
  const attached = decodeTaskInput(task);
  const prompt = (attached?.prompt ?? task).trim();
  const explicit = /^\/repo(?:\s|$)/i.test(prompt);
  const {links,marked} = referenceSources(prompt);
  if(attached?.version===2){
    // Review is always read-only, including when every choice was skipped
    // or the prompt also contains coding verbs. Bodies cannot introduce URLs.
    try {
      const suppliedUrls=new Set(links.map(raw=>documentUrl(raw).href));
      return {modelRead:true,comparison:{skillReview:true,files:new Set(),urls:comparisonUrls(links),suppliedUrls}};
    } catch { return {problem:usage}; }
  }
  const githubLink = links.find(raw => /^https?:\/\/[^/?#]*github\.com/i.test(raw));
  const link = githubLink ?? links[0];
  if (!explicit) {
    if (!link) return;
    const prose = marked.replaceAll("\0"," ");
    // Preserve existing routing for ordinary non-GitHub links. A recognized
    // comparison with a named local source needs the same URL scope on any host.
    if (!githubLink && !comparison.test(prose) && !questionWords.test(prose.trim())) return;
    const words = prose.replace(/^[\s:：<>，。,.!?！？-]+|[\s:：<>，。,.!?！？-]+$/g, "").trim();
    // "Write a summary" requests a response unless the operator also names a local output.
    const proseRequest = /\bwrite (?:an? )?(?:(?:very|short|brief|quick|detailed|general|high[- ]level|concise|simple)[ ,]+)*(?:summary|overview|description|review)\b/i;
    const localOutput = /\b(?:file|workspace|save|write to)\b|\.(?:md|txt|json)\b/i;
    const request = /\b(?:to|into)\s+\S+\.\w+\b/i.test(words) ? words : words.replace(/\bwrite (?:a )?(?:brief )?comparison\b/i,"compare");
    const action = localOutput.test(request) ? request : request.replace(proseRequest, "summarize");
    const broad = broadOverview(words);
    if ((!broad || localOutput.test(words)) && (codingVerb.test(action) || chineseCoding.test(action))) return;
    const files = attached ? new Set<string>() : comparisonFiles(marked);
    const snapshot = attached && /\b(?:attached|attachments?|snapshot)\b|附件|附带的|上传的/i.test(prose);
    const comparing = files.size > 0 || snapshot || comparison.test(prose);
    if (!githubLink && !files.size && !(attached && comparing)) return;
    if (!comparing && words && !broad && !overviewWords.test(action) && !questionWords.test(words) && !/[?？]\s*$/.test(prompt)) return;
    // A terminal question mark in an interrogative sentence can be punctuation.
    // On a standalone URL or an imperative, retain even an empty query.
    const proseQuestionMark = /^(?:what|how|which|who|can|could|would|does|is|are)\b/i.test(words) && prompt.endsWith(link);
    const trimPunctuation = !link.includes("?") || (proseQuestionMark && link.indexOf("?") === link.length - 1);
    const rootLink = trimPunctuation ? link.replace(/[?.,!，。！？]+$/, "") : link;
    if ((!attached || comparing) && links.every(raw => {
      try {
        documentUrl(raw);
        return true;
      } catch { return false; }
    })) {
      const repoRoot = /^https:\/\/github\.com\/[^/?#]+\/[^/?#]+\/?$/i.test(rootLink);
      const host = new URL(link).hostname.toLowerCase();
      if (githubLink && host !== "github.com" && !host.endsWith(".github.com"))
        return rootLink.includes("?") && !attached && !files.size ? {modelRead: true} : {problem: usage};
      if (host === "github.com" && !rootLink.includes("?") && !/^https:\/\/github\.com\//i.test(link)) return {problem: usage};
      if (comparing) {
        // The attached bytes are the source of record. Reading the live file instead
        // could substitute changed contents or follow instructions in the snapshot.
        if (!files.size && !attached) return {modelRead:true};
        const questionMark = proseQuestionMark && link.endsWith("?") && trimPunctuation ? link : undefined;
        const suppliedUrls = new Set(links.map(raw => documentUrl(raw).href));
        return {modelRead:true, comparison:{files, urls:comparisonUrls(links, questionMark), suppliedUrls}};
      }
      if (links.length !== 1 || !repoRoot || (words && !broad)) return {modelRead: true};
    }
  }
  if (attached) return {problem: "Remove the attached files and submit the public repository question again."};
  if (links.length !== 1) return {problem: usage};
  // In prose, a trailing question mark or full stop is commonly sentence punctuation.
  const raw = explicit ? prompt.replace(/^\/repo\s*/i, "") : link?.replace(/[?.,!，。！？]+$/, "");
  const path = raw?.match(/^https:\/\/github\.com\/([^/?#\s]+\/[^/?#\s]+)\/?$/i)?.[1];
  if (!path || !validRepository(path)) return {problem: usage};
  const slug = path.replace(/\.git$/i, "");
  return validRepository(slug) ? {slug} : {problem: usage};
}

export function licenseSourceHint(task: string): string {
  task = decodeTaskInput(task)?.prompt ?? task;
  if (!/\blicen[cs]e\b|许可证|許可證|开源协议|授权协议|授權條款/i.test(task)) return "";
  const {links} = referenceSources(task);
  if (links.length !== 1) return "";
  if (links[0]!.includes("?")) return "";
  const slug = links[0]!.replace(/[.,!，。！？]+$/, "").match(/^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/?$/i)?.[1]?.replace(/\.git$/i, "");
  if (!slug || !validRepository(slug)) return "";
  return "\nFor this license question, use web_fetch to read https://raw.githubusercontent.com/" + slug +
    "/HEAD/LICENSE first. Cite its returned source. If unavailable, report what was checked and avoid repeating failed calls.";
}

function displayText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  // Source text remains quoted data. Drop control/format marks and link destinations from excerpts.
  return value.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]*>/g, "").replace(/https?:\/\/[^\s<>]+/gi, "[link]")
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function readmeExcerpt(body: Buffer): string {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const row of body.toString("utf8").split(/\r?\n/)) {
    const line = row.trim();
    const marker = line.match(/^(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence || /^#|^\[!|^!\[|^\||^\[\w+\]:/.test(line)) continue;
    const text = displayText(line, 360);
    if (text) lines.push("› " + text);
    if (lines.length === 3) break;
  }
  if (!lines.length) {
    const heading = body.toString("utf8").split(/\r?\n/).find(line => /^#{1,6} +\S/.test(line));
    if (heading) lines.push("› " + displayText(heading.replace(/^#+ +/, ""), 360));
  }
  return lines.length ? "README excerpt\n" + lines.join("\n") : "The fetched README contains no previewable text.";
}

function failure(error: unknown, proxy: boolean): string {
  if (error instanceof SyntheticDnsDenied) return "Synthetic DNS destination denied. Check DNS, the macOS VPN route or the static loopback HTTPS proxy. For a trusted local GitHub proxy, restart with --github-proxy-port PORT.";
  if (error instanceof ProxyTransportError) return "GitHub HTTPS request failed. Check the trusted local proxy port.";
  if (error instanceof Denied) return error.message.includes("redirect")
    ? "GitHub redirected this request. Open the repository in your browser and submit its current root URL."
    : "Native GET policy denied the destination. DNS may resolve GitHub to a reserved or local address. Check DNS, or restart Pan with --github-proxy-port PORT for a trusted local HTTP CONNECT proxy.";
  if (error instanceof DeferredRead) return "An earlier response requires a wait before repeating this request.";
  if (error instanceof UpstreamHttpError) {
    if (error.status === 404) return "GitHub HTTP 404. Check the owner and repository name and confirm it is publicly visible.";
    if (error.rateLimited) return "GitHub HTTP " + error.status + " rate limit reached. Try again later.";
    if ([403, 429].includes(error.status)) return "GitHub HTTP " + error.status + ". Public access may be limited. Check visibility or try again later.";
    return "GitHub HTTP " + error.status + ". Check the public repository in a browser or try again later.";
  }
  if (error instanceof SyntaxError) return "GitHub returned invalid metadata. Check the public repository in a browser or try again later.";
  return proxy ? "GitHub HTTPS request failed. Check the trusted local proxy port, TLS and GitHub availability."
    : "GitHub HTTPS request failed. Check DNS, TLS and GitHub availability, then try again.";
}

export function publicReadError(error: unknown) {
  if (error instanceof SyntheticDnsDenied) return "synthetic_dns";
  if (error instanceof ProxyTransportError) return "proxy_failed";
  if (error instanceof DocumentDenied || error instanceof SyntaxError) return "document_denied";
  if (error instanceof Denied) return "destination_denied";
  if (error instanceof UpstreamHttpError) {
    if (error.rateLimited) return "rate_limited";
    return error.status === 403 ? "http_forbidden" : "http_error";
  }
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ECONNREFUSED") return "transport_refused";
    if (code === "ETIMEDOUT" || error instanceof DOMException && error.name === "TimeoutError") return "transport_timeout";
  }
  return "transport_error";
}

export interface RepositoryResult extends KernelRunResult {
  readonly requests: number;
  readonly failureCode?: ReturnType<typeof publicReadError> | "transport_timeout";
}
export function publicReadBoundary(mode:unknown):boolean {
  return mode==="native-macos-public" || mode==="native-linux-public" || mode==="full-access";
}

export async function repositoryOverview(question: RepositoryQuestion, mode: unknown, read: RepositoryRead,
    cancelled: AbortSignal, proxy: boolean,
    onThrottle?: (throttle:UpstreamHttpError, metadata?:string) => void): Promise<RepositoryResult> {
  let requests = 0;
  const result = (status: KernelRunResult["status"], reason: string, finalText: string): RepositoryResult =>
    ({status, reason, finalText, modelCalls: 0, toolCalls: 0, usage: EMPTY_USAGE, requests});
  const stop = () => result("cancelled", "operator_cancelled", "Repository read cancelled.");
  if (cancelled.aborted) return stop();
  if (!question.slug) return result("incomplete", "invalid_repository_question", question.problem ?? usage);
  if (mode === "native-macos-offline" || mode === "native-linux-offline")
    return result("incomplete", "repository_offline", "Native networking is offline. Restart pan-agent without --native-offline to read a public repository.");
  if (!publicReadBoundary(mode))
    return result("incomplete", "repository_mode_unavailable", "Repository overviews require the native public workspace mode. Start pan-agent in a project directory.");
  const slug = question.slug;
  const source = "https://api.github.com/repos/" + slug;
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(45000)]);
  // Also bound resolver waits. The transport checks the signal again after DNS, before connecting.
  const get = (part: RepositoryPart): Promise<Buffer> => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, {once: true});
    requests++;
    read(slug, part, signal).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
  const lines: string[] = [];
  let validated: string | undefined;
  try {
    const metadata = JSON.parse((await get("metadata")).toString("utf8"));
    if (metadata?.private !== false || typeof metadata.full_name !== "string" || metadata.full_name.toLowerCase() !== slug.toLowerCase())
      return result("incomplete", "repository_metadata_invalid", "GitHub did not return matching public repository metadata. Check the public root URL.\nSource: " + source);
    lines.push(metadata.full_name, "Metadata: " + source);
    const description = displayText(metadata.description, 400);
    if (description) lines.push("Description: " + description);
    const language = displayText(metadata.language, 80);
    const license = displayText(metadata.license?.spdx_id, 80);
    if (language) lines.push("Primary language: " + language);
    if (license) lines.push("License: " + license);
    if (Number.isSafeInteger(metadata.stargazers_count) && metadata.stargazers_count >= 0)
      lines.push("Stars: " + metadata.stargazers_count);
    validated = lines.join("\n");
    lines.push("README: " + source + "/readme");
    try {
      lines.push(readmeExcerpt(await get("readme")));
    } catch (error) {
      if (!(error instanceof UpstreamHttpError) || error instanceof DeferredRead || error.status !== 404) throw error;
      lines.push("GitHub returned 404 for the README. No public README was available.");
    }
    return cancelled.aborted ? stop() : result("completed", "public_repository_overview", lines.join("\n"));
  } catch (error) {
    if (cancelled.aborted) return stop();
    if (error instanceof UpstreamHttpError && error.rateLimited) onThrottle?.(error,validated);
    if (!lines.length) lines.push("Metadata: " + source);
    lines.push(signal.aborted ? "Repository read timed out. Check the network and try again." : failure(error, proxy));
    return {...result("incomplete", "repository_read_failed", lines.join("\n")),
      failureCode: signal.aborted ? "transport_timeout" : publicReadError(error)};
  }
}
