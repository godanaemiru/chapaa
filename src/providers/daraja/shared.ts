import { randomInt, randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { isScenario } from "../../core/scenarios.js";
import type { Scenario, Transaction } from "../../core/types.js";
import type { ProviderContext } from "../types.js";

export function apiError(reply: FastifyReply, status: number, errorCode: string, errorMessage: string) {
  return reply.code(status).send({ requestId: randomUUID(), errorCode, errorMessage });
}

export function darajaTimestamp(date = new Date()): number {
  return Number(date.toISOString().replace(/\D/g, "").slice(0, 14));
}

const RECEIPT_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789";

export function receiptNumber(): string {
  let out = "";
  for (let i = 0; i < 10; i++) out += RECEIPT_CHARS[randomInt(RECEIPT_CHARS.length)];
  return out;
}

export function missingField(body: Record<string, unknown>, fields: readonly string[]): string | undefined {
  return fields.find((f) => body[f] === undefined || body[f] === "");
}

export function scenarioFor(
  ctx: ProviderContext,
  req: FastifyRequest,
  reply: FastifyReply,
  phone: string,
): Scenario | undefined {
  const raw = req.headers["x-jaribio-scenario"] ?? req.headers["x-chapaa-scenario"];
  const override = Array.isArray(raw) ? raw[0] : raw;
  if (override && !isScenario(override)) {
    apiError(reply, 400, "jaribio.unknown_scenario", `Unknown scenario: ${override}`);
    return undefined;
  }
  return ctx.chaos.resolve(phone, override);
}

export type KeyValue = { Key: string; Value?: unknown };

export function resultEnvelope(
  tx: Transaction,
  code: number | string,
  desc: string,
  reference: KeyValue,
  params?: KeyValue[],
) {
  return {
    Result: {
      ResultType: 0,
      ResultCode: code,
      ResultDesc: desc,
      OriginatorConversationID: tx.ids.OriginatorConversationID,
      ConversationID: tx.ids.ConversationID,
      TransactionID: tx.receipt,
      ...(params && { ResultParameters: { ResultParameter: params } }),
      ReferenceData: { ReferenceItem: reference },
    },
  };
}

export function queueTimeoutReference(tx: Transaction): KeyValue {
  return { Key: "QueueTimeoutURL", Value: (tx.request as Record<string, unknown>).QueueTimeOutURL };
}

export function completedAt(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(date.getUTCDate())}.${p(date.getUTCMonth() + 1)}.${date.getUTCFullYear()} ${p(date.getUTCHours())}:${p(date.getUTCMinutes())}:${p(date.getUTCSeconds())}`;
}

export const ACCEPTED = "Accept the service request successfully.";
export const PROCESSED = "The service request is processed successfully.";

export function conversationIds(): { ConversationID: string; OriginatorConversationID: string } {
  return {
    ConversationID: `AG_${darajaTimestamp()}_${receiptNumber().toLowerCase()}${receiptNumber().toLowerCase()}`,
    OriginatorConversationID: randomUUID(),
  };
}
