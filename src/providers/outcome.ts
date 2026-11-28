import type { Scenario, Transaction } from "../core/types.js";
import type { ProviderContext } from "./types.js";

/**
 * Resolves a pending transaction after the configured delay and delivers its callback.
 * `apply` mutates the transaction and returns the callback payload, or undefined for none.
 * For `early_callback` it runs now and the returned promise settles once the callback has
 * been delivered, so the caller can hold its HTTP response until then.
 */
export function scheduleOutcome(
  ctx: ProviderContext,
  tx: Transaction,
  scenario: Scenario,
  apply: () => unknown,
): Promise<void> | undefined {
  if (scenario === "early_callback") {
    return (async () => {
      const payload = apply();
      if (payload !== undefined) await ctx.dispatcher.deliverNow(tx, payload);
    })();
  }

  const timer = setTimeout(() => {
    const payload = apply();
    if (scenario === "timeout" || payload === undefined) return;
    const delay = scenario === "delayed_callback" ? ctx.config.delayedCallbackMs : 0;
    ctx.dispatcher.schedule(tx, payload, delay);
    if (scenario === "duplicate_callback") ctx.dispatcher.schedule(tx, payload, delay + 250);
  }, ctx.config.callbackDelayMs);
  timer.unref();
  return undefined;
}
