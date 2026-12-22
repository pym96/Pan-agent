import { execFile } from "node:child_process";
import { BlockList, isIP } from "node:net";
import { promisify } from "node:util";

export interface LoopbackProxy { host: "127.0.0.1" | "::1"; port: number; }
export interface SystemProxy {
  endpoint?: LoopbackProxy;
  bypass: (hostname: string) => boolean;
  limitation?: string;
  proxiesDisabled?: true;
}
const direct: SystemProxy = {bypass: () => false};
const unsupported = (why: string): SystemProxy => ({...direct, limitation: why});

function bypassRule(pattern: string): ((name: string) => boolean) | undefined {
  if (pattern === "<local>") return name => !name.includes(".");
  if (pattern.includes("/")) {
    const [address, prefix, extra] = pattern.split("/");
    if (!address || !prefix || extra !== undefined || !/^\d{1,3}$/.test(prefix)) return;
    let ip = address;
    // scutil can omit trailing zero octets, e.g. 169.254/16. Require
    // exactly the stated network width, then validate all octets with isIP.
    if (/^\d+(?:\.\d+){0,2}$/.test(address)) {
      const octets = address.split(".").length;
      if (prefix !== String(8 * octets)) return;
      ip += ".0".repeat(4 - octets);
    }
    const version = isIP(ip);
    if (!version || Number(prefix) > (version === 4 ? 32 : 128)) return;
    const block = new BlockList();
    const family = version === 4 ? "ipv4" : "ipv6";
    block.addSubnet(ip, Number(prefix), family);
    return name => isIP(name) === version && block.check(name, family);
  }
  if (!/^[a-z0-9*.:_-]+$/i.test(pattern)) return;
  const glob = pattern.toLowerCase().replace(/\.$/, "").replace(/\./g, "\\.").replace(/\*/g, ".*");
  const regex = new RegExp("^" + glob + "$", "i");
  return name => regex.test(name);
}

// A direct public GET is also the fallback for unknown settings. Only a
// complete, unambiguous disabled snapshot can authorize a tunnel check.
function disabledSnapshot(raw: string): boolean {
  const lines = raw.replace(/\n$/, "").split("\n");
  if (lines.shift() !== "<dictionary> {" || lines.pop() !== "}") return false;
  const seen = new Set<string>();
  for (const line of lines) {
    const entry = /^  (FTPPassive|HTTPEnable|HTTPSEnable|SOCKSEnable|ProxyAutoConfigEnable|ProxyAutoDiscoveryEnable) : ([01])$/.exec(line);
    if (!entry || seen.has(entry[1]!) || entry[1] !== "FTPPassive" && entry[2] !== "0") return false;
    seen.add(entry[1]!);
  }
  return seen.has("HTTPSEnable");
}

