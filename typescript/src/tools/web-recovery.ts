import { createHash } from "node:crypto";
import type { ReadEvidence } from "../protocol/tool-outcome.ts";
import type { ToolCall, ToolResult } from "../protocol/canonical-protocol.ts";
import { repositoryQuota, DeferredRead, Denied, ProxyTransportError, UpstreamHttpError, type ObserveRead } from "../sandbox/native/network.ts";

const deadlineMs = 15_000;
const timeout = () => new DOMException("Public read deadline", "TimeoutError");

// DNS and injected transports can outlive cancellation. Do not await their
// cooperation to settle, and always consume a late rejection.
async function interruptible<T>(signal: AbortSignal, start: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, {once:true});
  });
  try { return await Promise.race([start(), stopped]); }
  finally { signal.removeEventListener("abort", abort); }
}

function transient(error: unknown, received: boolean): ReadEvidence["retry"] {
  if (error instanceof UpstreamHttpError) {
    if (error.status === 429 && error.retryAfterMs !== undefined) return "HTTP 429";
    if (error.status === 502) return "HTTP 502";
    if (error.status === 503) return "HTTP 503";
    if (error.status === 504) return "HTTP 504";
    return;
  }
  if (received || error instanceof Denied || error instanceof ProxyTransportError || !(error instanceof Error)) return;
  if ((error as NodeJS.ErrnoException).code === "ECONNRESET") return "connection reset";
  if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT" ||
      error instanceof DOMException && error.name === "TimeoutError") return "timeout";
}

// Keys represent actual origin requests, including hidden redirect targets.
// Store only their digests and the status needed to classify a deferred call.
type Wait = {until:number; status:number; rateLimited:boolean};
const identity = (href: string) => createHash("sha256").update(href).digest("hex");
const seconds = (ms: number) => Math.ceil(Math.min(Number.MAX_SAFE_INTEGER, ms) / 1000);

// Serial NativeKernel tasks own a signal. Only digests and recovery decisions
// survive a call. Nothing here is shared between tasks or restored on replay.
class RecoveryPolicy {
  private readonly waits = new Map<string,Wait>();
  private readonly unavailable = new Map<string,number>();
  private readonly stalls = new Map<string,{count:number; until:number}>();
  private expiry = Infinity;

  beginCall() { this.expiry = Infinity; }
  get retryAt() { return this.expiry; }
  stillCurrent(until = Infinity) {
    if (until <= performance.now()) return false;
    this.expiry = Math.min(this.expiry,until);
    return true;
  }

  wait(target: URL) {
    const exact = this.waits.get(identity(target.href));
    const core = repositoryQuota(target) ? this.waits.get("core") : undefined;
    const wait = core && core.until >= (exact?.until ?? 0) ? core : exact;
    if (wait && this.stillCurrent(wait.until)) return wait;
  }

  record(target: URL, error: UpstreamHttpError) {
    const delay = error.retryAfterMs;
    const hold = (key:string, ms:number) => {
      const until = Number.isSafeInteger(ms) ? performance.now() + ms : Infinity;
      if (until > (this.waits.get(key)?.until ?? 0))
        this.waits.set(key, {until,status:error.status,rateLimited:error.rateLimited});
    };
    if (delay && delay > 0) hold(identity(target.href),delay);
    if (error.coreHoldMs && repositoryQuota(target)) {
      const sharedDelay = delay && delay <= 86_400_000 ? delay : 0;
      hold("core",Math.max(error.coreHoldMs,sharedDelay));
    }
    return this.wait(target);
  }

  // Avoid re-fetching the same unavailable raw file through multiple API
  // aliases. An explicit read, a changed offset or expiry can make progress.
  mayFallback(raw:string, offset:number) {
    const until = this.unavailable.get(identity(raw+" "+offset));
    return !until || !this.stillCurrent(until);
  }
  failedFallback(raw:string, offset:number) {
    this.unavailable.set(identity(raw+" "+offset),this.expiry);
  }

  private key(call:ToolCall) {
    let url = call.arguments.url;
    try { if (typeof url === "string") url = new URL(url).href; } catch { /* invalid input */ }
    return identity(JSON.stringify([url,call.arguments.offset ?? 0]));
  }

  blocked(call:ToolCall) {
    if (call.name !== "web_fetch") return false;
    this.beginCall();
    const stall = this.stalls.get(this.key(call));
    return !!stall && stall.count >= 2 && performance.now() < stall.until;
  }

  settled(call: ToolCall, result:ToolResult) {
    // An unsupported tool or another failed read is not progress. Keep the
    // guard even if an attempted shell command separates identical requests.
    if (result.outcome?.kind === "success" && result.outcome.data.kind !== "page_reference") {
      this.stalls.clear();
      return true;
    }
    if (call.name === "web_fetch") {
      const key = this.key(call);
      const previous = this.stalls.get(key);
      const count = previous && performance.now() < previous.until ? previous.count + 1 : 1;
      this.stalls.set(key,{count,until:this.expiry});
    }
    return false;
  }
}

