#!/usr/bin/env node
import type { ConfigOverrides } from "./core/types.js";
import { buildServer } from "./server.js";

const num = (name: string): number | undefined =>
  process.env[name] ? Number(process.env[name]) : undefined;

const config: ConfigOverrides = { chaos: {}, retry: {}, auth: {} };

const callbackDelay = num("CHAPAA_CALLBACK_DELAY_MS");
if (callbackDelay !== undefined) config.callbackDelayMs = callbackDelay;
const delayedCallback = num("CHAPAA_DELAYED_CALLBACK_MS");
if (delayedCallback !== undefined) config.delayedCallbackMs = delayedCallback;
if (process.env.CHAPAA_REWRITE_LOCALHOST_TO) config.rewriteLocalhostTo = process.env.CHAPAA_REWRITE_LOCALHOST_TO;

if (process.env.CHAPAA_DB) config.dbPath = process.env.CHAPAA_DB;

const httpErrorRate = num("CHAPAA_CHAOS_HTTP_ERROR_RATE");
if (httpErrorRate !== undefined) config.chaos!.httpErrorRate = httpErrorRate;
const outcomeFailureRate = num("CHAPAA_CHAOS_OUTCOME_FAILURE_RATE");
if (outcomeFailureRate !== undefined) config.chaos!.outcomeFailureRate = outcomeFailureRate;
const jitter = num("CHAPAA_CHAOS_CALLBACK_JITTER_MS");
if (jitter !== undefined) config.chaos!.callbackJitterMs = jitter;
const seed = num("CHAPAA_CHAOS_SEED");
if (seed !== undefined) config.chaos!.seed = seed;
const latency = process.env.CHAPAA_CHAOS_LATENCY_MS;
if (latency) {
  const [min, max] = latency.split("-").map(Number);
  config.chaos!.latencyMs = { min: min!, max: max ?? min! };
}

const maxAttempts = num("CHAPAA_RETRY_MAX_ATTEMPTS");
if (maxAttempts !== undefined) config.retry!.maxAttempts = maxAttempts;
const baseDelay = num("CHAPAA_RETRY_BASE_DELAY_MS");
if (baseDelay !== undefined) config.retry!.baseDelayMs = baseDelay;
const factor = num("CHAPAA_RETRY_FACTOR");
if (factor !== undefined) config.retry!.factor = factor;

if (process.env.CHAPAA_STRICT_AUTH === "1" || process.env.CHAPAA_STRICT_AUTH === "true") config.auth!.strict = true;
const tokenTtl = num("CHAPAA_TOKEN_TTL_MS");
if (tokenTtl !== undefined) config.auth!.tokenTtlMs = tokenTtl;
if (process.env.CHAPAA_DARAJA_CONSUMER_KEY) config.auth!.darajaKey = process.env.CHAPAA_DARAJA_CONSUMER_KEY;
if (process.env.CHAPAA_DARAJA_CONSUMER_SECRET) config.auth!.darajaSecret = process.env.CHAPAA_DARAJA_CONSUMER_SECRET;
if (process.env.CHAPAA_MOMO_SUBSCRIPTION_KEYS) config.auth!.momoSubscriptionKeys = process.env.CHAPAA_MOMO_SUBSCRIPTION_KEYS.split(",").map((k) => k.trim());

const app = buildServer(config, true);

const port = num("PORT") ?? 8080;
await app.listen({ port, host: "0.0.0.0" });
app.log.info(`Inspector: http://localhost:${port}/__chapaa/`);
