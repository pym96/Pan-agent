/** The sandbox can ask for a bounded read. Only this task-owned broker opens IP sockets. */
import * as http from "node:http";
import * as tls from "node:tls";
import { BlockList, connect, isIP, type Socket } from "node:net";
import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const fetchClient = fileURLToPath(new URL("../../../bin/native-network/pan-fetch", import.meta.url));
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { readDocumentWindow, type DocumentWindow } from "./document-text.ts";
import { discoverSystemProxy, macTunnelRoute, type LoopbackProxy, type SystemProxy } from "./system-proxy.ts";

const run = promisify(execFile);
export async function checkGateway(executable: string, prefix: string[], cwd: string, env: NodeJS.ProcessEnv) {
  try {
    const {stdout} = await run(executable, [...prefix, "/bin/sh", "-c",
      '/usr/bin/curl -q -fsS --noproxy "*" --unix-socket "$PAN_NETWORK_SOCKET" http://localhost/ready'], {
      cwd, env, timeout: 8000, maxBuffer: 4096, encoding: "utf8",
    });
    if (stdout !== "pan-get-ready") throw Error("unexpected gateway");
  } catch {
    throw Error("native_network_setup_failed: the system curl must support the task Unix socket; check the installed native sandbox prerequisites");
  }
}

export class Denied extends Error {}
export class DocumentDenied extends Denied {}
export class SyntheticDnsDenied extends Denied {
  constructor() { super("Synthetic DNS destination denied. Check DNS, the macOS VPN route or trusted proxy, or supply the document."); }
}

// Never retain the raw header. Invalid or excessively long delays prohibit
// automatic replay. Accept delta seconds and canonical HTTP dates only.
function retryDelay(header: string): number {
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toUTCString() === value
    ? Math.max(0, date.getTime() - Date.now()) : NaN;
}
export type ObserveRead = (phase: "check" | "send" | "response" | "redirect" | "target", target?: URL) => void;
export class UpstreamHttpError extends Error {
  readonly status: number;
  readonly rateLimited: boolean;
  readonly retryAfterMs?: number;
  readonly coreHoldMs?: number;
  constructor(status: number, rateLimited = status === 429, retryAfter?: string, coreHoldMs?: number) {
    const delay = retryAfter === undefined ? undefined : retryDelay(retryAfter);
    if (status === 403 && Number.isFinite(delay)) rateLimited = true;
    super("upstream HTTP " + status + (rateLimited ? " (rate limited)" : ""));
    this.status = status; this.rateLimited = rateLimited;
    this.retryAfterMs = delay;
    this.coreHoldMs = coreHoldMs;
  }
}
// GitHub's public REST repository endpoints share the unauthenticated core
// quota. Normalize only for classification, never for a send or cache key.
export function repositoryQuota(url: URL): boolean {
  if (url.origin !== "https://api.github.com") return false;
  const path = url.pathname.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex,16)));
  return /^\/+(?:repos|repositories)(?:\/|$)/i.test(path);
}

function upstreamFailure(url: URL, status: number, response: http.IncomingMessage): UpstreamHttpError {
  // Duplicates, even if equal, cannot establish a unique server instruction.
  const header = (name: string) => {
    const values = response.headersDistinct?.[name];
    if (values) return values.length === 1 ? values[0] : "";
    const value = response.headers[name];
    return Array.isArray(value) ? "" : value;
  };
  const exhausted = header("x-ratelimit-remaining") === "0";
  const resource = header("x-ratelimit-resource");
  let hold: number | undefined;
  if (exhausted && (status === 403 || status === 429) && repositoryQuota(url)
      && (resource === undefined || resource === "core")) {
    const reset = header("x-ratelimit-reset") ?? "";
    const delay = /^\d+$/.test(reset) ? Number(reset) * 1000 - Date.now() : NaN;
    // Public limits normally reset hourly. Reject stale epochs, millisecond
    // timestamps and implausible dates. Never invent a server reset time.
    hold = delay > 0 && delay <= 86_400_000 ? delay : 60_000;
  }
  return new UpstreamHttpError(status, status === 429 || status === 403 && exhausted, header("retry-after"), hold);
}

