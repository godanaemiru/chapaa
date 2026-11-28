import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConfigOverrides } from "../src/core/types.js";
import { buildServer } from "../src/server.js";

let app: FastifyInstance;
let receiver: FastifyInstance;
let failFirst: number;
let calls: number;
let callbackUrl: string;

async function waitFor(check: () => Promise<boolean> | boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const attempts = async () => {
  const txs = (await app.inject({ method: "GET", url: "/__mobisim/transactions" })).json();
  return (txs[0]?.attempts ?? []) as { status?: number; number: number }[];
};

async function start(config: ConfigOverrides) {
  app = buildServer({ callbackDelayMs: 10, ...config });
  await app.inject({
    method: "POST",
    url: "/mpesa/stkpush/v1/processrequest",
    headers: { authorization: "Bearer t" },
    payload: {
      BusinessShortCode: 1,
      Password: "x",
      Timestamp: "1",
      TransactionType: "CustomerPayBillOnline",
      Amount: 10,
      PartyA: "254700000000",
      PartyB: 1,
      PhoneNumber: "254700000000",
      CallBackURL: callbackUrl,
      AccountReference: "r",
      TransactionDesc: "d",
    },
  });
}

beforeEach(async () => {
  calls = 0;
  receiver = Fastify();
  receiver.post("/cb", async (_req, reply) => {
    calls++;
    return calls <= failFirst ? reply.code(500).send({}) : reply.code(200).send({});
  });
  await receiver.listen({ port: 0, host: "127.0.0.1" });
  callbackUrl = `http://127.0.0.1:${(receiver.server.address() as AddressInfo).port}/cb`;
});

afterEach(async () => {
  await app.close();
  await receiver.close();
});

describe("callback retries", () => {
  it("does not retry by default", async () => {
    failFirst = 99;
    await start({});
    await waitFor(async () => (await attempts()).length === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(await attempts()).toHaveLength(1);
  });

  it("retries with backoff until the receiver returns 2xx", async () => {
    failFirst = 2;
    await start({ retry: { maxAttempts: 5, baseDelayMs: 10, factor: 2 } });
    await waitFor(async () => {
      const list = await attempts();
      return list.length === 3 && list[2]!.status !== undefined;
    });
    const list = await attempts();
    expect(list.map((a) => a.status)).toEqual([500, 500, 200]);
    expect(list.map((a) => a.number)).toEqual([1, 2, 3]);
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).toBe(3);
  });

  it("gives up after maxAttempts", async () => {
    failFirst = 99;
    await start({ retry: { maxAttempts: 3, baseDelayMs: 10, factor: 1 } });
    await waitFor(async () => (await attempts()).length === 3);
    await new Promise((r) => setTimeout(r, 100));
    expect(await attempts()).toHaveLength(3);
  });

  it("retries after a connection error", async () => {
    failFirst = 0;
    await receiver.close();
    await start({ retry: { maxAttempts: 2, baseDelayMs: 10, factor: 1 } });
    await waitFor(async () => (await attempts()).length === 2);
    expect((await attempts()).every((a) => a.status === undefined)).toBe(true);
    receiver = Fastify();
  });
});
