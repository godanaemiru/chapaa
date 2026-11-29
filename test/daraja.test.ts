import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";

let app: FastifyInstance;
let receiver: FastifyInstance;
let received: any[];
let callbackUrl: string;

async function waitFor(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const auth = { authorization: "Bearer test" };

function stkBody(phone: string, extra: Record<string, unknown> = {}) {
  return {
    BusinessShortCode: 174379,
    Password: "x",
    Timestamp: "20260101000000",
    TransactionType: "CustomerPayBillOnline",
    Amount: 10,
    PartyA: phone,
    PartyB: 174379,
    PhoneNumber: phone,
    CallBackURL: callbackUrl,
    AccountReference: "ref",
    TransactionDesc: "test",
    ...extra,
  };
}

beforeEach(async () => {
  received = [];
  receiver = Fastify();
  receiver.post("/cb", async (req) => {
    received.push(req.body);
    return {};
  });
  await receiver.listen({ port: 0, host: "127.0.0.1" });
  callbackUrl = `http://127.0.0.1:${(receiver.server.address() as AddressInfo).port}/cb`;
  app = buildServer({ callbackDelayMs: 20, delayedCallbackMs: 150 });
});

afterEach(async () => {
  await app.close();
  await receiver.close();
});

describe("daraja", () => {
  it("issues an OAuth token", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/oauth/v1/generate?grant_type=client_credentials",
      headers: { authorization: "Basic abc" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().access_token).toBeTruthy();
  });

  it("accepts the long TransactionDesc that popular client libraries send by default", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/mpesa/stkpush/v1/processrequest",
      headers: auth,
      payload: stkBody("254700000000", { TransactionDesc: "Lipa na Mpesa Online", AccountReference: "CompanyXLTD" }),
    });
    expect(res.statusCode).toBe(200);
  });

  it("answers an unknown Daraja route with an empty 404", async () => {
    const res = await app.inject({ method: "POST", url: "/mpesa/doesnotexist/v1/x", headers: auth, payload: {} });
    expect(res.statusCode).toBe(404);
    expect(res.body).toBe("");
  });

  it("rejects requests without a bearer token", async () => {
    const res = await app.inject({ method: "POST", url: "/mpesa/stkpush/v1/processrequest", payload: {} });
    expect(res.statusCode).toBe(404);
    expect(res.json().errorCode).toBe("404.001.04");
  });

  it("rejects a missing field", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/mpesa/stkpush/v1/processrequest",
      headers: auth,
      payload: stkBody("254700000000", { Amount: undefined }),
    });
    expect(res.statusCode).toBe(400);
  });

  it("success: query is pending, then callback arrives with metadata", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/mpesa/stkpush/v1/processrequest",
      headers: auth,
      payload: stkBody("254700000000"),
    });
    const { CheckoutRequestID } = res.json();
    expect(res.json().ResponseCode).toBe("0");

    const pending = await app.inject({
      method: "POST",
      url: "/mpesa/stkpushquery/v1/query",
      headers: auth,
      payload: { CheckoutRequestID },
    });
    expect(pending.statusCode).toBe(200);
    expect(pending.json().ResultCode).toBe("4999");

    await waitFor(() => received.length === 1);
    const cb = received[0].Body.stkCallback;
    expect(cb.ResultCode).toBe(0);
    expect(cb.CallbackMetadata.Item.map((i: any) => i.Name)).toContain("MpesaReceiptNumber");

    const done = await app.inject({
      method: "POST",
      url: "/mpesa/stkpushquery/v1/query",
      headers: auth,
      payload: { CheckoutRequestID },
    });
    expect(done.json().ResultCode).toBe("0");
  });

  it("user_cancelled via magic phone", async () => {
    await app.inject({
      method: "POST",
      url: "/mpesa/stkpush/v1/processrequest",
      headers: auth,
      payload: stkBody("254700000001"),
    });
    await waitFor(() => received.length === 1);
    expect(received[0].Body.stkCallback.ResultCode).toBe(1032);
    expect(received[0].Body.stkCallback.CallbackMetadata).toBeUndefined();
  });

  it("insufficient_funds via header override", async () => {
    await app.inject({
      method: "POST",
      url: "/mpesa/stkpush/v1/processrequest",
      headers: { ...auth, "x-jaribio-scenario": "insufficient_funds" },
      payload: stkBody("254700000000"),
    });
    await waitFor(() => received.length === 1);
    expect(received[0].Body.stkCallback.ResultCode).toBe(1);
  });

  it("timeout sends no callback", async () => {
    await app.inject({
      method: "POST",
      url: "/mpesa/stkpush/v1/processrequest",
      headers: auth,
      payload: stkBody("254700000003"),
    });
    await new Promise((r) => setTimeout(r, 120));
    expect(received).toHaveLength(0);
  });

  it("duplicate_callback delivers twice", async () => {
    await app.inject({
      method: "POST",
      url: "/mpesa/stkpush/v1/processrequest",
      headers: auth,
      payload: stkBody("254700000004"),
    });
    await waitFor(() => received.length === 2);
    expect(received[0]).toEqual(received[1]);
  });

  it("delayed_callback arrives after the configured delay", async () => {
    const start = Date.now();
    await app.inject({
      method: "POST",
      url: "/mpesa/stkpush/v1/processrequest",
      headers: auth,
      payload: stkBody("254700000005"),
    });
    await waitFor(() => received.length === 1);
    expect(Date.now() - start).toBeGreaterThanOrEqual(150);
  });

  it("rejects unknown scenario header", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/mpesa/stkpush/v1/processrequest",
      headers: { ...auth, "x-jaribio-scenario": "nope" },
      payload: stkBody("254700000000"),
    });
    expect(res.statusCode).toBe(400);
  });

  it("reset clears transactions", async () => {
    await app.inject({
      method: "POST",
      url: "/mpesa/stkpush/v1/processrequest",
      headers: auth,
      payload: stkBody("254700000000"),
    });
    await app.inject({ method: "POST", url: "/__jaribio/reset" });
    const list = await app.inject({ method: "GET", url: "/__jaribio/transactions" });
    expect(list.json()).toEqual([]);
  });
});
