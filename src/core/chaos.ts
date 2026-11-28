import { CHAOS_OUTCOMES, explicitScenario } from "./scenarios.js";
import type { ChaosConfig, ChaosPatch, Scenario } from "./types.js";

function makeRng(seed?: number): () => number {
  if (seed === undefined) return Math.random;
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function validate(c: ChaosConfig): void {
  for (const key of ["httpErrorRate", "outcomeFailureRate"] as const) {
    if (!(c[key] >= 0 && c[key] <= 1)) throw new Error(`${key} must be between 0 and 1`);
  }
  if (!(c.callbackJitterMs >= 0)) throw new Error("callbackJitterMs must be >= 0");
  if (!(c.latencyMs.min >= 0 && c.latencyMs.max >= c.latencyMs.min)) {
    throw new Error("latencyMs must satisfy 0 <= min <= max");
  }
}

export class Chaos {
  private rng: () => number;

  constructor(public config: ChaosConfig) {
    validate(config);
    this.rng = makeRng(config.seed);
  }

  update(patch: ChaosPatch): void {
    const next: ChaosConfig = {
      ...this.config,
      ...patch,
      latencyMs: { ...this.config.latencyMs, ...patch.latencyMs },
    };
    validate(next);
    this.config = next;
    if ("seed" in patch) this.rng = makeRng(next.seed);
  }

  httpError(): boolean {
    return this.config.httpErrorRate > 0 && this.rng() < this.config.httpErrorRate;
  }

  latency(): number {
    const { min, max } = this.config.latencyMs;
    return max > 0 ? min + this.rng() * (max - min) : 0;
  }

  callbackJitter(): number {
    const max = this.config.callbackJitterMs;
    return max > 0 ? this.rng() * max : 0;
  }

  resolve(phone: string, override?: string): Scenario {
    const explicit = explicitScenario(phone, override);
    if (explicit) return explicit;
    if (this.config.outcomeFailureRate > 0 && this.rng() < this.config.outcomeFailureRate) {
      return CHAOS_OUTCOMES[Math.floor(this.rng() * CHAOS_OUTCOMES.length)]!;
    }
    return "success";
  }
}
