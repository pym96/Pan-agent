import { createHash } from "node:crypto";
import type { ReadEvidence } from "../protocol/tool-outcome.ts";
import { DeferredRead, Denied, ProxyTransportError, UpstreamHttpError, type ObserveRead } from "../sandbox/native/network.ts";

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
export type ReadWaits = Map<string,{until:number; status:number; rateLimited:boolean}>;
const identity = (href: string) => createHash("sha256").update(href).digest("hex");
const seconds = (ms: number) => Math.ceil(Math.min(Number.MAX_SAFE_INTEGER, ms) / 1000);

/** One invocation owns its deadline, evidence and single additional attempt. */
export class WebRead {
  private readonly end = performance.now() + deadlineMs;
  private readonly deadline = new AbortController();
  readonly signal: AbortSignal;
  readonly evidence: ReadEvidence = {attempts:0};

  private readonly inScope: () => boolean;
  private readonly waits: ReadWaits;
  constructor(cancelled: AbortSignal, inScope: () => boolean, waits: ReadWaits) {
    this.waits = waits;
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

  private checkWait(key: string) {
    const wait = this.waits.get(key);
    if (!wait) return;
    const remaining = wait.until - performance.now();
    if (remaining <= 0) { this.waits.delete(key); return; }
    this.evidence.waitSeconds = seconds(remaining);
    this.evidence.deferred = true;
    throw new DeferredRead(wait.status, wait.rateLimited);
  }

  async get<T>(endpoint: string, read: (signal: AbortSignal, observe: ObserveRead) => Promise<T>, policy: "retry" | "license" | "once" = "retry"): Promise<T> {
    const stats = this.evidence;
    this.check();
    if (!this.inScope()) throw new Denied("Public read scope changed");
    let key = identity(endpoint);
    this.checkWait(key);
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
        key = identity(target.href);
        this.checkWait(key);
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
      const after = error instanceof UpstreamHttpError ? error.retryAfterMs : undefined;
      if (error instanceof UpstreamHttpError && after !== undefined && after > 0 && !trial.signal.aborted) {
        // A valid decimal delay can exceed safe millisecond arithmetic. Hold
        // this endpoint for the rest of the task rather than clearing it.
        const until = Number.isSafeInteger(after) ? performance.now() + after : Infinity;
        if (until > (this.waits.get(key)?.until ?? 0))
          this.waits.set(key, {until, status:error.status, rateLimited:error.rateLimited});
      }
      const wait = Math.max(100, after ?? 0);
      if (!first || !reason || (policy === "license" && reason === "HTTP 429") || stats.redirects ||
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
      return this.get(endpoint, (next, observer) => {
        stats.retry = reason;
        return read(next, observer);
      }, "once");
    } finally { clearTimeout(alarm); }
  }
}
