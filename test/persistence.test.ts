import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Persistence } from "../src/core/persistence.js";
import type { ConfigOverrides } from "../src/core/types.js";
import { buildServer } from "../src/server.js";

let dir: string;
let dbPath: string;
let open: FastifyInstance[];

const auth = { authorization: "Bearer t" };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mobisim-"));
  dbPath = join(dir, "state.db");
  open = [];
});

afterEach(async () => {
  for (const app of open) await app.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

function launch(config: ConfigOverrides = {}) {
  const app = buildServer({ dbPath, ...config });
  open.push(app);
  return app;
}

async function stop(app: FastifyInstance) {
  await app.close();
  open = open.filter((a) => a !== app);
}

async function waitFor(check: () => Promise<boolean> | boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const txs = async (app: FastifyInstance) =>
  (await app.inject({ method: "GET", url: "/__mobisim/transactions" })).json() as any[];

const stk = (app: FastifyInstance, phone = "254700000000") =>
  app.inject({
    method: "POST",
    url: "/mpesa/stkpush/v1/processrequest",
    headers: auth,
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

const stkQuery = (app: FastifyInstance, CheckoutRequestID: string) =>
  app.inject({ method: "POST", url: "/mpesa/stkpushquery/v1/query", headers: auth, payload: { CheckoutRequestID } });

describe("sqlite persistence", () => {
  it("keeps settled transactions across a restart", async () => {
    const first = launch({ callbackDelayMs: 10 });
    const { CheckoutRequestID } = (await stk(first)).json();
    await waitFor(async () => {
      const [tx] = await txs(first);
      return tx?.state === "succeeded" && tx.attempts.some((a: any) => a.error !== undefined);
    });
    await stop(first);

    const second = launch();
    const list = await txs(second);
    expect(list).toHaveLength(1);
    expect(list[0].state).toBe("succeeded");
    expect(list[0].attempts.length).toBeGreaterThan(0);
    expect((await stkQuery(second, CheckoutRequestID)).json().ResultCode).toBe("0");
  });

  it("keeps transaction order and continues numbering after a restart", async () => {
    const first = launch({ callbackDelayMs: 10 });
    const a = (await stk(first)).json().CheckoutRequestID;
    await new Promise((r) => setTimeout(r, 5));
    const b = (await stk(first, "254700000009")).json().CheckoutRequestID;
    await stop(first);

    const second = launch({ callbackDelayMs: 10 });
    const c = (await stk(second, "254700000008")).json().CheckoutRequestID;
    const ids = (await txs(second)).map((t) => t.ids.CheckoutRequestID);
    expect(ids).toEqual([c, b, a]);
  });

  it("flushes periodically, not only on close", async () => {
    const app = launch({ callbackDelayMs: 10 });
    await stk(app);
    await new Promise((r) => setTimeout(r, 500));

    const reader = new Persistence(dbPath);
    const rows = reader.loadTransactions();
    reader.close();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tx.state).toBe("succeeded");
  });

  it("marks transactions that were pending at shutdown as interrupted", async () => {
    const first = launch({ callbackDelayMs: 60_000 });
    const { CheckoutRequestID } = (await stk(first)).json();
    await stop(first);

    const second = launch();
    expect((await txs(second))[0].state).toBe("timeout");
    const res = await stkQuery(second, CheckoutRequestID);
    expect(res.statusCode).toBe(200);
    expect(res.json().ResultCode).toBe("1037");
  });

  it("MoMo: an interrupted request reads back as FAILED/EXPIRED", async () => {
    const ref = randomUUID();
    const first = launch({ callbackDelayMs: 60_000 });
    await first.inject({
      method: "POST",
      url: "/collection/v1_0/requesttopay",
      headers: { ...auth, "x-reference-id": ref, "x-target-environment": "sandbox" },
      payload: { amount: "5", currency: "EUR", externalId: "e", payer: { partyIdType: "MSISDN", partyId: "46733123450" } },
    });
    await stop(first);

    const second = launch();
    const res = await second.inject({ method: "GET", url: `/collection/v1_0/requesttopay/${ref}`, headers: auth });
    expect(res.json().status).toBe("FAILED");
    expect(res.json().reason.code).toBe("EXPIRED");
  });

  it("keeps C2B URL registrations across a restart", async () => {
    const hits: string[] = [];
    const receiver = Fastify();
    receiver.post("/validate", async () => ({ ResultCode: "0", ResultDesc: "Accepted" }));
    receiver.post("/confirm", async () => {
      hits.push("confirm");
      return {};
    });
    await receiver.listen({ port: 0, host: "127.0.0.1" });
    const base = `http://127.0.0.1:${(receiver.server.address() as AddressInfo).port}`;

    try {
      const first = launch();
      await first.inject({
        method: "POST",
        url: "/mpesa/c2b/v1/registerurl",
        headers: auth,
        payload: {
          ShortCode: 600000,
          ResponseType: "Completed",
          ConfirmationURL: `${base}/confirm`,
          ValidationURL: `${base}/validate`,
        },
      });
      await stop(first);

      const second = launch({ callbackDelayMs: 10 });
      await second.inject({
        method: "POST",
        url: "/mpesa/c2b/v1/simulate",
        headers: auth,
        payload: { ShortCode: 600000, CommandID: "CustomerPayBillOnline", Amount: 5, Msisdn: "254700000000" },
      });
      await waitFor(() => hits.length === 1);
    } finally {
      await receiver.close();
    }
  });

  it("reset wipes the database too", async () => {
    const first = launch({ callbackDelayMs: 10 });
    await stk(first);
    await first.inject({ method: "POST", url: "/__mobisim/reset" });
    await stop(first);

    expect(await txs(launch())).toEqual([]);
  });

  it("refuses a database from a newer schema", () => {
    const sqlite = process.getBuiltinModule("node:sqlite")!;
    const db = new sqlite.DatabaseSync(dbPath);
    db.exec("PRAGMA user_version = 99");
    db.close();
    expect(() => buildServer({ dbPath })).toThrow(/schema version 99/);
  });
});
