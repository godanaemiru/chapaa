import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Transaction } from "../../core/types.js";
import type { ProviderContext } from "../types.js";
import {
  ACCEPTED,
  PROCESSED,
  apiError,
  conversationIds,
  darajaTimestamp,
  missingField,
  queueTimeoutReference,
  receiptNumber,
  resultEnvelope,
  scenarioFor,
} from "./shared.js";
import { scheduleOutcome } from "../outcome.js";

const COMMON = ["Initiator", "SecurityCredential", "CommandID", "TransactionID", "QueueTimeOutURL", "ResultURL"] as const;

const STATUS_LABEL: Record<Transaction["state"], string> = {
  pending: "Pending",
  succeeded: "Completed",
  failed: "Failed",
  timeout: "Failed",
  reversed: "Reversed",
};

export function registerAdmin(app: FastifyInstance, ctx: ProviderContext) {
  function create(
    req: FastifyRequest,
    reply: FastifyReply,
    kind: "transaction_status" | "reversal",
    required: readonly string[],
    expectedCommand: string,
    partyField: string,
  ) {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const missing = missingField(body, required);
    if (missing) {
      apiError(reply, 400, "400.002.02", `Bad Request - Invalid ${missing}`);
      return undefined;
    }
    if (body.CommandID !== expectedCommand) {
      apiError(reply, 400, "400.002.02", "Bad Request - Invalid CommandID");
      return undefined;
    }
    const original = ctx.store.findByReceipt(String(body.TransactionID));
    if (!original) {
      apiError(reply, 400, "400.002.02", "Bad Request - Invalid TransactionID");
      return undefined;
    }
    const phone = String(body[partyField] ?? "");
    const scenario = scenarioFor(ctx, req, reply, phone);
    if (!scenario) return undefined;

    const ids = conversationIds();
    const tx: Transaction = {
      id: randomUUID(),
      provider: "daraja",
      kind,
      state: "pending",
      scenario,
      amount: Number(body.Amount ?? original.amount),
      phone,
      ids,
      callbackUrl: String(body.ResultURL),
      request: body,
      createdAt: new Date().toISOString(),
      attempts: [],
    };
    ctx.store.add(tx);
    return { tx, original, scenario, ids };
  }

  const accepted = (ids: { ConversationID: string; OriginatorConversationID: string }) => ({
    ...ids,
    ResponseCode: "0",
    ResponseDescription: ACCEPTED,
  });

  app.post("/mpesa/transactionstatus/v1/query", async (req, reply) => {
    const made = create(req, reply, "transaction_status", [...COMMON, "PartyA", "IdentifierType"], "TransactionStatusQuery", "PartyA");
    if (!made) return reply;
    const { tx, original, scenario, ids } = made;

    await scheduleOutcome(ctx, tx, scenario, () => {
      tx.receipt = receiptNumber();
      tx.state = "succeeded";
      tx.resultCode = 0;
      tx.resultDesc = PROCESSED;
      return resultEnvelope(tx, 0, PROCESSED, { Key: "Occasion" }, [
        { Key: "DebitPartyName", Value: `${original.phone} - John Doe` },
        { Key: "OriginatorConversationID", Value: original.ids.OriginatorConversationID ?? "" },
        { Key: "InitiatedTime", Value: String(darajaTimestamp(new Date(original.createdAt))) },
        { Key: "DebitAccountType", Value: "Utility Account" },
        { Key: "DebitPartyCharges", Value: "" },
        { Key: "TransactionReason" },
        { Key: "ReasonType", Value: "Business Payment" },
        { Key: "TransactionStatus", Value: STATUS_LABEL[original.state] },
        { Key: "FinalisedTime", Value: String(darajaTimestamp()) },
        { Key: "Amount", Value: String(original.amount) },
        { Key: "ConversationID", Value: original.ids.ConversationID ?? "" },
        { Key: "ReceiptNo", Value: original.receipt ?? "" },
      ]);
    });
    return accepted(ids);
  });

  app.post("/mpesa/reversal/v1/request", async (req, reply) => {
    const made = create(req, reply, "reversal", [...COMMON, "Amount", "ReceiverParty"], "TransactionReversal", "ReceiverParty");
    if (!made) return reply;
    const { tx, original, scenario, ids } = made;

    await scheduleOutcome(ctx, tx, scenario, () => {
      tx.receipt = receiptNumber();
      const reference = queueTimeoutReference(tx);
      if (original.state !== "succeeded") {
        tx.state = "failed";
        tx.resultCode = "R000002";
        tx.resultDesc = "The OriginalTransactionID is invalid.";
        return resultEnvelope(tx, tx.resultCode, tx.resultDesc, reference);
      }
      original.state = "reversed";
      tx.state = "succeeded";
      tx.resultCode = 0;
      tx.resultDesc = PROCESSED;
      return resultEnvelope(tx, 0, PROCESSED, reference, [
        { Key: "DebitAccountBalance", Value: "Utility Account|KES|100000.00|100000.00|0.00|0.00" },
        { Key: "Amount", Value: tx.amount },
        { Key: "TransCompletedTime", Value: darajaTimestamp() },
        { Key: "OriginalTransactionID", Value: original.receipt ?? "" },
        { Key: "Charge", Value: 0 },
        { Key: "CreditPartyPublicName", Value: `${original.phone} - John Doe` },
        { Key: "DebitPartyPublicName", Value: "600000 - Jaribio Shortcode" },
      ]);
    });
    return accepted(ids);
  });

  app.post("/mpesa/accountbalance/v1/query", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const missing = missingField(body, ["CommandID", "PartyA", "QueueTimeOutURL", "ResultURL"]);
    if (missing) return apiError(reply, 400, "400.002.02", `Bad Request - Invalid ${missing}`);
    if (body.CommandID !== "AccountBalance") return apiError(reply, 400, "400.002.02", "Bad Request - Invalid CommandID");

    const phone = String(body.PartyA);
    const scenario = scenarioFor(ctx, req, reply, phone);
    if (!scenario) return reply;

    const ids = conversationIds();
    const tx: Transaction = {
      id: randomUUID(),
      provider: "daraja",
      kind: "account_balance",
      state: "pending",
      scenario,
      amount: 0,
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
      tx.state = "succeeded";
      tx.resultCode = 0;
      tx.resultDesc = PROCESSED;
      return resultEnvelope(tx, 0, PROCESSED, queueTimeoutReference(tx), [
        {
          Key: "AccountBalance",
          Value: [
            "Working Account|KES|700000.00|700000.00|0.00|0.00",
            "Float Account|KES|0.00|0.00|0.00|0.00",
            "Utility Account|KES|228037.00|228037.00|0.00|0.00",
            "Charges Paid Account|KES|-1540.00|-1540.00|0.00|0.00",
            "Organization Settlement Account|KES|0.00|0.00|0.00|0.00",
          ].join("&"),
        },
        { Key: "BOCompletedTime", Value: darajaTimestamp() },
      ]);
    });
    return accepted(ids);
  });
}