const tasks = new WeakMap<AbortSignal,RecoveryPolicy>();
export function taskRecovery(signal:AbortSignal) {
  let policy = tasks.get(signal);
  if (!policy) tasks.set(signal,policy = new RecoveryPolicy());
  return policy;
}

/** One invocation owns its deadline, evidence and single additional attempt. */
export class WebRead {
  private readonly end = performance.now() + deadlineMs;
  private readonly deadline = new AbortController();
  readonly signal: AbortSignal;
  readonly evidence: ReadEvidence = {attempts:0};

  private readonly inScope: () => boolean;
  readonly policy: RecoveryPolicy;
  constructor(cancelled: AbortSignal, inScope: () => boolean) {
    this.policy = taskRecovery(cancelled);
    this.policy.beginCall();
    this.inScope = inScope;
    this.signal = AbortSignal.any([cancelled, this.deadline.signal]);
  }

  check(): void {
    if (performance.now() >= this.end) this.deadline.abort(timeout());
    this.signal.throwIfAborted();
  }

  async run<T>(read: () => Promise<T>): Promise<T> {
    const alarm = setTimeout(() => this.deadline.abort(timeout()), Math.ceil(this.end - performance.now()));
    try {
      this.check();
      const result = await interruptible(this.signal, read);
      this.check();
      return result;
    } finally { clearTimeout(alarm); }
  }

  private checkWait(target: URL) {
    const wait = this.policy.wait(target);
    if (!wait) return;
    this.evidence.waitSeconds = Math.max(1,seconds(wait.until - performance.now()));
    this.evidence.deferred = true;
    throw new DeferredRead(wait.status, wait.rateLimited);
  }

  async get<T>(endpoint: string, read: (signal: AbortSignal, observe: ObserveRead) => Promise<T>, policy: "retry" | "license" | "once" = "retry"): Promise<T> {
    const stats = this.evidence;
    this.check();
    if (!this.inScope()) throw new Denied("Public read scope changed");
    let current = new URL(endpoint);
    this.checkWait(current);
    const first = policy !== "once" && stats.attempts === 0;
    const trial = new AbortController();
    const signal = first ? AbortSignal.any([this.signal, trial.signal]) : this.signal;
    // Once headers arrive the document owns the remaining budget. Never
    // restart a body, redirect chain, overview or fallback after a timeout.
    const trialEnd = performance.now() + deadlineMs / 2;
    const alarm = first ? setTimeout(() => trial.abort(timeout()), deadlineMs / 2) : undefined;
    let received = false;
    const observe: ObserveRead = (phase, target) => {
      this.check();
      if (first && !received && performance.now() >= trialEnd) trial.abort(timeout());
      signal.throwIfAborted();
      if (phase === "target" && target) {
        current = target;
        this.checkWait(current);
      }
      if (phase === "check") stats.sent ??= 0;
      if (phase === "send") stats.sent = (stats.sent ?? 0) + 1;
      if (phase === "redirect") stats.redirects = (stats.redirects ?? 0) + 1;
      if (phase === "response") {
        received = true;
        clearTimeout(alarm);
      }
    };
    stats.attempts++;
    try {
      return await interruptible(signal, () => read(signal, observe));
    } catch (error) {
      clearTimeout(alarm);
      this.check();
      if (error instanceof DeferredRead) throw error;
      const reason = transient(trial.signal.aborted ? trial.signal.reason : error, received);
      const http = error instanceof UpstreamHttpError && !trial.signal.aborted ? error : undefined;
      const hold = http && this.policy.record(current,http);
      const after = hold ? Math.max(1,hold.until-performance.now()) : http?.retryAfterMs;
      const wait = Math.max(100, after ?? 0);
      if (http?.coreHoldMs || !first || !reason || (policy === "license" && reason === "HTTP 429") || stats.redirects ||
          !Number.isFinite(wait) || wait > 2000 || performance.now() + wait >= this.end) {
        if (after !== undefined && after > 0) stats.waitSeconds = seconds(after);
        throw error;
      }
      // Use a monotonic clock even for absolute dates converted by the transport.
      const ready = performance.now() + wait;
      let timer!: NodeJS.Timeout;
      try {
        do {
          await interruptible(this.signal, () => new Promise<void>(resolve => {
            timer = setTimeout(resolve, Math.max(1, Math.ceil(ready - performance.now())));
          }));
          this.check();
        } while (performance.now() < ready);
      } finally { clearTimeout(timer); }
      this.policy.beginCall(); // the internal retry consumed any earlier short hold
      return this.get(endpoint, (next, observer) => {
        stats.retry = reason;
        return read(next, observer);
      }, "once");
    } finally { clearTimeout(alarm); }
  }
}