// A stored wait conveys the earlier status but is not a fresh HTTP response.
export class DeferredRead extends UpstreamHttpError {}
export type ResolveAddresses = (name: string) => Promise<readonly string[]>;
const systemResolve: ResolveAddresses = async (name) =>
  (await lookup(name.endsWith(".") ? name : name + ".", { all: true, verbatim: true })).map((record) => record.address);
const limit = 8 * 1024 * 1024;
const family = (ip: string) => isIP(ip) === 4 ? "ipv4" : "ipv6";

function ranges(v4: string[], v6: string[]): BlockList {
  const block = new BlockList();
  for (const cidr of [...v4, ...v6]) {
    const [ip, prefix] = cidr.split("/");
    block.addSubnet(ip!, Number(prefix), family(ip!));
  }
  return block;
}
const privateService = ranges(["10.0.0.0/8", "127.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"], ["::1/128", "fc00::/7"]);
const excluded = ranges([
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
  "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.31.196.0/24", "192.52.193.0/24",
  "192.88.99.0/24", "192.168.0.0/16", "192.175.48.0/24", "198.18.0.0/15", "198.51.100.0/24",
  "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
], ["2001::/23", "2001:db8::/32", "2002::/16", "2620:4f:8000::/48", "3fff::/20"]);
const globalV6 = ranges([], ["2000::/3"]);

function addressLiteral(host: string): string {
  return host.startsWith("[") ? host.slice(1, -1) : host;
}
function isPrivateService(ip: string): boolean {
  // IPv4-mapped literals and scoped IPv6 must never introduce an alternative identity.
  return !!isIP(ip) && !ip.includes("%") && !ip.toLowerCase().startsWith("::ffff:") &&
    privateService.check(ip, family(ip));
}
export function privateOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw Error("invalid native grant: expected an HTTP(S) private IP origin"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.href !== url.origin + "/" || !isPrivateService(addressLiteral(url.hostname)) || url.port === "0")
    throw Error("invalid native grant: use an exact HTTP(S) loopback, RFC1918 or ULA IP origin and service port");
  return url.origin;
}
export function publicAddress(ip: string): boolean {
  const version = isIP(ip);
  if (!version || ip.includes("%") || (version === 6 && !globalV6.check(ip, "ipv6")) ||
      excluded.check(ip, family(ip))) return false;
  // A public-numbered interface or directly attached subnet can still be a host-private destination.
  const attached = new BlockList();
  for (const rows of Object.values(networkInterfaces())) {
    for (const row of rows ?? []) {
      const address = row.address.split("%")[0]!;
      if (!row.cidr || !isIP(address)) throw Error("native network: unavailable interface prefix");
      attached.addSubnet(address, Number(row.cidr.split("/")[1]), family(address));
    }
  }
  return !attached.check(ip, family(ip));
}

export async function destination(url: URL, grant: string | undefined, resolve: ResolveAddresses) {
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.length > 4096)
    throw new Denied("unsupported URL");
  const name = addressLiteral(url.hostname);
  const granted = grant === url.origin && isPrivateService(name);
  const domain = name.toLowerCase().replace(/\.$/, "");
  if ((!granted && url.port) || (!isIP(name) &&
      (!domain.includes(".") || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(domain))))
    throw new Denied("destination denied");
  const addresses = isIP(name) ? [name] : await resolve(name);
  if (!granted && (!addresses.length || !addresses.every(publicAddress)))
    throw new Denied("destination denied by public DNS/address policy");
  const ip = addresses.find(a => isIP(a) === 4) ?? addresses[0];
  if (!ip) throw Error("destination unavailable");
  return { ip, name, granted, port: Number(url.port || (url.protocol === "https:" ? 443 : 80)) };
}

