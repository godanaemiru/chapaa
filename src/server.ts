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
  };
  const chaos = new Chaos(config.chaos);
  const ctx: ProviderContext = {
    store: new Store(config.dbPath ? new Persistence(config.dbPath) : undefined),
    dispatcher: new CallbackDispatcher(config, () => chaos.callbackJitter()),
    chaos,
    config,
  };

  const app = Fastify({ logger, routerOptions: { ignoreTrailingSlash: true } });

  app.addHook("onRequest", async (req, reply) => {
    if (req.url.startsWith("/__mobisim")) return;
    const wait = ctx.chaos.latency();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    if (ctx.chaos.httpError()) {
      return reply.code(503).send({ errorCode: "mobisim.chaos", errorMessage: "Injected failure (chaos mode)" });
    }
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
