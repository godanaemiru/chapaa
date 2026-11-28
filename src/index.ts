#!/usr/bin/env node
import type { ConfigOverrides } from "./core/types.js";
import { buildServer } from "./server.js";

const num = (name: string): number | undefined =>
  process.env[name] ? Number(process.env[name]) : undefined;

const config: ConfigOverrides = { chaos: {}, retry: {} };

const callbackDelay = num("MOBISIM_CALLBACK_DELAY_MS");
if (callbackDelay !== undefined) config.callbackDelayMs = callbackDelay;
const delayedCallback = num("MOBISIM_DELAYED_CALLBACK_MS");
if (delayedCallback !== undefined) config.delayedCallbackMs = delayedCallback;
if (process.env.MOBISIM_REWRITE_LOCALHOST_TO) config.rewriteLocalhostTo = process.env.MOBISIM_REWRITE_LOCALHOST_TO;

if (process.env.MOBISIM_DB) config.dbPath = process.env.MOBISIM_DB;

const httpErrorRate =num("MOBISIM_CHAOS_HTTP_ERROR_RATE");
if (httpErrorRate !== undefined) config.chaos!.httpErrorRate = httpErrorRate;
const outcomeFailureRate = num("MOBISIM_CHAOS_OUTCOME_FAILURE_RATE");
if (outcomeFailureRate !== undefined) config.chaos!.outcomeFailureRate = outcomeFailureRate;
const jitter = num("MOBISIM_CHAOS_CALLBACK_JITTER_MS");
if (jitter !== undefined) config.chaos!.callbackJitterMs = jitter;
const seed = num("MOBISIM_CHAOS_SEED");
if (seed !== undefined) config.chaos!.seed = seed;
const latency = process.env.MOBISIM_CHAOS_LATENCY_MS;
if (latency) {
  const [min, max] = latency.split("-").map(Number);
  config.chaos!.latencyMs = { min: min!, max: max ?? min! };
}

const maxAttempts = num("MOBISIM_RETRY_MAX_ATTEMPTS");
if (maxAttempts !== undefined) config.retry!.maxAttempts = maxAttempts;
const baseDelay = num("MOBISIM_RETRY_BASE_DELAY_MS");
if (baseDelay !== undefined) config.retry!.baseDelayMs = baseDelay;
const factor = num("MOBISIM_RETRY_FACTOR");
if (factor !== undefined) config.retry!.factor = factor;

const app = buildServer(config, true);

const port = num("PORT") ?? 8080;
await app.listen({ port, host: "0.0.0.0" });
app.log.info(`Inspector: http://localhost:${port}/__mobisim/`);
