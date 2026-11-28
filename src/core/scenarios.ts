import { SCENARIOS, type Scenario } from "./types.js";

const MAGIC_PHONES: Record<string, Scenario> = {
  "254700000001": "user_cancelled",
  "254700000002": "insufficient_funds",
  "254700000003": "timeout",
  "254700000004": "duplicate_callback",
  "254700000005": "delayed_callback",
  "254700000006": "early_callback",
  "46733123456": "early_callback",
  "46733123451": "user_cancelled",
  "46733123452": "insufficient_funds",
  "46733123453": "timeout",
  "46733123454": "duplicate_callback",
  "46733123455": "delayed_callback",
};

export const CHAOS_OUTCOMES: readonly Scenario[] = SCENARIOS.filter((s) => s !== "success");

export function isScenario(value: string): value is Scenario {
  return (SCENARIOS as readonly string[]).includes(value);
}

export function outcomeScenario(
  scenario: Scenario,
): "success" | "user_cancelled" | "insufficient_funds" | "timeout" {
  return scenario === "duplicate_callback" || scenario === "delayed_callback" || scenario === "early_callback"
    ? "success"
    : scenario;
}

export function explicitScenario(phone: string, override?: string): Scenario | undefined {
  if (override && isScenario(override)) return override;
  return MAGIC_PHONES[phone];
}
