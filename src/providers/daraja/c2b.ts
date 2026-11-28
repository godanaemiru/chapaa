import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Transaction } from "../../core/types.js";
import type { ProviderContext } from "../types.js";
import { apiError, darajaTimestamp, missingField, receiptNumber, scenarioFor } from "./shared.js";

interface Registration {
  version?: string;
  ResponseType: string;
  ConfirmationURL: string;
  ValidationURL: string;
}

const maskMsisdn = (phone: string) => `${phone.slice(0, 4)} ***** ${phone.slice(-3)}`;

export function registerC2b(app: FastifyInstance, ctx: ProviderContext) {
  const registrations = ctx.store.namespace<Registration>("daraja.c2b.registrations");

  for (const version of ["v1", "v2"]) {
    app.post(`/mpesa/c2b/${version}/registerurl`, async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const missing = missingField(body, ["ShortCode", "ResponseType", "ConfirmationURL", "ValidationURL"]);
      if (missing) return apiError(reply, 400, "400.002.02", `Bad Request - Invalid ${missing}`);
      if (body.ResponseType !== "Completed" && body.ResponseType !== "Cancelled") {
        return apiError(reply, 400, "400.002.02", "Bad Request - Invalid ResponseType");
      }
      registrations.set(String(body.ShortCode), {
        version,
        ResponseType: body.ResponseType,
        ConfirmationURL: String(body.ConfirmationURL),
        ValidationURL: String(body.ValidationURL),
      });
      return {
        OriginatorCoversationID: randomUUID(),
        ResponseCode: "0",
        ResponseDescription: "Success",
      };
    });
  }

  const simulate = async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const missing = missingField(body, ["ShortCode", "CommandID", "Amount", "Msisdn"]);
    if (missing) return apiError(reply, 400, "400.002.02", `Bad Request - Invalid ${missing}`);
    if (body.CommandID !== "CustomerPayBillOnline" && body.CommandID !== "CustomerBuyGoodsOnline") {
      return apiError(reply, 400, "400.002.02", "Bad Request - Invalid CommandID");
    }
    const amount = Number(body.Amount);
    if (!Number.isFinite(amount) || amount < 1) {
      return apiError(reply, 400, "400.002.02", "Bad Request - Invalid Amount");
    }

    const phone = String(body.Msisdn);
    const scenario = scenarioFor(ctx, req, reply, phone);
    if (!scenario) return reply;

    const shortCode = String(body.ShortCode);
    const registration = registrations.get(shortCode);
    const transId = receiptNumber();

    const tx: Transaction = {
      id: randomUUID(),
      provider: "daraja",
      kind: "c2b",
      state: "pending",
      scenario,
      amount,
      phone,
      ids: { TransID: transId },
      ...(registration && { callbackUrl: registration.ConfirmationURL }),
      request: body,
      createdAt: new Date().toISOString(),
      attempts: [],
    };
    ctx.store.add(tx);

    const payload = {
      TransactionType: body.CommandID === "CustomerBuyGoodsOnline" ? "Buy Goods" : "Pay Bill",
      TransID: transId,
      TransTime: String(darajaTimestamp()),
      TransAmount: amount.toFixed(2),
      BusinessShortCode: shortCode,
      BillRefNumber: body.BillRefNumber ?? "",
      InvoiceNumber: "",
      OrgAccountBalance: "49197.00",
      ThirdPartyTransID: "",
      MSISDN: registration?.version === "v1" ? createHash("sha256").update(phone).digest("hex") : maskMsisdn(phone),
      FirstName: "John",
      MiddleName: "",
      LastName: "Doe",
    };

    const run = async () => {
      let accepted = true;
      if (registration) {
        const reply = (await ctx.dispatcher.send(tx, payload, registration.ValidationURL)) as
          | { ResultCode?: unknown; ResultDesc?: string }
          | undefined;
        if (reply === undefined) {
          accepted = registration.ResponseType === "Completed";
          if (!accepted) tx.resultDesc = "Validation URL unreachable";
        } else if (String(reply.ResultCode) !== "0") {
          accepted = false;
          tx.resultCode = String(reply.ResultCode);
          tx.resultDesc = reply.ResultDesc;
        }
      }

      if (!accepted) {
        tx.state = "failed";
        return;
      }
      tx.state = "succeeded";
      tx.receipt = transId;
      tx.resultCode = 0;
      tx.resultDesc = "Accepted";

      if (scenario === "timeout") return;
      if (scenario === "early_callback") {
        await ctx.dispatcher.deliverNow(tx, payload);
        return;
      }
      const delay = scenario === "delayed_callback" ? ctx.config.delayedCallbackMs : 0;
      ctx.dispatcher.schedule(tx, payload, delay);
      if (scenario === "duplicate_callback") ctx.dispatcher.schedule(tx, payload, delay + 250);
    };

    if (scenario === "early_callback") {
      await run();
    } else {
      const timer = setTimeout(() => void run(), ctx.config.callbackDelayMs);
      timer.unref();
    }

    return {
      OriginatorCoversationID: randomUUID(),
      ResponseCode: "0",
      ResponseDescription: "Accept the service request successfully.",
    };
  };

  for (const version of ["v1", "v2"]) app.post(`/mpesa/c2b/${version}/simulate`, simulate);
}
