import { randomUUID } from "node:crypto";
import type { Harness, Reply } from "./harness.js";

type Driver = () => Promise<Reply>;

const bearer = { authorization: "Bearer t" };

export function buildCases(h: Harness): Record<string, Driver> {
  const callback = (body: unknown): Reply => ({ body });

  const stk = (tag: string, phone = "254700000000") =>
    h.call("POST", "/mpesa/stkpush/v1/processrequest", {
      headers: bearer,
      payload: {
        BusinessShortCode: 174379,
        Password: "x",
        Timestamp: "20260101000000",
        TransactionType: "CustomerPayBillOnline",
        Amount: 10,
        PartyA: phone,
        PartyB: 174379,
        PhoneNumber: phone,
        CallBackURL: h.cb(tag),
        AccountReference: "ref",
        TransactionDesc: "desc",
      },
    });

  const stkQuery = (checkoutId: string) =>
    h.call("POST", "/mpesa/stkpushquery/v1/query", {
      headers: bearer,
      payload: { BusinessShortCode: 174379, Password: "x", Timestamp: "1", CheckoutRequestID: checkoutId },
    });

  const registerC2b = (tag: string) => {
    const shortCode = 700000 + h.next();
    return {
      shortCode,
      reply: h.call("POST", "/mpesa/c2b/v2/registerurl", {
        headers: bearer,
        payload: {
          ShortCode: shortCode,
          ResponseType: "Completed",
          ConfirmationURL: h.cb(tag),
          ValidationURL: `${h.base}/validate`,
        },
      }),
    };
  };

  const simulateC2b = (shortCode: number) =>
    h.call("POST", "/mpesa/c2b/v2/simulate", {
      headers: bearer,
      payload: { ShortCode: shortCode, CommandID: "CustomerPayBillOnline", Amount: 5, Msisdn: 254700000000, BillRefNumber: "account" },
    });

  const b2c = (tag: string, phone = "254700000000") =>
    h.call("POST", "/mpesa/b2c/v3/paymentrequest", {
      headers: bearer,
      payload: {
        OriginatorConversationID: randomUUID(),
        InitiatorName: "api",
        SecurityCredential: "x",
        CommandID: "BusinessPayment",
        Amount: 10,
        PartyA: 600992,
        PartyB: phone,
        Remarks: "payout",
        QueueTimeOutURL: `${h.base}/timeout`,
        ResultURL: h.cb(tag),
      },
    });

  const completedB2cReceipt = async () => {
    const tag = h.tag();
    await b2c(tag);
    const [result] = (await h.callbacks(tag)) as { Result: { TransactionID: string } }[];
    return result!.Result.TransactionID;
  };

  const adminBody = (command: string, receipt: string, tag: string, extra: object = {}) => ({
    Initiator: "api",
    SecurityCredential: "x",
    CommandID: command,
    TransactionID: receipt,
    QueueTimeOutURL: `${h.base}/timeout`,
    ResultURL: h.cb(tag),
    Remarks: "check",
    ...extra,
  });

  const txStatus = (receipt: string, tag: string) =>
    h.call("POST", "/mpesa/transactionstatus/v1/query", {
      headers: bearer,
      payload: adminBody("TransactionStatusQuery", receipt, tag, { PartyA: 600992, IdentifierType: 4 }),
    });

  const reverse = (receipt: string, tag: string) =>
    h.call("POST", "/mpesa/reversal/v1/request", {
      headers: bearer,
      payload: adminBody("TransactionReversal", receipt, tag, {
        Amount: 10,
        ReceiverParty: 600992,
        RecieverIdentifierType: 11,
      }),
    });

  const accountBalance = (tag: string) =>
    h.call("POST", "/mpesa/accountbalance/v1/query", {
      headers: bearer,
      payload: {
        Initiator: "api",
        SecurityCredential: "x",
        CommandID: "AccountBalance",
        PartyA: 600992,
        IdentifierType: 4,
        Remarks: "balance",
        QueueTimeOutURL: `${h.base}/timeout`,
        ResultURL: h.cb(tag),
      },
    });

  const momoHeaders = (ref: string, tag?: string) => ({
    ...bearer,
    "x-reference-id": ref,
    "x-target-environment": "sandbox",
    ...(tag && { "x-callback-url": h.cb(tag) }),
  });

  const momoPay = (ref: string, phone: string, tag?: string) =>
    h.call("POST", "/collection/v1_0/requesttopay", {
      headers: momoHeaders(ref, tag),
      payload: {
        amount: "10",
        currency: "EUR",
        externalId: "order-1",
        payer: { partyIdType: "MSISDN", partyId: phone },
        payerMessage: "pay",
        payeeNote: "note",
      },
    });

  const momoTransfer = (ref: string, tag?: string) =>
    h.call("POST", "/disbursement/v1_0/transfer", {
      headers: momoHeaders(ref, tag),
      payload: {
        amount: "5",
        currency: "EUR",
        externalId: "payout-1",
        payee: { partyIdType: "MSISDN", partyId: "46733123450" },
        payerMessage: "pay",
        payeeNote: "note",
      },
    });

  const momoStatus = (path: string, ref: string) => h.call("GET", `${path}/${ref}`, { headers: bearer });

  return {
    "daraja.oauth.token": () =>
      h.call("GET", "/oauth/v1/generate?grant_type=client_credentials", { headers: { authorization: "Basic eA==" } }),
    "daraja.error.missing_auth_header": () =>
      h.call("POST", "/mpesa/stkpush/v1/processrequest", { payload: {} }),
    "daraja.error.oauth_missing_auth": () => h.call("GET", "/oauth/v1/generate?grant_type=client_credentials"),
    "daraja.error.bad_request": () =>
      h.call("POST", "/mpesa/stkpush/v1/processrequest", { headers: bearer, payload: {} }),

    "daraja.stk.push.response": () => stk(h.tag()),
    "daraja.stk.callback.success": async () => {
      const tag = h.tag();
      await stk(tag);
      return callback((await h.callbacks(tag))[0]);
    },
    "daraja.stk.callback.cancelled": async () => {
      const tag = h.tag();
      await stk(tag, "254700000001");
      return callback((await h.callbacks(tag))[0]);
    },
    "daraja.stk.query.response": async () => {
      const tag = h.tag();
      const push = await stk(tag);
      await h.callbacks(tag);
      return stkQuery((push.body as { CheckoutRequestID: string }).CheckoutRequestID);
    },
    "daraja.stk.query.processing": async () => {
      const push = await stk(h.tag());
      return stkQuery((push.body as { CheckoutRequestID: string }).CheckoutRequestID);
    },

    "daraja.c2b.register.response": () => registerC2b(h.tag()).reply,
    "daraja.c2b.simulate.response": async () => {
      const { shortCode } = registerC2b(h.tag());
      return simulateC2b(shortCode);
    },
    "daraja.c2b.confirmation": async () => {
      const tag = h.tag();
      const { shortCode, reply } = registerC2b(tag);
      await reply;
      await simulateC2b(shortCode);
      return callback((await h.callbacks(tag))[0]);
    },

    "daraja.b2c.response": () => b2c(h.tag()),
    "daraja.b2c.result.success": async () => {
      const tag = h.tag();
      await b2c(tag);
      return callback((await h.callbacks(tag))[0]);
    },
    "daraja.b2c.result.failure": async () => {
      const tag = h.tag();
      await b2c(tag, "254700000001");
      return callback((await h.callbacks(tag))[0]);
    },

    "daraja.txstatus.response": async () => txStatus(await completedB2cReceipt(), h.tag()),
    "daraja.txstatus.result.success": async () => {
      const tag = h.tag();
      await txStatus(await completedB2cReceipt(), tag);
      return callback((await h.callbacks(tag))[0]);
    },

    "daraja.reversal.response": async () => reverse(await completedB2cReceipt(), h.tag()),
    "daraja.reversal.result.success": async () => {
      const tag = h.tag();
      await reverse(await completedB2cReceipt(), tag);
      return callback((await h.callbacks(tag))[0]);
    },
    "daraja.reversal.result.failure": async () => {
      const tag = h.tag();
      const receipt = await completedB2cReceipt();
      await reverse(receipt, tag);
      await h.callbacks(tag);
      await reverse(receipt, tag);
      return callback((await h.callbacks(tag, 2))[1]);
    },
    "daraja.reversal.error.invalid_transaction": () => reverse("NOSUCHTXN1", h.tag()),

    "daraja.balance.response": () => accountBalance(h.tag()),
    "daraja.balance.result.success": async () => {
      const tag = h.tag();
      await accountBalance(tag);
      return callback((await h.callbacks(tag))[0]);
    },

    "momo.apiuser.create": () =>
      h.call("POST", "/v1_0/apiuser", {
        headers: { "x-reference-id": randomUUID() },
        payload: { providerCallbackHost: "example.com" },
      }),
    "momo.apikey.create": async () => {
      const id = randomUUID();
      await h.call("POST", "/v1_0/apiuser", { headers: { "x-reference-id": id }, payload: { providerCallbackHost: "example.com" } });
      return h.call("POST", `/v1_0/apiuser/${id}/apikey`);
    },
    "momo.token": () => h.call("POST", "/collection/token/", { headers: { authorization: "Basic eA==" } }),
    "momo.requesttopay.response": () => momoPay(randomUUID(), "46733123450"),
    "momo.transfer.response": () => momoTransfer(randomUUID()),
    "momo.requesttopay.status.successful": async () => {
      const ref = randomUUID();
      const tag = h.tag();
      await momoPay(ref, "46733123450", tag);
      await h.callbacks(tag);
      return momoStatus("/collection/v1_0/requesttopay", ref);
    },
    "momo.requesttopay.status.failed": async () => {
      const ref = randomUUID();
      const tag = h.tag();
      await momoPay(ref, "46733123452", tag);
      await h.callbacks(tag);
      return momoStatus("/collection/v1_0/requesttopay", ref);
    },
    "momo.callback.failed": async () => {
      const tag = h.tag();
      await momoPay(randomUUID(), "46733123452", tag);
      return callback((await h.callbacks(tag))[0]);
    },
    "momo.transfer.status.successful": async () => {
      const ref = randomUUID();
      const tag = h.tag();
      await momoTransfer(ref, tag);
      await h.callbacks(tag);
      return momoStatus("/disbursement/v1_0/transfer", ref);
    },
    "momo.callback.successful": async () => {
      const tag = h.tag();
      await momoPay(randomUUID(), "46733123450", tag);
      return callback((await h.callbacks(tag))[0]);
    },
    "momo.balance": () => h.call("GET", "/collection/v1_0/account/balance", { headers: bearer }),
    "momo.error.duplicate_reference": async () => {
      const ref = randomUUID();
      await momoPay(ref, "46733123450");
      return momoPay(ref, "46733123450");
    },
  };
}
