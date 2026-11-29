import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";

let app: FastifyInstance;
afterEach(() => app?.close());

const basic = (user: string, secret: string) => `Basic ${Buffer.from(`${user}:${secret}`).toString("base64")}`;
const stk = {
  BusinessShortCode: "174379", Password: "p", Timestamp: "20260101000000", TransactionType: "CustomerPayBillOnline",
  Amount: 10, PartyA: "254700000000", PartyB: "174379", PhoneNumber: "254700000000",
  CallBackURL: "http://127.0.0.1:9/cb", AccountReference: "ref", TransactionDesc: "t",
};

describe("strict auth: Daraja", () => {
  it("is off by default: any bearer token works", async () => {
    app = buildServer();
    const res = await app.inject({ method: "POST", url: "/mpesa/stkpush/v1/processrequest", headers: { authorization: "Bearer anything" }, payload: stk });
    expect(res.statusCode).toBe(200);
  });

  it("rejects a token jaribio never issued with 404.001.03", async () => {
    app = buildServer({ auth: { strict: true } });
    const res = await app.inject({ method: "POST", url: "/mpesa/stkpush/v1/processrequest", headers: { authorization: "Bearer nope" }, payload: stk });
    expect(res.statusCode).toBe(404);
    expect(res.json().errorCode).toBe("404.001.03");
  });

  it("accepts a token from /oauth and rejects it once it expires", async () => {
    app = buildServer({ auth: { strict: true, tokenTtlMs: 150 }, callbackDelayMs: 10_000 });
    const oauth = await app.inject({ method: "GET", url: "/oauth/v1/generate?grant_type=client_credentials", headers: { authorization: basic("k", "s") } });
    const token = oauth.json().access_token;
    const call = () => app.inject({ method: "POST", url: "/mpesa/stkpush/v1/processrequest", headers: { authorization: `Bearer ${token}` }, payload: stk });
    expect((await call()).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect((await call()).statusCode).toBe(404);
  });

  it("answers wrong consumer credentials with an empty 400", async () => {
    app = buildServer({ auth: { strict: true, darajaKey: "key", darajaSecret: "secret" } });
    const bad = await app.inject({ method: "GET", url: "/oauth/v1/generate", headers: { authorization: basic("key", "wrong") } });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toBe("");
    const good = await app.inject({ method: "GET", url: "/oauth/v1/generate", headers: { authorization: basic("key", "secret") } });
    expect(good.statusCode).toBe(200);
  });
});

describe("strict auth: MoMo", () => {
  const provision = async (key = "sub-key") => {
    const id = randomUUID();
    const h = { "ocp-apim-subscription-key": key, "content-type": "application/json" };
    await app.inject({ method: "POST", url: "/v1_0/apiuser", headers: { ...h, "x-reference-id": id }, payload: JSON.stringify({ providerCallbackHost: "example.com" }) });
    const k = await app.inject({ method: "POST", url: `/v1_0/apiuser/${id}/apikey`, headers: h });
    return { id, apiKey: k.json().apiKey as string, h };
  };

  it("is off by default: no subscription key needed", async () => {
    app = buildServer();
    const res = await app.inject({ method: "POST", url: "/v1_0/apiuser", headers: { "x-reference-id": randomUUID() }, payload: {} });
    expect(res.statusCode).toBe(201);
  });

  it("requires a subscription key", async () => {
    app = buildServer({ auth: { strict: true } });
    const res = await app.inject({ method: "POST", url: "/v1_0/apiuser", headers: { "x-reference-id": randomUUID() } });
    expect(res.statusCode).toBe(401);
    expect(res.json().message).toContain("missing subscription key");
  });

  it("rejects keys outside the configured list", async () => {
    app = buildServer({ auth: { strict: true, momoSubscriptionKeys: ["good"] } });
    const res = await app.inject({ method: "POST", url: "/v1_0/apiuser", headers: { "x-reference-id": randomUUID(), "ocp-apim-subscription-key": "bad" } });
    expect(res.statusCode).toBe(401);
    expect(res.json().message).toContain("invalid subscription key");
  });

  it("only issues tokens for a real API user and key, and only accepts issued tokens", async () => {
    app = buildServer({ auth: { strict: true }, callbackDelayMs: 10_000 });
    const { id, apiKey, h } = await provision();
    const wrong = await app.inject({ method: "POST", url: "/collection/token/", headers: { ...h, authorization: basic(id, "wrong") } });
    expect(wrong.statusCode).toBe(401);
    const ok = await app.inject({ method: "POST", url: "/collection/token/", headers: { ...h, authorization: basic(id, apiKey) } });
    expect(ok.statusCode).toBe(200);

    const pay = (token: string) => app.inject({
      method: "POST", url: "/collection/v1_0/requesttopay",
      headers: { ...h, authorization: `Bearer ${token}`, "x-reference-id": randomUUID(), "x-target-environment": "sandbox" },
      payload: JSON.stringify({ amount: "10", currency: "EUR", externalId: "e", payer: { partyIdType: "MSISDN", partyId: "46733123499" } }),
    });
    expect((await pay("forged")).statusCode).toBe(401);
    expect((await pay(ok.json().access_token)).statusCode).toBe(202);
  });
});

describe("legacy names from the chapaa era", () => {
  it("still honours the X-Chapaa-Scenario header", async () => {
    app = buildServer({ callbackDelayMs: 10_000 });
    const res = await app.inject({
      method: "POST", url: "/mpesa/stkpush/v1/processrequest",
      headers: { authorization: "Bearer t", "x-chapaa-scenario": "nonsense" }, payload: stk,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().errorMessage).toContain("Unknown scenario");
  });
});
