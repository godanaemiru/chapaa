import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Transaction } from "../../core/types.js";
import type { ProviderContext } from "../types.js";
import {
  ACCEPTED,
  PROCESSED,
  apiError,
  completedAt,
  conversationIds,
  missingField,
  queueTimeoutReference,
  receiptNumber,
  resultEnvelope,
  scenarioFor,
} from "./shared.js";
import { scheduleOutcome } from "../outcome.js";

const REQUIRED = [
  "InitiatorName",
  "SecurityCredential",
  "CommandID",
  "Amount",
  "PartyA",
  "PartyB",
  "Remarks",
  "QueueTimeOutURL",
  "ResultURL",
] as const;

const COMMANDS = ["BusinessPayment", "SalaryPayment", "PromotionPayment"];

export function registerB2c(app: FastifyInstance, ctx: ProviderContext) {
  for (const version of ["v1", "v3"]) {
    app.post(`/mpesa/b2c/${version}/paymentrequest`, async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const missing = missingField(body, REQUIRED);
      if (missing) return apiError(reply, 400, "400.002.02", `Bad Request - Invalid ${missing}`);
      if (!COMMANDS.includes(String(body.CommandID))) {
        return apiError(reply, 400, "400.002.02", "Bad Request - Invalid CommandID");
      }
      const amount = Number(body.Amount);
      if (!Number.isFinite(amount) || amount < 1) {
        return apiError(reply, 400, "400.002.02", "Bad Request - Invalid Amount");
      }

      const phone = String(body.PartyB);
      const scenario = scenarioFor(ctx, req, reply, phone);
      if (!scenario) return reply;

      const ids = conversationIds();
      if (body.OriginatorConversationID) ids.OriginatorConversationID = String(body.OriginatorConversationID);

      const tx: Transaction = {
        id: randomUUID(),
        provider: "daraja",
        kind: "b2c",
        state: "pending",
        scenario,
        amount,
        phone,
        ids,
        callbackUrl: String(body.ResultURL),
        request: body,
        createdAt: new Date().toISOString(),
        attempts: [],
      };
      ctx.store.add(tx);

      await scheduleOutcome(ctx, tx, scenario, () => {
        tx.receipt = receiptNumber();
        if (scenario === "user_cancelled") {
          tx.state = "failed";
          tx.resultCode = 2001;
          tx.resultDesc = "The initiator information is invalid.";
        } else if (scenario === "insufficient_funds") {
          tx.state = "failed";
          tx.resultCode = 1;
          tx.resultDesc = "The balance is insufficient for the transaction";
        } else if (scenario === "timeout") {
          tx.state = "timeout";
          return undefined;
        } else {
          tx.state = "succeeded";
          tx.resultCode = 0;
          tx.resultDesc = PROCESSED;
        }

        const params =
          tx.state === "succeeded"
            ? [
                { Key: "TransactionAmount", Value: amount },
                { Key: "TransactionReceipt", Value: tx.receipt },
                { Key: "ReceiverPartyPublicName", Value: `${phone} - John Doe` },
                { Key: "TransactionCompletedDateTime", Value: completedAt() },
                { Key: "B2CUtilityAccountAvailableFunds", Value: 100000 },
                { Key: "B2CWorkingAccountAvailableFunds", Value: 100000 },
                { Key: "B2CRecipientIsRegisteredCustomer", Value: "Y" },
                { Key: "B2CChargesPaidAccountAvailableFunds", Value: 0 },
              ]
            : undefined;
        return resultEnvelope(tx, tx.resultCode as number, tx.resultDesc, queueTimeoutReference(tx), params);
      });

      return {
        ConversationID: ids.ConversationID,
        OriginatorConversationID: ids.OriginatorConversationID,
        ResponseCode: "0",
        ResponseDescription: ACCEPTED,
      };
    });
  }
}
