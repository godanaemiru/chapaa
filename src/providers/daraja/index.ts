import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type { Transaction } from "../../core/types.js";
import type { ProviderContext, ProviderPlugin } from "../types.js";
import { registerAdmin } from "./admin.js";
import { registerB2c } from "./b2c.js";
import { registerC2b } from "./c2b.js";
import { TokenBook, basicCredentials, bearer } from "../../core/tokens.js";
import { outcomeScenario } from "../../core/scenarios.js";
import { scheduleOutcome } from "../outcome.js";
import { apiError, completedAt, darajaTimestamp, missingField, receiptNumber, scenarioFor } from "./shared.js";

const REQUIRED_STK_FIELDS = [
  "BusinessShortCode",
  "Password",
  "Timestamp",
  "TransactionType",
  "Amount",
  "PartyA",
  "PartyB",
  "PhoneNumber",
  "CallBackURL",
  "AccountReference",
] as const;

const OUTCOMES: Record<
  ReturnType<typeof outcomeScenario>,
  { code: number; desc: string; state: Transaction["state"] }
> = {
  success: { code: 0, desc: "The service request is processed successfully.", state: "succeeded" },
  user_cancelled: { code: 1032, desc: "Request Cancelled by user.", state: "failed" },
  insufficient_funds: {
    code: 1,
    desc: "The balance is insufficient for the transaction",
    state: "failed",
  },
  timeout: { code: 1037, desc: "DS timeout user cannot be reached", state: "timeout" },
};

function buildCallback(tx: Transaction) {
  const stkCallback: Record<string, unknown> = {
    MerchantRequestID: tx.ids.MerchantRequestID,
    CheckoutRequestID: tx.ids.CheckoutRequestID,
    ResultCode: tx.resultCode,
    ResultDesc: tx.resultDesc,
  };
  if (tx.state === "succeeded") {
    stkCallback.CallbackMetadata = {
      Item: [
        { Name: "Amount", Value: tx.amount },
        { Name: "MpesaReceiptNumber", Value: tx.receipt },
        { Name: "TransactionDate", Value: darajaTimestamp() },
        { Name: "PhoneNumber", Value: Number(tx.phone) },
      ],
    };
  }
  return { Body: { stkCallback } };
}

export const darajaProvider: ProviderPlugin = (ctx: ProviderContext) => async (app) => {
  const tokens = new TokenBook(() => ctx.config.auth.tokenTtlMs);

  app.addHook("onRequest", async (req, reply) => {
    if (req.url.startsWith("/oauth/")) return;
    if (!req.headers.authorization?.startsWith("Bearer ")) {
      return apiError(reply, 404, "404.001.04", "Invalid Authentication Header");
    }
    if (ctx.config.auth.strict && !tokens.isValid(bearer(req.headers.authorization))) {
      return apiError(reply, 404, "404.001.03", "Invalid Access Token");
    }
  });

  app.get("/oauth/v1/generate", async (req, reply) => {
    if (!req.headers.authorization?.startsWith("Basic ")) {
      return apiError(reply, 400, "400.008.01", "Invalid Authentication passed");
    }
    const { strict, darajaKey, darajaSecret } = ctx.config.auth;
    if (strict) {
      const creds = basicCredentials(req.headers.authorization);
      const wrong = !creds || (darajaKey !== undefined && (creds.user !== darajaKey || creds.secret !== darajaSecret));
      if (wrong) return reply.code(400).send();
    }
    const token = randomBytes(16).toString("hex");
    tokens.issue(token);
    return { access_token: token, expires_in: "3599" };
  });

  app.post("/mpesa/stkpush/v1/processrequest", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const missing = missingField(body, REQUIRED_STK_FIELDS);
    if (missing) return apiError(reply, 400, "400.002.02", `Bad Request - Invalid ${missing}`);
    const amount = Number(body.Amount);
    if (!Number.isFinite(amount) || amount < 1) {
      return apiError(reply, 400, "400.002.02", "Bad Request - Invalid Amount");
    }
    if (String(body.AccountReference).length > 12) {
      return apiError(reply, 400, "400.002.02", "Bad Request - Invalid AccountReference");
    }

    const phone = String(body.PhoneNumber);
    const scenario = scenarioFor(ctx, req, reply, phone);
    if (!scenario) return reply;

    const ids = {
      MerchantRequestID: `${Math.floor(Math.random() * 90000) + 10000}-${Math.floor(Math.random() * 9e7) + 1e7}-1`,
      CheckoutRequestID: `ws_CO_${completedAt().replace(/\D/g, "")}${randomInt(100_000, 1_000_000)}`,
    };

    const tx: Transaction = {
      id: randomUUID(),
      provider: "daraja",
      kind: "stk_push",
      state: "pending",
      scenario,
      amount,
      phone,
      ids,
      callbackUrl: String(body.CallBackURL),
      request: body,
      createdAt: new Date().toISOString(),
      attempts: [],
    };
    ctx.store.add(tx);

    await scheduleOutcome(ctx, tx, scenario, () => {
      const outcome = OUTCOMES[outcomeScenario(scenario)];
      tx.state = outcome.state;
      tx.resultCode = outcome.code;
      tx.resultDesc = outcome.desc;
      if (outcome.state === "succeeded") tx.receipt = receiptNumber();
      return buildCallback(tx);
    });

    return {
      ...ids,
      ResponseCode: "0",
      ResponseDescription: "Success. Request accepted for processing",
      CustomerMessage: "Success. Request accepted for processing",
    };
  });

  app.post("/mpesa/stkpushquery/v1/query", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const checkoutId = String(body.CheckoutRequestID ?? "");
    const tx = ctx.store.findByExternalId("CheckoutRequestID", checkoutId);
    if (!tx) {
      return apiError(reply, 400, "400.002.02", "Bad Request - Invalid CheckoutRequestID");
    }
    // Observed on the real sandbox: a pending payment is a normal 200 with result code 4999, not an HTTP error.
    const pending = tx.state === "pending";
    return {
      ResponseCode: "0",
      ResponseDescription: "The service request has been accepted successfully",
      MerchantRequestID: tx.ids.MerchantRequestID,
      CheckoutRequestID: tx.ids.CheckoutRequestID,
      ResultCode: pending ? "4999" : String(tx.resultCode),
      ResultDesc: pending ? "The transaction is still under processing" : tx.resultDesc,
    };
  });

  registerC2b(app, ctx);
  registerB2c(app, ctx);
  registerAdmin(app, ctx);
};
