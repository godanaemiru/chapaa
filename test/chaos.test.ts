import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.js";
import type { ConfigOverrides } from "../src/core/types.js";

let app: FastifyInstance;

const make = (config: ConfigOverrides) => {
  app = buildServer({ callbackDelayMs: 5000, ...config });
  return app;
};

const token = (a: FastifyInstance = app) =>
  a.inject({ method: "GET", url: "/oauth/v1/generate", headers: { authorization: "Basic x" } });

const stk = (phone: string, headers: Record<string, string> = {}) =>
  app.inject({
    method: "POST",
    url: "/mpesa/stkpush/v1/processrequest",
    headers: { authorization: "Bearer t", ...headers },
    payload: {
      BusinessShortCode: 1,
      Password: "x",
      Timestamp: "1",
      TransactionType: "CustomerPayBillOnline",
      Amount: 10,
      PartyA: phone,
      PartyB: 1,
      PhoneNumber: phone,
      CallBackURL: "http://127.0.0.1:9/cb",
      AccountReference: "r",
      TransactionDesc: "d",
    },
  });

const scenarios = async () =>
  ((await app.inject({ method: "GET", url: "/__jaribio/transactions" })).json() as { scenario: string }[]).map(
    (t) => t.scenario,
  );

afterEach(async () => {
  await app.close();
});

describe("chaos", () => {
  it("is off by default", async () => {
    make({});
    expect((await token()).statusCode).toBe(200);
  });

  it("injects HTTP 503s on provider routes but never on the inspector", async () => {
    make({ chaos: { httpErrorRate: 1 } });
    const res = await token();
    expect(res.statusCode).toBe(503);
    expect(res.json().errorCode).toBe("jaribio.chaos");
    expect((await app.inject({ method: "GET", url: "/__jaribio/transactions" })).statusCode).toBe(200);
  });

  it("adds latency", async () => {
    make({ chaos: { latencyMs: { min: 80, max: 80 } } });
    const start = Date.now();
    await token();
    expect(Date.now() - start).toBeGreaterThanOrEqual(75);
  });

  it("turns default outcomes into failures but leaves explicit scenarios alone", async () => {
    make({ chaos: { outcomeFailureRate: 1, seed: 1 } });
    await stk("254700000000");
    await stk("254700000001");
    await stk("254700000000", { "x-jaribio-scenario": "success" });
    const found = await scenarios();
    expect(found[2]).not.toBe("success");
    expect(found[1]).toBe("user_cancelled");
    expect(found[0]).toBe("success");
  });

  it("is reproducible with a seed", async () => {
    const run = async () => {
      const a = buildServer({ chaos: { httpErrorRate: 0.5, seed: 42 } });
      const codes: number[] = [];
      for (let i = 0; i < 12; i++) codes.push((await token(a)).statusCode);
      await a.close();
      return codes;
    };
    make({});
    const first = await run();
    expect(await run()).toEqual(first);
    expect(new Set(first)).toEqual(new Set([200, 503]));
  });

  it("can be changed at runtime and validates input", async () => {
    make({});
    const put = (payload: object) => app.inject({ method: "PUT", url: "/__jaribio/chaos", payload });

    expect((await put({ httpErrorRate: 1 })).statusCode).toBe(200);
    expect((await token()).statusCode).toBe(503);
    await put({ httpErrorRate: 0 });
    expect((await token()).statusCode).toBe(200);

    expect((await put({ httpErrorRate: 2 })).statusCode).toBe(400);
    expect((await put({ latencyMs: { min: 10, max: 5 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/__jaribio/chaos" })).json().httpErrorRate).toBe(0);
  });
});
