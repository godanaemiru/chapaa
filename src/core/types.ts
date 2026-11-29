export type ProviderName = "daraja" | "momo";

export type TxState = "pending" | "succeeded" | "failed" | "timeout" | "reversed";

export const SCENARIOS = [
  "success",
  "user_cancelled",
  "insufficient_funds",
  "timeout",
  "duplicate_callback",
  "delayed_callback",
  "early_callback",
] as const;

export type Scenario = (typeof SCENARIOS)[number];

export interface CallbackAttempt {
  at: string;
  url: string;
  payload: unknown;
  number: number;
  status?: number;
  error?: string;
}

export interface Transaction {
  id: string;
  provider: ProviderName;
  kind: string;
  state: TxState;
  scenario: Scenario;
  amount: number;
  phone: string;
  ids: Record<string, string>;
  callbackUrl?: string;
  callbackMethod?: "POST" | "PUT";
  callbackPayload?: unknown;
  request: unknown;
  resultCode?: number | string;
  resultDesc?: string;
  receipt?: string;
  createdAt: string;
  attempts: CallbackAttempt[];
}

export interface ChaosConfig {
  httpErrorRate: number;
  outcomeFailureRate: number;
  callbackJitterMs: number;
  latencyMs: { min: number; max: number };
  seed?: number;
}

export interface RetryConfig {
  maxAttempts: number;
  baseDelayMs: number;
  factor: number;
}

export interface AuthConfig {
  strict: boolean;
  tokenTtlMs: number;
  darajaKey?: string;
  darajaSecret?: string;
  momoSubscriptionKeys?: string[];
}

export interface Config {
  callbackDelayMs: number;
  delayedCallbackMs: number;
  rewriteLocalhostTo?: string;
  dbPath?: string;
  chaos: ChaosConfig;
  retry: RetryConfig;
  auth: AuthConfig;
}

export type ChaosPatch = Partial<Omit<ChaosConfig, "latencyMs">> & {
  latencyMs?: Partial<ChaosConfig["latencyMs"]>;
};

export type ConfigOverrides = Partial<Omit<Config, "chaos" | "retry" | "auth">> & {
  chaos?: ChaosPatch;
  retry?: Partial<RetryConfig>;
  auth?: Partial<AuthConfig>;
};

export const DEFAULT_CONFIG: Config = {
  callbackDelayMs: 2000,
  delayedCallbackMs: 90_000,
  chaos: { httpErrorRate: 0, outcomeFailureRate: 0, callbackJitterMs: 0, latencyMs: { min: 0, max: 0 } },
  retry: { maxAttempts: 1, baseDelayMs: 1000, factor: 2 },
  auth: { strict: false, tokenTtlMs: 3_600_000 },
};
