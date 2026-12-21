import type { ReadEvidence } from "../protocol/tool-outcome.ts";
import { Denied, ProxyTransportError, UpstreamHttpError, type ObserveRead } from "../sandbox/native/network.ts";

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

/** One invocation owns its deadline, evidence and single additional attempt. */
export class WebRead {
  private readonly end = performance.now() + deadlineMs;
  private readonly deadline = new AbortController();
  readonly signal: AbortSignal;
  readonly evidence: ReadEvidence = {attempts:0};

  private readonly inScope: () => boolean;
  constructor(cancelled: AbortSignal, inScope: () => boolean) {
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

  async get<T>(read: (signal: AbortSignal, observe: ObserveRead) => Promise<T>, policy: "retry" | "license" | "once" = "retry"): Promise<T> {
    const stats = this.evidence;
    this.check();
    if (!this.inScope()) throw new Denied("Public read scope changed");
    const first = policy !== "once" && stats.attempts === 0;
    const trial = new AbortController();
    const signal = first ? AbortSignal.any([this.signal, trial.signal]) : this.signal;
    // Once headers arrive the document owns the remaining budget. Never
    // restart a body, redirect chain, overview or fallback after a timeout.
    const trialEnd = performance.now() + deadlineMs / 2;
    const alarm = first ? setTimeout(() => trial.abort(timeout()), deadlineMs / 2) : undefined;
    let received = false;
    const observe: ObserveRead = phase => {
      this.check();
      if (first && !received && performance.now() >= trialEnd) trial.abort(timeout());
      signal.throwIfAborted();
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
      const reason = transient(trial.signal.aborted ? trial.signal.reason : error, received);
      const after = error instanceof UpstreamHttpError ? error.retryAfterMs : undefined;
      const wait = Math.max(100, after ?? 0);
      if (!first || !reason || (policy === "license" && reason === "HTTP 429") || stats.redirects ||
          wait > 2000 || performance.now() + wait >= this.end) {
        if (after !== undefined && Number.isSafeInteger(after)) stats.waitSeconds = Math.ceil(after / 1000);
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
      return this.get((next, observer) => {
        stats.retry = reason;
        return read(next, observer);
      }, "once");
    } finally { clearTimeout(alarm); }
  }
}
