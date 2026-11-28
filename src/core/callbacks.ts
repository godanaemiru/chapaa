import type { CallbackAttempt, Config, Transaction } from "./types.js";

export class CallbackDispatcher {
  private timers = new Set<NodeJS.Timeout>();
  private generation = 0;

  constructor(
    private config: Config,
    private jitter: () => number = () => 0,
  ) {}

  schedule(tx: Transaction, payload: unknown, delayMs: number): void {
    tx.callbackPayload = payload;
    const generation = this.generation;
    this.later(delayMs + this.jitter(), () => void this.deliver(tx, payload, 1, generation));
  }

  async deliverNow(tx: Transaction, payload: unknown): Promise<void> {
    tx.callbackPayload = payload;
    await this.deliver(tx, payload, 1, this.generation);
  }

  async send(tx: Transaction, payload: unknown, urlOverride?: string): Promise<unknown> {
    const result = await this.post(tx, payload, urlOverride ?? tx.callbackUrl, 1);
    return result?.body;
  }

  clear(): void {
    this.generation++;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  private later(ms: number, fn: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    timer.unref();
    this.timers.add(timer);
  }

  private async deliver(tx: Transaction, payload: unknown, number: number, generation: number) {
    const result = await this.post(tx, payload, tx.callbackUrl, number);
    if (!result) return;
    const { status } = result.attempt;
    const ok = status !== undefined && status >= 200 && status < 300;
    const { maxAttempts, baseDelayMs, factor } = this.config.retry;
    if (ok || number >= maxAttempts || generation !== this.generation) return;
    this.later(baseDelayMs * factor ** (number - 1), () => void this.deliver(tx, payload, number + 1, generation));
  }

  private async post(tx: Transaction, payload: unknown, target: string | undefined, number: number) {
    if (!target) return undefined;
    const url = this.rewrite(target);
    const attempt: CallbackAttempt = { at: new Date().toISOString(), url, payload, number };
    tx.attempts.push(attempt);
    let body: unknown;
    try {
      const res = await fetch(url, {
        method: tx.callbackMethod ?? "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      attempt.status = res.status;
      body = await res.json().catch(() => undefined);
    } catch (err) {
      attempt.error = err instanceof Error ? err.message : String(err);
    }
    return { attempt, body };
  }

  private rewrite(raw: string): string {
    const target = this.config.rewriteLocalhostTo;
    if (!target) return raw;
    const url = new URL(raw);
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      url.hostname = target;
    }
    return url.toString();
  }
}