type Decision = (record: Record<string, unknown>) => void;
async function directSocket(url: URL, grant: string | undefined, resolve: ResolveAddresses,
                            signal: AbortSignal, record: Decision): Promise<Socket> {
  const target = await destination(url, grant, resolve);
  signal.throwIfAborted();
  const tcp = connect({host: target.ip, port: target.port, family: isIP(target.ip), signal});
  try {
    await once(tcp, "connect", {signal});
    const pinned = new BlockList();
    pinned.addAddress(target.ip, family(target.ip));
    if (!tcp.remoteAddress || !pinned.check(tcp.remoteAddress, family(tcp.remoteAddress)) ||
        (!target.granted && !publicAddress(tcp.remoteAddress))) throw Error("unexpected connection peer");
    record({decision: target.granted ? "private-grant" : "public", origin: url.origin, peer: tcp.remoteAddress, port: tcp.remotePort});
    return tcp;
  } catch (error) { tcp.destroy(); throw error; }
}

export class ProxyTransportError extends Error {
  constructor() { super("trusted local proxy connection failed"); }
}

// Only fixed service authorities or a previously checked numeric origin address enter CONNECT.
async function proxyTunnel(proxy: LoopbackProxy, authority: string, signal: AbortSignal): Promise<Socket> {
  if (!Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535 ||
      !["127.0.0.1", "::1"].includes(proxy.host)) throw new ProxyTransportError();
  signal.throwIfAborted();
  const agent = new http.Agent({keepAlive: false});
  const req = http.request({hostname: proxy.host, port: proxy.port, method: "CONNECT", path: authority,
    headers: {Host: authority}, agent, maxHeaderSize: 8192, signal});
  try {
    const connected = once(req, "connect", {signal});
    req.end();
    const [response, socket, head] = await connected as [http.IncomingMessage, Socket, Buffer];
    if (response.statusCode !== 200 || head.length || socket.remoteAddress !== proxy.host) {
      socket.destroy();
      throw new ProxyTransportError();
    }
    return socket;
  } catch {
    signal.throwIfAborted();
    throw new ProxyTransportError();
  } finally { agent.destroy(); }
}

interface ResponseOptions {
  accept?: string;
  maxBytes?: number;
  prefixOnly?: boolean;
  documentOnly?: boolean;
  documentOffset?: number;
  observe?: ObserveRead;
}
async function getOne(url: URL, tcp: Socket, signal: AbortSignal, options: ResponseOptions = {}) {
  const name = addressLiteral(url.hostname);
  let stream: Socket = tcp;
  try {
    signal.throwIfAborted();
    if (url.protocol === "https:") {
      const secure = tls.connect({socket: tcp, minVersion: "TLSv1.2", rejectUnauthorized: true,
        ca: tls.rootCertificates as string[], servername: isIP(name) ? undefined : name,
        checkServerIdentity: (_host, cert) => tls.checkServerIdentity(name, cert)});
      stream = secure;
      await once(secure, "secureConnect", {signal});
      if (!secure.authorized) throw Error("unauthorized TLS peer");
    }
    const agent = new http.Agent({keepAlive: false});
    agent.createConnection = () => stream;
    try {
      // A validated document has no credentials or fragment. Its serialized target
      // retains a bare "?", which URL.search reports as an empty string.
      const path = options.documentOffset !== undefined ? url.href.slice(url.origin.length) : url.pathname + url.search;
      signal.throwIfAborted();
      options.observe?.("send");
      const req = http.get({hostname: name, port: Number(url.port || (url.protocol === "https:" ? 443 : 80)), path, signal, agent,
        maxHeaderSize: 16384, headers: {Host: url.host, Connection: "close", "Accept-Encoding": "identity",
          ...(options.documentOffset !== undefined ? {"User-Agent": "pan-agent-web-fetch"} : {}),
          ...(options.accept ? {Accept: options.accept, "User-Agent": "pan-agent-repository-overview"} : {})}});
      const [response] = await once(req, "response", {signal}) as [http.IncomingMessage];
      options.observe?.("response");
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        const next = new URL(response.headers.location, url);
        if (url.protocol === "https:" && next.protocol !== "https:") throw new Denied("insecure redirect");
        return {redirect: next};
      }
      if (status < 200 || status >= 300) {
        throw upstreamFailure(url, status, response);
      }
      if (options.documentOnly) {
        const type = (response.headers["content-type"] ?? "").split(";")[0]!.toLowerCase().trim();
        if (!(/^text\//.test(type) || /^(?:application\/(?:json|xml|xhtml\+xml)|application\/[a-z0-9.+-]+\+(?:json|xml))$/.test(type))
            || (response.headers["content-encoding"] ?? "identity").toLowerCase() !== "identity")
          throw new DocumentDenied("unsupported document type or encoding");
        if (options.documentOffset !== undefined) {
          if (status === 206 || response.headers["content-range"]) throw new DocumentDenied("upstream returned a partial document");
          return {window: await readDocumentWindow(response, type, options.documentOffset)};
        }
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of response) {
        const data = Buffer.from(chunk);
        const maxBytes = options.maxBytes ?? limit;
        if (data.length > maxBytes - bytes) {
          if (!options.prefixOnly) throw (options.documentOnly ? new DocumentDenied("response exceeds size limit") : Error("response exceeds size limit"));
          chunks.push(data.subarray(0, maxBytes - bytes));
          break;
        }
        bytes += data.length;
        chunks.push(data);
      }
      return {body: Buffer.concat(chunks)};
    } finally { agent.destroy(); }
  } finally { stream.destroy(); tcp.destroy(); }
}

