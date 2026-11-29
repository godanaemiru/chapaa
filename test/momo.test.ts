import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";

let app: FastifyInstance;
let receiver: FastifyInstance;
let received: { method: string; body: any }[];
let callbackUrl: string;

async function waitFor(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const headers = (ref: string, extra: Record<string, string> = {}) => ({
  authorization: "Bearer t",
  "x-reference-id": ref,
  "x-target-environment": "sandbox",
  "x-callback-url": callbackUrl,
  ...extra,
});

const collectBody = (phone: string) => ({
  amount: "10",
  currency: "EUR",
  externalId: "ext-1",
  payer: { partyIdType: "MSISDN", partyId: phone },
  payerMessage: "pay",
  payeeNote: "note",
});

const pay = (ref: string, phone: string, extra: Record<string, string> = {}) =>
  app.inject({
    method: "POST",
    url: "/collection/v1_0/requesttopay",
    headers: headers(ref, extra),
    payload: collectBody(phone),
  });

const status = (path: string, ref: string) =>
  app.inject({ method: "GET", url: `${path}/${ref}`, headers: { authorization: "Bearer t" } });

beforeEach(async () => {
  received = [];
  receiver = Fastify();
  receiver.post("/cb", async (req) => {
    received.push({ method: req.method, body: req.body });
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

describe("momo", () => {
  it("provisions an api user and key, then issues a token", async () => {
    const id = randomUUID();
    const create = await app.inject({
      method: "POST",
      url: "/v1_0/apiuser",
      headers: { "x-reference-id": id },
      payload: { providerCallbackHost: "example.com" },
    });
    expect(create.statusCode).toBe(201);

    const key = await app.inject({ method: "POST", url: `/v1_0/apiuser/${id}/apikey` });
    expect(key.statusCode).toBe(201);
    expect(key.json().apiKey).toBeTruthy();

    const token = await app.inject({
      method: "POST",
      url: "/collection/token/",
      headers: { authorization: "Basic abc" },
    });
    expect(token.json().token_type).toBe("access_token");
  });

  it("accepts an empty body even when Content-Type is application/json", async () => {
    const id = randomUUID();
    await app.inject({
      method: "POST",
      url: "/v1_0/apiuser",
      headers: { "x-reference-id": id, "content-type": "application/json" },
      payload: JSON.stringify({ providerCallbackHost: "example.com" }),
    });
    const key = await app.inject({
      method: "POST",
      url: `/v1_0/apiuser/${id}/apikey`,
      headers: { "content-type": "application/json" },
    });
    expect(key.statusCode).toBe(201);
    const token = await app.inject({
      method: "POST",
      url: "/collection/token/",
      headers: { authorization: "Basic abc", "content-type": "application/json" },
    });
    expect(token.statusCode).toBe(200);
  });

  it("accepts a form-encoded content type on body-less POSTs", async () => {
    const id = randomUUID();
    await app.inject({ method: "POST", url: "/v1_0/apiuser", headers: { "x-reference-id": id, "content-type": "application/json" }, payload: JSON.stringify({ providerCallbackHost: "example.com" }) });
    const form = { "content-type": "application/x-www-form-urlencoded" };
    const key = await app.inject({ method: "POST", url: `/v1_0/apiuser/${id}/apikey`, headers: form });
    expect(key.statusCode).toBe(201);
    const token = await app.inject({ method: "POST", url: "/collection/token/", headers: { authorization: "Basic abc", ...form } });
    expect(token.statusCode).toBe(200);
  });

  it("reports an account holder as active", async () => {
    const res = await app.inject({ method: "GET", url: "/collection/v1_0/accountholder/MSISDN/46733123499/active", headers: { authorization: "Bearer t" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ result: true });
  });

  it("still rejects malformed JSON with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/collection/v1_0/requesttopay",
      headers: { authorization: "Bearer t", "content-type": "application/json" },
      payload: "{not json",
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects requests without a bearer token", async () => {
    const res = await app.inject({ method: "GET", url: "/collection/v1_0/account/balance" });
    expect(res.statusCode).toBe(401);
  });

  it("requesttopay: 202, pending, then SUCCESSFUL with a POST callback that omits payerMessage", async () => {
    const ref = randomUUID();
    const res = await pay(ref, "46733123450");
    expect(res.statusCode).toBe(202);

    const pending = await status("/collection/v1_0/requesttopay", ref);
    expect(pending.json().status).toBe("PENDING");

    await waitFor(() => received.length === 1);
    expect(received[0]!.method).toBe("POST");
    expect(received[0]!.body).not.toHaveProperty("payerMessage");
    expect(received[0]!.body.status).toBe("SUCCESSFUL");
    expect(received[0]!.body.externalId).toBe("ext-1");

    const done = await status("/collection/v1_0/requesttopay", ref);
    expect(done.json().status).toBe("SUCCESSFUL");
    expect(done.json().financialTransactionId).toBeTruthy();
  });

  it("returns 409 on a duplicate reference id", async () => {
    const ref = randomUUID();
    await pay(ref, "46733123450");
    const again = await pay(ref, "46733123450");
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe("RESOURCE_ALREADY_EXIST");
  });

  it("insufficient funds via magic number", async () => {
    const ref = randomUUID();
    await pay(ref, "46733123452");
    await waitFor(() => received.length === 1);
    expect(received[0]!.body.status).toBe("FAILED");
    expect(received[0]!.body.reason).toBe("NOT_ENOUGH_FUNDS");
  });

  it("rejected via header override", async () => {
    const ref = randomUUID();
    await pay(ref, "46733123450", { "x-jaribio-scenario": "user_cancelled" });
    await waitFor(() => received.length === 1);
    expect(received[0]!.body.reason).toBe("APPROVAL_REJECTED");
  });

  it("timeout sends no callback and ends FAILED/EXPIRED", async () => {
    const ref = randomUUID();
    await pay(ref, "46733123453");
    await new Promise((r) => setTimeout(r, 120));
    expect(received).toHaveLength(0);
    const res = await status("/collection/v1_0/requesttopay", ref);
    expect(res.json().status).toBe("FAILED");
    expect(res.json().reason).toBe("EXPIRED");
  });

  it("duplicate_callback delivers twice", async () => {
    await pay(randomUUID(), "46733123454");
    await waitFor(() => received.length === 2);
  });

  it("validates input", async () => {
    const bad = await app.inject({
      method: "POST",
      url: "/collection/v1_0/requesttopay",
      headers: headers("not-a-uuid"),
      payload: collectBody("46733123450"),
    });
    expect(bad.statusCode).toBe(400);

    const noAmount = await app.inject({
      method: "POST",
      url: "/collection/v1_0/requesttopay",
      headers: headers(randomUUID()),
      payload: { ...collectBody("46733123450"), amount: "abc" },
    });
    expect(noAmount.statusCode).toBe(400);
  });

  it("disbursement transfer succeeds and reports status with payee", async () => {
    const ref = randomUUID();
    const res = await app.inject({
      method: "POST",
      url: "/disbursement/v1_0/transfer",
      headers: headers(ref),
      payload: {
        amount: "5",
        currency: "EUR",
        externalId: "payout-1",
        payee: { partyIdType: "MSISDN", partyId: "46733123450" },
        payerMessage: "m",
        payeeNote: "n",
      },
    });
    expect(res.statusCode).toBe(202);
    await waitFor(() => received.length === 1);
    expect(received[0]!.body.payee.partyId).toBe("46733123450");

    const done = await status("/disbursement/v1_0/transfer", ref);
    expect(done.json().status).toBe("SUCCESSFUL");

    const wrongProduct = await status("/collection/v1_0/requesttopay", ref);
    expect(wrongProduct.statusCode).toBe(404);
  });

  it("returns the account balance", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/disbursement/v1_0/account/balance",
      headers: { authorization: "Bearer t" },
    });
    expect(res.json()).toEqual({ availableBalance: "1000", currency: "EUR" });
  });
});
