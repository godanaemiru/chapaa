import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";

let app: FastifyInstance;
let receiver: FastifyInstance;
let hits: { path: string; body: any }[];
let base: string;
let validationReply: unknown;

const auth = { authorization: "Bearer t" };

async function waitFor(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const at = (path: string) => hits.filter((h) => h.path === path);
const post = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url, headers: { ...auth, ...headers }, payload: payload as object });

beforeEach(async () => {
  hits = [];
  validationReply = { ResultCode: "0", ResultDesc: "Accepted" };
  receiver = Fastify();
  receiver.post("/validate", async (req) => {
    hits.push({ path: "/validate", body: req.body });
    return validationReply;
  });
  for (const p of ["/confirm", "/result", "/timeout"]) {
    receiver.post(p, async (req) => {
      hits.push({ path: p, body: req.body });
      return {};
    });
  }
  await receiver.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(receiver.server.address() as AddressInfo).port}`;
  app = buildServer({ callbackDelayMs: 20, delayedCallbackMs: 150 });
});

afterEach(async () => {
  await app.close();
  await receiver.close();
});

const register = (responseType = "Completed") =>
  post("/mpesa/c2b/v1/registerurl", {
    ShortCode: 600000,
    ResponseType: responseType,
    ConfirmationURL: `${base}/confirm`,
    ValidationURL: `${base}/validate`,
  });

const simulate = (phone = "254700000000") =>
  post("/mpesa/c2b/v1/simulate", {
    ShortCode: 600000,
    CommandID: "CustomerPayBillOnline",
    Amount: 10,
    Msisdn: phone,
    BillRefNumber: "acc1",
  });

const b2c = (phone: string, extra: Record<string, string> = {}) =>
  post(
    "/mpesa/b2c/v3/paymentrequest",
    {
      InitiatorName: "api",
      SecurityCredential: "x",
      CommandID: "BusinessPayment",
      Amount: 25,
      PartyA: 600000,
      PartyB: phone,
      Remarks: "r",
      QueueTimeOutURL: `${base}/timeout`,
      ResultURL: `${base}/result`,
    },
    extra,
  );

async function completedReceipt(): Promise<string> {
  const res = await b2c("254700000000");
  expect(res.statusCode).toBe(200);
  await waitFor(() => at("/result").length === 1);
  return at("/result")[0]!.body.Result.TransactionID;
}

describe("daraja c2b", () => {
  it("registers URLs, validates, then confirms", async () => {
    expect((await register()).json().ResponseCode).toBe("0");
    const res = await simulate();
    expect(res.json().ResponseCode).toBe("0");

    await waitFor(() => at("/confirm").length === 1);
    expect(at("/validate")).toHaveLength(1);
    const body = at("/confirm")[0]!.body;
    expect(body.TransAmount).toBe("10.00");
    expect(body.MSISDN).toMatch(/^[0-9a-f]{64}$/);
    expect(body.BillRefNumber).toBe("acc1");
    expect(body.TransID).toBe(at("/validate")[0]!.body.TransID);
  });

  it("does not confirm when validation rejects", async () => {
    await register();
    validationReply = { ResultCode: "C2B00011", ResultDesc: "Rejected" };
    await simulate();
    await waitFor(() => at("/validate").length === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(at("/confirm")).toHaveLength(0);
    const txs = (await app.inject({ method: "GET", url: "/__mobisim/transactions" })).json();
    expect(txs[0].state).toBe("failed");
  });

  it("rejects an invalid ResponseType", async () => {
    const res = await register("Maybe");
    expect(res.statusCode).toBe(400);
  });
});

describe("daraja b2c", () => {
  it("sends a success result with parameters", async () => {
    const res = await b2c("254700000000");
    expect(res.json().ResponseCode).toBe("0");
    expect(res.json().ConversationID).toMatch(/^AG_/);
    await waitFor(() => at("/result").length === 1);
    const result = at("/result")[0]!.body.Result;
    expect(result.ResultCode).toBe(0);
    expect(result.ResultParameters.ResultParameter.map((p: any) => p.Key)).toContain("TransactionReceipt");
  });

  it("insufficient funds via magic phone", async () => {
    await b2c("254700000002");
    await waitFor(() => at("/result").length === 1);
    expect(at("/result")[0]!.body.Result.ResultCode).toBe(1);
  });

  it("validates input", async () => {
    const res = await post("/mpesa/b2c/v3/paymentrequest", { InitiatorName: "api" });
    expect(res.statusCode).toBe(400);
  });
});

describe("daraja transaction status and reversal", () => {
  it("reports status of a completed transaction", async () => {
    const receipt = await completedReceipt();
    const res = await post("/mpesa/transactionstatus/v1/query", {
      Initiator: "api",
      SecurityCredential: "x",
      CommandID: "TransactionStatusQuery",
      TransactionID: receipt,
      PartyA: 600000,
      IdentifierType: 4,
      ResultURL: `${base}/result`,
      QueueTimeOutURL: `${base}/timeout`,
    });
    expect(res.json().ResponseCode).toBe("0");
    await waitFor(() => at("/result").length === 2);
    const params = at("/result")[1]!.body.Result.ResultParameters.ResultParameter;
    expect(params.find((p: any) => p.Key === "TransactionStatus").Value).toBe("Completed");
  });

  it("rejects an unknown transaction id", async () => {
    const res = await post("/mpesa/transactionstatus/v1/query", {
      Initiator: "api",
      SecurityCredential: "x",
      CommandID: "TransactionStatusQuery",
      TransactionID: "NOPE",
      PartyA: 600000,
      IdentifierType: 4,
      ResultURL: `${base}/result`,
      QueueTimeOutURL: `${base}/timeout`,
    });
    expect(res.statusCode).toBe(400);
  });

  it("reverses once, then refuses a second reversal", async () => {
    const receipt = await completedReceipt();
    const reverse = () =>
      post("/mpesa/reversal/v1/request", {
        Initiator: "api",
        SecurityCredential: "x",
        CommandID: "TransactionReversal",
        TransactionID: receipt,
        Amount: 25,
        ReceiverParty: 600000,
        RecieverIdentifierType: 11,
        ResultURL: `${base}/result`,
        QueueTimeOutURL: `${base}/timeout`,
      });

    expect((await reverse()).json().ResponseCode).toBe("0");
    await waitFor(() => at("/result").length === 2);
    expect(at("/result")[1]!.body.Result.ResultCode).toBe(0);

    await reverse();
    await waitFor(() => at("/result").length === 3);
    expect(at("/result")[2]!.body.Result.ResultCode).toBe("R000002");
  });
});