export function documentUrl(raw: unknown): URL {
  if (typeof raw !== "string" || raw.length > 4096 || !/^https?:\/\//i.test(raw) || /[\s\p{C}\\#]/u.test(raw))
    throw new Denied("expected a public HTTP(S) document URL without credentials or fragment");
  let url: URL;
  try { url = new URL(raw); } catch { throw new Denied("invalid document URL"); }
  if (url.username || url.password || url.port || url.href.length > 4096) throw new Denied("unsupported document URL");
  return url;
}

const publicDnsIp = "8.8.8.8"; // Fixed Google Public DNS bootstrap, authenticated as dns.google.
const synthetic = ranges(["198.18.0.0/15"], []);
const dnsName = (s: string) => s.toLowerCase().replace(/\.$/, "");
function publicLookingName(name: string): boolean {
  const domain = dnsName(name);
  return domain.length <= 253 && domain.includes(".") &&
    domain.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) &&
    !/(?:^|\.)(?:localhost|local|internal|lan|corp|home|arpa|localdomain|test|invalid|example|onion)$/.test(domain);
}

/** The authenticated DNS reply must answer the exact question. Only its CNAME chain
 * may supply addresses. Each family must succeed (NOERROR/NODATA is valid). */
export function dnsAnswers(body: Buffer, name: string, type: 1 | 28): string[] {
  const invalid = () => new Denied("public DNS verification failed");
  let data;
  try { data = JSON.parse(body.toString("utf8")); } catch { throw invalid(); }
  if (data?.Status !== 0 || data.TC !== false || data.Question?.length !== 1 ||
      typeof data.Question[0]?.name !== "string" || dnsName(data.Question[0].name) !== dnsName(name) ||
      data.Question[0].type !== type || !Array.isArray(data.Answer ?? [])) throw invalid();
  const chain = new Map<string, string>();
  const ips: {name: string; ip: string}[] = [];
  for (const record of data.Answer ?? []) {
    if (typeof record?.name !== "string" || typeof record.data !== "string") throw invalid();
    const owner = dnsName(record.name);
    if (record.type === 5) {
      if (!publicLookingName(record.data) || chain.has(owner)) throw invalid();
      chain.set(owner, dnsName(record.data));
    } else if (record.type === type) {
      if (isIP(record.data) !== (type === 1 ? 4 : 6) || !publicAddress(record.data)) throw invalid();
      ips.push({name: owner, ip: record.data});
    } else throw invalid();
  }
  let owner = dnsName(name);
  const visited = new Set<string>();
  while (chain.has(owner)) {
    if (visited.has(owner)) throw invalid();
    visited.add(owner);
    owner = chain.get(owner)!;
  }
  if (chain.size !== visited.size || !ips.every(row => row.name === owner)) throw invalid();
  return ips.map(row => row.ip);
}

