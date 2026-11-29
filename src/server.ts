import Fastify, { type FastifyInstance } from "fastify";
import { CallbackDispatcher } from "./core/callbacks.js";
import { Chaos } from "./core/chaos.js";
import { Persistence } from "./core/persistence.js";
import { Store } from "./core/store.js";
import { DEFAULT_CONFIG, type Config, type ConfigOverrides } from "./core/types.js";
import { inspectorRoutes } from "./inspector/routes.js";
import { darajaProvider } from "./providers/daraja/index.js";
import { momoProvider } from "./providers/momo/index.js";
import type { ProviderContext } from "./providers/types.js";

export function buildServer(overrides: ConfigOverrides = {}, logger = false): FastifyInstance {
  const config: Config = {
    ...DEFAULT_CONFIG,
    ...overrides,
    chaos: {
      ...DEFAULT_CONFIG.chaos,
      ...overrides.chaos,
      latencyMs: { ...DEFAULT_CONFIG.chaos.latencyMs, ...overrides.chaos?.latencyMs },
    },
    retry: { ...DEFAULT_CONFIG.retry, ...overrides.retry },
    auth: { ...DEFAULT_CONFIG.auth, ...overrides.auth },
  };
  const chaos = new Chaos(config.chaos);
  const ctx: ProviderContext = {
    store: new Store(config.dbPath ? new Persistence(config.dbPath) : undefined),
    dispatcher: new CallbackDispatcher(config, () => chaos.callbackJitter()),
    chaos,
    config,
  };

  const app = Fastify({ logger, routerOptions: { ignoreTrailingSlash: true } });

  // Real clients often send "Content-Type: application/json" on body-less POSTs (MoMo token, API key); Fastify rejects that by default.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    if (body === "") return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch (err) {
      done(Object.assign(err as Error, { statusCode: 400 }), undefined);
    }
  });

  // Some SDKs send "application/x-www-form-urlencoded" on body-less POSTs (MoMo token/API key); the real API accepts it.
  app.addContentTypeParser("*", { parseAs: "string" }, (_req, body, done) => done(null, undefined));

  app.addHook("onRequest", async (req, reply) => {
    if (req.url.startsWith("/__jaribio")) return;
    const wait = ctx.chaos.latency();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    if (ctx.chaos.httpError()) {
      return reply.code(503).send({ errorCode: "jaribio.chaos", errorMessage: "Injected failure (chaos mode)" });
    }
  });

  // Safaricom answers unknown routes with an empty 404 (observed on the sandbox).
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/mpesa") || req.url.startsWith("/oauth")) return reply.code(404).send();
    return reply.code(404).send({ message: `Route ${req.method}:${req.url} not found`, error: "Not Found", statusCode: 404 });
  });

  app.register(inspectorRoutes(ctx));
  app.register(darajaProvider(ctx));
  app.register(momoProvider(ctx));
  app.addHook("onClose", async () => {
    ctx.dispatcher.clear();
    ctx.store.close();
  });
  return app;
}
