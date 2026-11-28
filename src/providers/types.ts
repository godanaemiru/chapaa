import type { FastifyPluginAsync } from "fastify";
import type { CallbackDispatcher } from "../core/callbacks.js";
import type { Chaos } from "../core/chaos.js";
import type { Store } from "../core/store.js";
import type { Config } from "../core/types.js";

export interface ProviderContext {
  store: Store;
  dispatcher: CallbackDispatcher;
  chaos: Chaos;
  config: Config;
}

export type ProviderPlugin = (ctx: ProviderContext) => FastifyPluginAsync;