async function publicDns(name: string, proxy: LoopbackProxy, signal: AbortSignal): Promise<string[]> {
  const controller = new AbortController();
  const active = AbortSignal.any([signal, controller.signal]);
  const query = async (type: 1 | 28) => {
    const url = new URL("https://dns.google/resolve");
    url.searchParams.set("name", dnsName(name));
    url.searchParams.set("type", String(type));
    const socket = await proxyTunnel(proxy, publicDnsIp + ":443", active);
    const reply = await getOne(url, socket, active, {maxBytes: 32768, documentOnly: true});
    if (!reply.body) throw new Denied("public DNS redirect refused");
    return dnsAnswers(reply.body, name, type);
  };
  try {
    const [v4, v6] = await Promise.all([query(1), query(28)]);
    return [...v4, ...v6];
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ProxyTransportError || error instanceof Denied) throw error;
    throw new Denied("public DNS verification failed");
  } finally { controller.abort(); }
}

interface DocumentProxy { observe?: ObserveRead; system?: SystemProxy; githubPort?: number; offset?: number; }
const numericAuthority = (ip: string) => (isIP(ip) === 6 ? "[" + ip + "]" : ip) + ":443";
function fixedRawLicense(url: URL): boolean {
  const path = url.pathname.match(/^\/([^/]+\/[^/]+)\/HEAD\/LICENSE$/);
  return !url.href.includes("?") && url.origin === "https://raw.githubusercontent.com" && !!path && validRepository(path[1]!);
}

function syntheticOnly(name: string, addresses: readonly string[]): boolean {
  return !isIP(name) && publicLookingName(name) && addresses.length > 0 &&
    addresses.every(ip => isIP(ip) === 4 && synthetic.check(ip, "ipv4"));
}

// Only the public reader can take this path. Keep the generic destination
// policy (including the shell broker) independent of synthetic addressing.
export function githubVpnOrigin(url: URL): boolean {
  return ["https://github.com", "https://api.github.com", "https://raw.githubusercontent.com"].includes(url.origin);
}

async function githubTunnel(ip: string, signal: AbortSignal, observe?: ObserveRead) {
  if (!await macTunnelRoute(ip, signal)) throw new SyntheticDnsDenied();
  observe?.("check");
  signal.throwIfAborted();
  const tcp = connect({host:ip, port:443, family:4, signal});
  try {
    await once(tcp, "connect", {signal});
    if (tcp.remoteAddress !== ip || tcp.remotePort !== 443) throw new Denied("unexpected connection peer");
    return {tcp, transport:"macos-vpn"};
  } catch (error) { tcp.destroy(); throw error; }
}

async function documentSocket(url: URL, signal: AbortSignal, resolve: ResolveAddresses, options: DocumentProxy, fixedOrigin?: string) {
  signal.throwIfAborted();
  options.observe?.("check");
  const {system, githubPort} = options;
  const name = addressLiteral(url.hostname);
  const rawLicense = fixedOrigin === "raw.githubusercontent.com";
  const explicit = rawLicense && githubPort !== undefined;
  const proxy = explicit ? {host: "127.0.0.1" as const, port: githubPort} :
    url.protocol === "https:" && !system?.bypass(name) ? system?.endpoint : undefined;
  if (!proxy) {
    if (system?.proxiesDisabled && !system.endpoint && !system.limitation && githubPort === undefined &&
        githubVpnOrigin(url) && !system.bypass(name)) {
      const answers = await resolve(name);
      options.observe?.("check");
      if (syntheticOnly(name, answers)) {
        if (answers.some(ip => system.bypass(ip))) throw new SyntheticDnsDenied();
        return githubTunnel(answers[0]!, signal, options.observe);
      }
      // Reuse this snapshot for the usual public-address policy.
      resolve = async () => answers;
    }
    const direct: ResolveAddresses = async host => {
      const answers = await resolve(host);
      options.observe?.("check");
      if (syntheticOnly(host, answers)) throw new SyntheticDnsDenied();
      return answers;
    };
    return {tcp: await directSocket(url, undefined, direct, signal, () => {}), transport: "native-public-get"};
  }
  const transport = explicit ? "github-loopback-proxy" : "system-loopback-proxy";
  if (explicit) return {tcp: await proxyTunnel(proxy, "raw.githubusercontent.com:443", signal), transport};
  // Reuse the direct destination policy on every hop. Only exclusively synthetic
  // *hostname* answers can select the separate, fixed authenticated DNS service.
  if (!isIP(name) && !publicLookingName(name)) throw new Denied("destination denied by DNS policy");
  let addresses = isIP(name) ? [name] : await resolve(name);
  options.observe?.("check");
  signal.throwIfAborted();
  if (syntheticOnly(name, addresses)) {
    if (addresses.some(ip => system?.bypass(ip))) throw new Denied("synthetic DNS destination denied by system proxy bypass");
    if (fixedOrigin) return {tcp: await proxyTunnel(proxy, fixedOrigin + ":443", signal), transport};
    if (!publicAddress(publicDnsIp) || system?.bypass("dns.google") || system?.bypass(publicDnsIp))
      throw new Denied("public DNS verification blocked by local address or proxy bypass policy");
    addresses = await publicDns(name, proxy, signal);
    options.observe?.("check");
  }
  const target = await destination(url, undefined, async () => addresses);
  signal.throwIfAborted();
  if (system?.bypass(target.ip))
    return {tcp: await directSocket(url, undefined, async () => [target.ip], signal, () => {}), transport: "native-public-get"};
  return {tcp: await proxyTunnel(proxy, numericAuthority(target.ip), signal), transport};
}