export function parseSystemProxy(raw: string): SystemProxy {
  if (!raw.startsWith("<dictionary> {")) return unsupported("unrecognized macOS proxy settings");
  if (disabledSnapshot(raw)) return {...direct, proxiesDisabled:true};
  const values = new Map([...raw.matchAll(/^  (\w+) : (.+)$/gm)].map(m => [m[1]!, m[2]!.trim()]));
  if (values.get("ProxyAutoConfigEnable") === "1" || values.get("ProxyAutoDiscoveryEnable") === "1")
    return unsupported("PAC and automatic proxy discovery are unsupported");
  if (values.get("HTTPSEnable") !== "1") return values.get("SOCKSEnable") === "1"
    ? unsupported("SOCKS-only proxy settings are unsupported") : direct;
  const configured = values.get("HTTPSProxy");
  const host = configured === "localhost" ? "127.0.0.1" : configured === "[::1]" ? "::1" : configured;
  const port = values.get("HTTPSPort") ?? "";
  if ((host !== "127.0.0.1" && host !== "::1") || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
    return unsupported("only a static loopback HTTPS proxy is supported");
  const exceptions = raw.match(/^  ExceptionsList : <array> \{\n([\s\S]*?)^  \}$/m);
  if (values.has("ExceptionsList") && !exceptions) return unsupported("unrecognized macOS proxy bypass list");
  const rules: ((name: string) => boolean)[] = [];
  for (const line of (exceptions?.[1] ?? "").trimEnd().split("\n").filter(Boolean)) {
    const entry = line.match(/^    \d+ : (.+)$/);
    if (!entry) return unsupported("unrecognized macOS proxy bypass list");
    for (const token of entry[1]!.split(",")) {
      const rule = bypassRule(token.trim());
      if (!rule) return unsupported("unsupported macOS proxy bypass pattern");
      rules.push(rule);
    }
  }
  return {endpoint: {host, port: Number(port)}, bypass: name => {
    const canonical = name.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    return rules.some(matches => matches(canonical));
  }};
}

export async function discoverSystemProxy(signal?: AbortSignal): Promise<SystemProxy> {
  signal?.throwIfAborted();
  if (process.platform !== "darwin") return direct;
  try {
    const {stdout, stderr} = await promisify(execFile)("/usr/sbin/scutil", ["--proxy"], {
      signal, env: {LC_ALL: "C"}, cwd: "/", timeout: 1500, killSignal: "SIGKILL", maxBuffer: 65536, encoding: "utf8",
    });
    const settings = parseSystemProxy(stdout);
    // Diagnostics withhold tunnel permission. Keep any configured proxy
    // and its bypass rules so a warning cannot cause a direct dial.
    return stderr && settings.proxiesDisabled ? unsupported("macOS system proxy settings unavailable") : settings;
  } catch { signal?.throwIfAborted(); return unsupported("macOS system proxy settings unavailable"); }
}

// The kernel may report the matching network or a cloned host route.
// Validate the complete numeric report, including the queried address,
// instead of looking for a tunnel name anywhere in the command output.
function tunnelRoute(output: string, ip: string): boolean {
  const lines = output.replace(/\n$/, "").split("\n").map(line => line.replace(/^ +| +$/g,""));
  if (lines.shift() !== "route to: " + ip) return false;
  const target = /^destination: ([\d.]+)$/.exec(lines.shift() ?? "")?.[1];
  if (!target || isIP(target) !== 4) return false;
  const host = !lines[0]?.startsWith("mask:");
  if (host) {
    if (target !== ip) return false;
  } else {
    const mask = /^mask: ([\d.]+)$/.exec(lines.shift()!)?.[1];
    if (!mask || isIP(mask) !== 4) return false;
    const bits = mask.split(".").map(octet => Number(octet).toString(2).padStart(8,"0")).join("");
    if (!/^1*0*$/.test(bits)) return false;
    const octets = mask.split(".");
    if (ip.split(".").map((part,i) => Number(part) & Number(octets[i])).join(".") !== target) return false;
  }
  const gateway = /^gateway: ([\d.]+)$/.exec(lines.shift() ?? "")?.[1];
  if (!gateway || isIP(gateway) !== 4 || !/^interface: utun(?:0|[1-9]\d{0,4})$/.test(lines.shift() ?? "")) return false;
  const flags = /^flags: <([A-Z,]+)>$/.exec(lines.shift() ?? "")?.[1]?.split(",");
  if (!flags || flags.length !== new Set(flags).size || flags.includes("HOST") !== host ||
      !["UP","GATEWAY","DONE"].every(f => flags.includes(f)) ||
      !flags.every(f => ["UP","GATEWAY","HOST","DONE","STATIC","PRCLONING","WASCLONED","IFSCOPE","IFREF"].includes(f))) return false;
  return lines.length === 2 && lines[0]!.replace(/ +/g," ") === "recvpipe sendpipe ssthresh rtt,msec rttvar hopcount mtu expire"
    && /^\d+(?: +\d+){7}$/.test(lines[1]!);
}

export async function macTunnelRoute(ip: string, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted();
  if (process.platform !== "darwin" || isIP(ip) !== 4) return false;
  try {
    const {stdout, stderr} = await promisify(execFile)("/sbin/route", ["-n","get",ip], {
      signal, env:{LC_ALL:"C"}, cwd:"/", timeout:1500, killSignal:"SIGKILL", maxBuffer:4096, encoding:"utf8",
    });
    signal.throwIfAborted();
    return !stderr && tunnelRoute(stdout,ip);
  } catch { signal.throwIfAborted(); return false; }
}
