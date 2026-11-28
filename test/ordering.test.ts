import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConfigOverrides } from "../src/core/types.js";
import { buildServer } from "../src/server.js";

let app: FastifyInstance;
let receiver: FastifyInstance;
let events: string[];
let bodies: any[];
let base: string;

async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const auth = { authorization: "Bearer t" };

const stk = (phone: string, headers: Record<string, string> = {}) =>
  app.inject({
    method: "POST",
    url: "/mpesa/stkpush/v1/processrequest",
    headers: { ...auth, ...headers },
    payload: {
      BusinessShortCode: 1,
      Password: "x",
      Timestamp: "1",
      TransactionType: "CustomerPayBillOnline",
      Amount: 10,
      PartyA: phone,
      PartyB: 1,
      PhoneNumber: phone,
      CallBackURL: `${base}/cb`,
      AccountReference: "r",
      TransactionDesc: "d",
    },
  });

beforeEach(async () => {
  events = [];
  bodies = [];
  receiver = Fastify();
  for (const method of ["post", "put"] as const) {
    receiver[method]("/cb", async (req) => {
      await new Promise((r) => setTimeout(r, 30));
      events.push("callback");
      bodies.push(req.body);
      return {};
    });
  }
  receiver.post("/validate", async () => ({ ResultCode: "0", ResultDesc: "Accepted" }));
  await receiver.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(receiver.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await app.close();
  await receiver.close();
});

const start = (config: ConfigOverrides = {}) => {
  app = buildServer({ callbackDelayMs: 10, ...config });
};

describe("early_callback", () => {
  it("STK: the callback lands before the HTTP response", async () => {
    start();
    const res = await stk("254700000006");
    events.push("response");
    expect(res.json().ResponseCode).toBe("0");
    expect(events).toEqual(["callback", "response"]);
    expect(bodies[0].Body.stkCallback.ResultCode).toBe(0);
    expect(bodies[0].Body.stkCallback.CheckoutRequestID).toBe(res.json().CheckoutRequestID);
  });

  it("the header works on any phone number", async () => {
    start();
    await stk("254700000000", { "x-mobisim-scenario": "early_callback" });
    expect(events).toEqual(["callback"]);
  });

  it("MoMo: the PUT callback lands before the 202", async () => {
    start();
    const res = await app.inject({
      method: "POST",
      url: "/collection/v1_0/requesttopay",
      headers: {
        ...auth,
        "x-reference-id": randomUUID(),
        "x-target-environment": "sandbox",
        "x-callback-url": `${base}/cb`,
      },
      payload: {
        amount: "10",
        currency: "EUR",
        externalId: "e",
        payer: { partyIdType: "MSISDN", partyId: "46733123456" },
      },
    });
    events.push("response");
    expect(res.statusCode).toBe(202);
    expect(events).toEqual(["callback", "response"]);
    expect(bodies[0].status).toBe("SUCCESSFUL");
  });

  it("C2B: validation and confirmation both finish before the simulate response", async () => {
    start();
    await app.inject({
      method: "POST",
      url: "/mpesa/c2b/v1/registerurl",
      headers: auth,
      payload: {
        ShortCode: 600000,
        ResponseType: "Completed",
        ConfirmationURL: `${base}/cb`,
        ValidationURL: `${base}/validate`,
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/mpesa/c2b/v1/simulate",
      headers: auth,
      payload: { ShortCode: 600000, CommandID: "CustomerPayBillOnline", Amount: 5, Msisdn: "254700000006" },
    });
    events.push("response");
    expect(res.json().ResponseCode).toBe("0");
    expect(events).toEqual(["callback", "response"]);
  });

  it("B2C: the result lands before the response", async () => {
    start();
    const res = await app.inject({
      method: "POST",
      url: "/mpesa/b2c/v3/paymentrequest",
      headers: auth,
      payload: {
        InitiatorName: "api",
        SecurityCredential: "x",
        CommandID: "BusinessPayment",
        Amount: 5,
        PartyA: 1,
        PartyB: "254700000006",
        Remarks: "r",
        QueueTimeOutURL: `${base}/cb`,
        ResultURL: `${base}/cb`,
      },
    });
    events.push("response");
    expect(res.statusCode).toBe(200);
    expect(events).toEqual(["callback", "response"]);
  });

  it("without early_callback the response comes first", async () => {
    start();
    await stk("254700000000");
    events.push("response");
    await waitFor(() => events.length === 2);
    expect(events).toEqual(["response", "callback"]);
  });
});

describe("callback jitter", () => {
  it("reorders callbacks relative to the order requests were made", async () => {
    start({ chaos: { callbackJitterMs: 300, seed: 7 } });
    const sent: string[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await stk(`2547001${String(i).padStart(5, "0")}`);
      sent.push(res.json().CheckoutRequestID);
    }
    await waitFor(() => bodies.length === 6);
    const arrived = bodies.map((b) => b.Body.stkCallback.CheckoutRequestID as string);
    expect([...arrived].sort()).toEqual([...sent].sort());
    expect(arrived).not.toEqual(sent);
  });

  it("keeps request order when jitter is off", async () => {
    start();
    const sent: string[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await stk(`2547002${String(i).padStart(5, "0")}`);
      sent.push(res.json().CheckoutRequestID);
    }
    await waitFor(() => bodies.length === 4);
    expect(bodies.map((b) => b.Body.stkCallback.CheckoutRequestID)).toEqual(sent);
  });

  it("rejects a negative value at runtime", async () => {
    start();
    const res = await app.inject({ method: "PUT", url: "/__mobisim/chaos", payload: { callbackJitterMs: -5 } });
    expect(res.statusCode).toBe(400);
  });
});
