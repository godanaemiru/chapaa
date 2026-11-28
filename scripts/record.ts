/**
 * Records responses from the real Daraja / MTN MoMo sandboxes into contracts/recorded/*.json.
 * The contract tests then compare mobisim against those recordings instead of the documentation fixtures.
 *
 *   npx tsx scripts/record.ts daraja
 *   npx tsx scripts/record.ts momo
 *
 * See the "Contract tests" section of the README for the environment variables.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const target = process.argv[2];
const outDir = join(import.meta.dirname, "..", "contracts", "recorded");
const callbackUrl = process.env.CALLBACK_URL;
const recordPort = Number(process.env.RECORD_PORT ?? 8787);

function env(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

const SECRET_KEYS = new Set(["access_token", "apiKey"]);
const redact = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEYS.has(k) ? "REDACTED" : redact(v)]),
    );
  }
  return value;
};

function save(id: string, status: number | undefined, body: unknown) {
  mkdirSync(outDir, { recursive: true });
  const fixture = { id, source: "sandbox", ...(status !== undefined && { status }), body: body === "" ? null : redact(body) };
  writeFileSync(join(outDir, `${id}.json`), JSON.stringify(fixture, null, 2) + "\n");
  console.log(`recorded ${id}${status !== undefined ? ` (HTTP ${status})` : ""}`);
}

async function call(method: string, url: string, headers: Record<string, string>, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = "";
  try {
    parsed = text ? JSON.parse(text) : "";
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

function listenForCallback() {
  if (!callbackUrl) return { next: async () => undefined as unknown, close: () => {} };
  let resolve!: (v: unknown) => void;
  const queue: Promise<unknown>[] = [];
  const push = () => queue.push(new Promise((r) => (resolve = r)));
  push();
  const server = createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
      try {
        resolve(JSON.parse(data));
      } catch {
        resolve(data);
      }
      push();
    });
  }).listen(recordPort);
  console.log(`listening for callbacks on :${recordPort}; CALLBACK_URL=${callbackUrl} must forward there`);
  return {
    next: async (ms = 120_000) =>
      Promise.race([queue.shift()!, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))]),
    close: () => server.close(),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function recordDaraja() {
  const base = env("DARAJA_BASE", "https://sandbox.safaricom.co.ke");
  const shortCode = env("DARAJA_SHORTCODE", "174379");
  const passkey = env("DARAJA_PASSKEY");
  const phone = env("DARAJA_PHONE");
  const basic = Buffer.from(`${env("DARAJA_CONSUMER_KEY")}:${env("DARAJA_CONSUMER_SECRET")}`).toString("base64");
  const callbacks = listenForCallback();

  const token = await call("GET", `${base}/oauth/v1/generate?grant_type=client_credentials`, { authorization: `Basic ${basic}` });
  save("daraja.oauth.token", token.status, token.body);
  const bearer = { authorization: `Bearer ${(token.body as { access_token: string }).access_token}` };
  const stkUrl = `${base}/mpesa/stkpush/v1/processrequest`;

  const bad = await call("POST", stkUrl, { authorization: "Bearer invalid" }, {});
  save("daraja.error.invalid_token", bad.status, bad.body);
  const empty = await call("POST", stkUrl, bearer, {});
  save("daraja.error.bad_request", empty.status, empty.body);

  const timestamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const push = await call("POST", stkUrl, bearer, {
    BusinessShortCode: shortCode,
    Password: Buffer.from(shortCode + passkey + timestamp).toString("base64"),
    Timestamp: timestamp,
    TransactionType: "CustomerPayBillOnline",
    Amount: 1,
    PartyA: phone,
    PartyB: shortCode,
    PhoneNumber: phone,
    CallBackURL: callbackUrl ?? "https://example.com/callback",
    AccountReference: "mobisim",
    TransactionDesc: "contract",
  });
  save("daraja.stk.push.response", push.status, push.body);

  const checkoutId = (push.body as { CheckoutRequestID?: string }).CheckoutRequestID;
  if (checkoutId) {
    const query = () =>
      call("POST", `${base}/mpesa/stkpushquery/v1/query`, bearer, {
        BusinessShortCode: shortCode,
        Password: Buffer.from(shortCode + passkey + timestamp).toString("base64"),
        Timestamp: timestamp,
        CheckoutRequestID: checkoutId,
      });
    let result = await query();
    if (result.status >= 400) {
      save("daraja.stk.query.processing", result.status, result.body);
      for (let i = 0; i < 24 && result.status >= 400; i++) {
        await sleep(5000);
        result = await query();
      }
    }
    if (result.status < 400) save("daraja.stk.query.response", result.status, result.body);
  }

  const callback = (await callbacks.next()) as { Body?: { stkCallback?: { ResultCode?: number } } } | undefined;
  if (callback) save(callback.Body?.stkCallback?.ResultCode === 0 ? "daraja.stk.callback.success" : "daraja.stk.callback.cancelled", undefined, callback);
  callbacks.close();
}

async function recordMomo() {
  const base = env("MOMO_BASE", "https://sandbox.momodeveloper.mtn.com");
  const key = env("MOMO_COLLECTION_KEY");
  const host = env("MOMO_CALLBACK_HOST");
  const payer = env("MOMO_PAYER", "46733123450");
  const subscription = { "Ocp-Apim-Subscription-Key": key };
  const callbacks = listenForCallback();

  const userId = randomUUID();
  const created = await call("POST", `${base}/v1_0/apiuser`, { ...subscription, "X-Reference-Id": userId }, { providerCallbackHost: host });
  save("momo.apiuser.create", created.status, created.body);
  const apiKey = await call("POST", `${base}/v1_0/apiuser/${userId}/apikey`, subscription);
  save("momo.apikey.create", apiKey.status, apiKey.body);

  const basic = Buffer.from(`${userId}:${(apiKey.body as { apiKey: string }).apiKey}`).toString("base64");
  const token = await call("POST", `${base}/collection/token/`, { ...subscription, authorization: `Basic ${basic}` });
  save("momo.token", token.status, token.body);

  const headers = {
    ...subscription,
    authorization: `Bearer ${(token.body as { access_token: string }).access_token}`,
    "X-Target-Environment": "sandbox",
    ...(callbackUrl && { "X-Callback-Url": callbackUrl }),
  };
  const ref = randomUUID();
  const pay = () =>
    call("POST", `${base}/collection/v1_0/requesttopay`, { ...headers, "X-Reference-Id": ref }, {
      amount: "10",
      currency: "EUR",
      externalId: "contract-1",
      payer: { partyIdType: "MSISDN", partyId: payer },
      payerMessage: "contract",
      payeeNote: "contract",
    });
  const first = await pay();
  save("momo.requesttopay.response", first.status, first.body);
  const duplicate = await pay();
  save("momo.error.duplicate_reference", duplicate.status, duplicate.body);

  let status = await call("GET", `${base}/collection/v1_0/requesttopay/${ref}`, headers);
  for (let i = 0; i < 24 && (status.body as { status?: string }).status === "PENDING"; i++) {
    await sleep(2500);
    status = await call("GET", `${base}/collection/v1_0/requesttopay/${ref}`, headers);
  }
  const final = (status.body as { status?: string }).status;
  if (final === "SUCCESSFUL") save("momo.requesttopay.status.successful", status.status, status.body);
  if (final === "FAILED") save("momo.requesttopay.status.failed", status.status, status.body);

  const callback = await callbacks.next(15_000);
  if (callback && final === "SUCCESSFUL") save("momo.callback.successful", undefined, callback);
  callbacks.close();

  const balance = await call("GET", `${base}/collection/v1_0/account/balance`, headers);
  save("momo.balance", balance.status, balance.body);
}

if (target === "daraja") await recordDaraja();
else if (target === "momo") await recordMomo();
else {
  console.error("usage: tsx scripts/record.ts <daraja|momo>");
  process.exit(1);
}