/** Document reads never receive the shell's optional private-origin grant. */
export async function fetchPublicDocument(url: URL, signal: AbortSignal, resolve: ResolveAddresses = systemResolve,
    options: DocumentProxy = {}): Promise<DocumentWindow & {finalUrl: string; transport: string}> {
  const offset = options.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new DocumentDenied("invalid document offset");
  let target = url;
  for (let hop = 0; hop <= 5; hop++) {
    target = documentUrl(target.href);
    signal.throwIfAborted();
    if (hop > 0) {
      options.observe?.("target", target);
      if (options.system?.proxiesDisabled) options = {...options,system:await discoverSystemProxy(signal)};
    }
    const {tcp, transport} = await documentSocket(target, signal, resolve, options, hop === 0 && fixedRawLicense(target) ? target.hostname : undefined);
    const reply = await getOne(target, tcp, signal, {documentOnly: true, documentOffset:offset, observe:options.observe});
    if (reply.window) return {...reply.window, finalUrl: target.href, transport};
    if (fixedRawLicense(target)) throw new Denied("GitHub license redirect refused");
    options.observe?.("redirect");
    target = reply.redirect!;
  }
  throw new Denied("redirect limit exceeded");
}

export type RepositoryPart = "metadata" | "readme" | "license";
export function validRepository(slug: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,100}$/i.test(slug)
    && ![".", ".."].includes(slug.split("/")[1]!);
}

export function repositoryEndpoint(slug: string, part: RepositoryPart): string {
  return "https://api.github.com/repos/" + slug + (part === "metadata" ? "" : "/" + part);
}

/** The public repository capability accepts a validated slug and fixed GitHub endpoints. */
export async function fetchRepositoryPart(slug: string, part: RepositoryPart, signal: AbortSignal,
    proxyPort?: number | SystemProxy, resolve: ResolveAddresses = systemResolve,
    observeTransport?: (transport: string) => void, observe?: ObserveRead): Promise<Buffer> {
  if (!validRepository(slug) || !["metadata", "readme", "license"].includes(part)) throw new Denied("invalid repository");
  const url = new URL(repositoryEndpoint(slug, part));
  observe?.("check");
  const connection = typeof proxyPort === "number"
    ? {tcp: await proxyTunnel({host: "127.0.0.1", port: proxyPort}, "api.github.com:443", signal), transport: "github-loopback-proxy"}
    : await documentSocket(url, signal, resolve, {system: proxyPort, observe}, "api.github.com");
  observeTransport?.(connection.transport);
  const reply = await getOne(url, connection.tcp, signal, {
    observe, accept: part === "metadata" ? "application/vnd.github+json" : "application/vnd.github.raw+json",
    maxBytes: part === "readme" ? 32768 : 98304, prefixOnly: part === "readme",
  });
  if (reply.redirect) throw new Denied("GitHub redirect refused");
  return reply.body!;
}

export class NativeNetwork {
  readonly socket: string;
  readonly local: string;
  readonly directory: string;
  readonly grant?: string;
  private readonly server: http.Server;
  private readonly sockets = new Set<Socket>();
  private readonly lifetime = new AbortController();
  private readonly record: Decision;
  private active = 0;

  private constructor(directory: string, run: string, grant: string | undefined, resolve: ResolveAddresses) {
    this.directory = directory;
    this.local = join(directory, "local");
    this.socket = join(directory, "get.sock");
    this.grant = grant;
    mkdirSync(this.local, {mode: 0o700});
    this.record = row => appendFileSync(join(run, "network.jsonl"), JSON.stringify(row) + "\n", {mode: 0o600});
    this.server = http.createServer({maxHeaderSize: 8192, requestTimeout: 15000, headersTimeout: 10000},
      (req, res) => {
        res.setHeader("Connection", "close");
        if (this.active >= 8) { res.writeHead(429).end(); return; }
        this.active++;
        const closed = new AbortController();
        res.once("close", () => closed.abort());
        const signal = AbortSignal.any([closed.signal, this.lifetime.signal, AbortSignal.timeout(15000)]);
        void this.serve(req, res, resolve, signal).catch((error) => {
          if (!res.destroyed) res.writeHead(error instanceof Denied ? 403 : error instanceof UpstreamHttpError ? 424 : 502).end();
        }).finally(() => { this.active--; });
      });
    this.server.maxConnections = 12;
    this.server.setTimeout(15000, socket => socket.destroy());
    this.server.on("connection", socket => {
      this.sockets.add(socket);
      socket.once("close", () => this.sockets.delete(socket));
    });
    for (const name of ["connect", "upgrade"] as const)
      this.server.on(name, (_req, socket) => socket.destroy());
  }

  private async serve(req: http.IncomingMessage, res: http.ServerResponse, resolve: ResolveAddresses, signal: AbortSignal) {
    if (req.method === "GET" && req.url === "/ready") { res.end("pan-get-ready"); return; }
    if (req.method !== "GET" || !req.url?.startsWith("/fetch?") || req.headers["transfer-encoding"] ||
        (req.headers["content-length"] && req.headers["content-length"] !== "0")) throw new Denied("unsupported request");
    const query = new URLSearchParams(req.url.slice(7));
    if (query.size !== 1 || !query.has("url")) throw Error("one URL required");
    let url = new URL(query.get("url")!);
    for (let hop = 0; hop <= 5; hop++) {
      try {
        const tcp = await directSocket(url, this.grant, resolve, signal, this.record);
        const reply = await getOne(url, tcp, signal);
        signal.throwIfAborted();
        if (reply.body) { res.writeHead(200, {"Content-Length": reply.body.length}).end(reply.body); return; }
        url = reply.redirect!;
      } catch (error) {
        if (!this.lifetime.signal.aborted)
          this.record({decision: "failed", origin: url.origin, reason: error instanceof Error ? error.message.slice(0,160) : "request failed"});
        throw error;
      }
    }
    throw Error("redirect limit exceeded");
  }

  static async open(run: string, grant?: string, resolve: ResolveAddresses = systemResolve): Promise<NativeNetwork> {
    // macOS sockaddr_un has a short path limit. Never put the listener in workspace-controlled paths.
    const directory = mkdtempSync(join(realpathSync("/tmp"), "pan-net-"));
    let broker: NativeNetwork | undefined;
    try {
      broker = new NativeNetwork(directory, run, grant, resolve);
      broker.server.listen(directory + "/get.sock");
      await once(broker.server, "listening");
      chmodSync(broker.socket, 0o600);
      broker.record({event: "opened", grant: grant ?? null});
      return broker;
    } catch (error) {
      if (broker) broker.close(); else rmSync(directory, {recursive: true, force: true});
      throw error;
    }
  }
  close() {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    this.server.close();
    for (const socket of this.sockets) socket.destroy();
    rmSync(this.directory, {recursive: true, force: true});
    this.record({event: "closed", grant: this.grant ?? null});
  }
}
