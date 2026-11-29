/**
 * Records responses from the real Daraja / MTN MoMo sandboxes into contracts/recorded/*.json.
 * The contract tests then compare jaribio against those recordings instead of the documentation fixtures.
 *
 *   npx tsx scripts/record.ts daraja
 *   npx tsx scripts/record.ts momo
 *
 * See the "Contract tests" section of the README for the environment variables.
 */
import { constants, publicEncrypt, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const target = process.argv[2];
const root = join(import.meta.dirname, "..");
const outDir = process.env.RECORD_OUT ?? join(root, "contracts", "recorded");
const callbackBase = process.env.CALLBACK_URL?.replace(/\/$/, "");
const recordPort = Number(process.env.RECORD_PORT ?? 8787);

function env(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
}

// Fixtures are labelled source "sandbox", so refuse to write them from a local server by accident.
function guardLocal(base: string) {
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(base) && !process.env.RECORD_OUT) {
    throw new Error("the base URL is local: set RECORD_OUT to a scratch folder so the output is never mistaken for sandbox recordings");
  }
}

const SECRET_KEYS = new Set(["access_token", "apiKey"]);
const redact = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEYS.has(k) ? "REDACTED" : redact(v)]));
  }
  return value;
};

const saved = new Set<string>();
function save(id: string, status: number | undefined, body: unknown) {
  if (saved.has(id)) return;
  saved.add(id);
  mkdirSync(outDir, { recursive: true });
  const fixture = { id, source: "sandbox", ...(status !== undefined && { status }), body: body === "" ? null : redact(body) };
  writeFileSync(join(outDir, `${id}.json`), JSON.stringify(fixture, null, 2) + "\n");
  console.log(`recorded ${id}${status !== undefined ? ` (HTTP ${status})` : ""}`);
}

async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (err) {
    console.log(`skipped ${name}: ${err instanceof Error ? err.message : err}`);
  }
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const hook = (path: string) => (callbackBase ? `${callbackBase}${path}` : `https://example.com${path}`);

/** Local HTTP server that collects callbacks per path. CALLBACK_URL must be a public URL that forwards to it. */
function startReceiver() {
  const queues = new Map<string, unknown[]>();
  const waiters = new Map<string, ((v: unknown) => void)[]>();
  const canned: Record<string, unknown> = {
    "/validate": { ResultCode: "0", ResultDesc: "Accepted" },
    "/confirm": { ResultCode: 0, ResultDesc: "Success" },
  };

  if (!callbackBase) {
    return { next: async (_path: string, _ms?: number) => undefined as unknown, close: () => {} };
  }

  const server = createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      let body: unknown = data;
      try {
        body = JSON.parse(data);
      } catch {
        /* keep raw text */
      }
      const waiter = waiters.get(path)?.shift();
      if (waiter) waiter(body);
      else queues.set(path, [...(queues.get(path) ?? []), body]);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(canned[path] ?? {}));
    });
  }).listen(recordPort);
  console.log(`listening for callbacks on :${recordPort}; ${callbackBase} must forward there`);

  return {
    next: (path: string, ms = 120_000) =>
      new Promise<unknown>((resolve) => {
        const queued = queues.get(path)?.shift();
        if (queued !== undefined) return resolve(queued);
        const waiter = (v: unknown) => {
          clearTimeout(timer);
          resolve(v);
        };
        const timer = setTimeout(() => {
          waiters.set(path, (waiters.get(path) ?? []).filter((w) => w !== waiter));
          resolve(undefined);
        }, ms);
        waiters.set(path, [...(waiters.get(path) ?? []), waiter]);
      }),
    close: () => server.close(),
  };
}

function securityCredential(): string {
  if (process.env.DARAJA_SECURITY_CREDENTIAL) return process.env.DARAJA_SECURITY_CREDENTIAL;
  const cert = readFileSync(env("DARAJA_CERT_PATH"));
  return publicEncrypt({ key: cert, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(env("DARAJA_INITIATOR_PASSWORD"))).toString("base64");
}

async function recordDaraja() {
  const base = env("DARAJA_BASE", "https://sandbox.safaricom.co.ke");
  guardLocal(base);
  const shortCode = env("DARAJA_STK_SHORTCODE", "174379");
  const passkey = env("DARAJA_PASSKEY");
  const phone = env("DARAJA_PHONE");
  const basic = Buffer.from(`${env("DARAJA_CONSUMER_KEY")}:${env("DARAJA_CONSUMER_SECRET")}`).toString("base64");
  const rx = startReceiver();

  const token = await call("GET", `${base}/oauth/v1/generate?grant_type=client_credentials`, { authorization: `Basic ${basic}` });
  save("daraja.oauth.token", token.status, token.body);
  const bearer = { authorization: `Bearer ${(token.body as Json).access_token}` };
  const stkUrl = `${base}/mpesa/stkpush/v1/processrequest`;

  await step("missing-auth-header errors", async () => {
    const stk = await call("POST", stkUrl, {}, {});
    save("daraja.error.missing_auth_header", stk.status, stk.body);
    const oauth = await call("GET", `${base}/oauth/v1/generate?grant_type=client_credentials`, {});
    save("daraja.error.oauth_missing_auth", oauth.status, oauth.body);
  });
  await step("bad-request error", async () => {
    const res = await call("POST", stkUrl, bearer, {});
    save("daraja.error.bad_request", res.status, res.body);
  });

  let receipt: string | undefined;

  await step("STK Push", async () => {
    const timestamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    const password = Buffer.from(shortCode + passkey + timestamp).toString("base64");
    const push = await call("POST", stkUrl, bearer, {
      BusinessShortCode: shortCode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: "CustomerPayBillOnline",
      Amount: 1,
      PartyA: phone,
      PartyB: shortCode,
      PhoneNumber: phone,
      CallBackURL: hook("/stk"),
      AccountReference: "jaribio",
      TransactionDesc: "contract",
    });
    save("daraja.stk.push.response", push.status, push.body);

    const checkoutId = (push.body as Json).CheckoutRequestID;
    if (checkoutId) {
      const query = () =>
        call("POST", `${base}/mpesa/stkpushquery/v1/query`, bearer, {
          BusinessShortCode: shortCode,
          Password: password,
          Timestamp: timestamp,
          CheckoutRequestID: checkoutId,
        });
      // The sandbox reports a pending payment as HTTP 200 with ResultCode "4999" (observed 2026-11-29).
      const pending = (r: { status: number; body: unknown }) => r.status >= 400 || (r.body as Json).ResultCode === "4999";
      let result = await query();
      if (pending(result)) {
        // The sandbox sometimes answers a pending query with HTTP 500 / 500.001.1001 and an empty message instead
        // (seen once). Only the 200 / 4999 form is the recorded fixture; the 500 form is noted in the README.
        if (result.status < 400) save("daraja.stk.query.processing", result.status, result.body);
        else console.log(`pending STK query answered HTTP ${result.status} ${JSON.stringify(result.body)} (not saved)`);
        // A sandbox payment to a test number may never settle, so only wait briefly.
        for (let i = 0; i < 6 && pending(result); i++) {
          await sleep(5000);
          result = await query();
        }
      }
      if (!pending(result)) save("daraja.stk.query.response", result.status, result.body);
    }

    const callback = (await rx.next("/stk")) as Json | undefined;
    if (callback) {
      const stk = callback.Body?.stkCallback;
      save(stk?.ResultCode === 0 ? "daraja.stk.callback.success" : "daraja.stk.callback.cancelled", undefined, callback);
      receipt = stk?.CallbackMetadata?.Item?.find((i: Json) => i.Name === "MpesaReceiptNumber")?.Value;
    }
  });

  await step("C2B", async () => {
    const c2bCode = env("DARAJA_C2B_SHORTCODE", "600984");
    const register = await call("POST", `${base}/mpesa/c2b/v2/registerurl`, bearer, {
      ShortCode: Number(c2bCode),
      ResponseType: "Completed",
      ConfirmationURL: hook("/confirm"),
      ValidationURL: hook("/validate"),
    });
    if (register.status === 200) save("daraja.c2b.register.response", register.status, register.body);
    else console.log(`C2B register returned HTTP ${register.status} (already registered?): ${JSON.stringify(register.body)}`);

    const simulate = await call("POST", `${base}/mpesa/c2b/v2/simulate`, bearer, {
      ShortCode: Number(c2bCode),
      CommandID: "CustomerPayBillOnline",
      Amount: 1,
      Msisdn: Number(phone),
      BillRefNumber: "jaribio",
    });
    save("daraja.c2b.simulate.response", simulate.status, simulate.body);

    const confirmation = (await rx.next("/confirm")) as Json | undefined;
    if (confirmation) {
      save("daraja.c2b.confirmation", undefined, confirmation);
      receipt ??= confirmation.TransID;
    }
  });

  const initiator = () => env("DARAJA_INITIATOR");
  const businessCode = () => env("DARAJA_B2C_SHORTCODE", "600992");

  await step("B2C", async () => {
    const res = await call("POST", `${base}/mpesa/b2c/v3/paymentrequest`, bearer, {
      OriginatorConversationID: randomUUID(),
      InitiatorName: initiator(),
      SecurityCredential: securityCredential(),
      CommandID: "BusinessPayment",
      Amount: 10,
      PartyA: businessCode(),
      PartyB: phone,
      Remarks: "contract",
      QueueTimeOutURL: hook("/b2c/timeout"),
      ResultURL: hook("/b2c/result"),
    });
    save("daraja.b2c.response", res.status, res.body);

    const result = (await rx.next("/b2c/result")) as Json | undefined;
    if (result) {
      const ok = String(result.Result?.ResultCode) === "0";
      save(ok ? "daraja.b2c.result.success" : "daraja.b2c.result.failure", undefined, result);
      if (ok) receipt = result.Result.TransactionID;
    }
  });

  const adminBody = (command: string, transactionId: string, extra: Json) => ({
    Initiator: initiator(),
    SecurityCredential: securityCredential(),
    CommandID: command,
    TransactionID: transactionId,
    QueueTimeOutURL: hook("/admin/timeout"),
    ResultURL: hook("/admin/result"),
    Remarks: "contract",
    ...extra,
  });

  await step("Transaction Status", async () => {
    if (!receipt) throw new Error("no completed transaction to look up (run with CALLBACK_URL so a callback can deliver a receipt)");
    const res = await call("POST", `${base}/mpesa/transactionstatus/v1/query`, bearer,
      adminBody("TransactionStatusQuery", receipt, { PartyA: businessCode(), IdentifierType: "4" }));
    save("daraja.txstatus.response", res.status, res.body);
    const result = (await rx.next("/admin/result")) as Json | undefined;
    if (result && String(result.Result?.ResultCode) === "0") save("daraja.txstatus.result.success", undefined, result);
  });

  await step("Account Balance", async () => {
    const res = await call("POST", `${base}/mpesa/accountbalance/v1/query`, bearer, {
      Initiator: initiator(),
      SecurityCredential: securityCredential(),
      CommandID: "AccountBalance",
      PartyA: businessCode(),
      IdentifierType: "4",
      Remarks: "contract",
      QueueTimeOutURL: hook("/balance/timeout"),
      ResultURL: hook("/balance/result"),
    });
    save("daraja.balance.response", res.status, res.body);
    const result = (await rx.next("/balance/result")) as Json | undefined;
    if (result && String(result.Result?.ResultCode) === "0") save("daraja.balance.result.success", undefined, result);
  });

  await step("Reversal", async () => {
    const reverse = (id: string) =>
      call("POST", `${base}/mpesa/reversal/v1/request`, bearer,
        adminBody("TransactionReversal", id, { Amount: 10, ReceiverParty: businessCode(), RecieverIdentifierType: "11" }));

    const unknown = await reverse("NOSUCHTXN1");
    if (unknown.status >= 400) save("daraja.reversal.error.invalid_transaction", unknown.status, unknown.body);
    else {
      // The sandbox accepts a reversal of an unknown transaction and reports R000002 in the result callback.
      save("daraja.reversal.response", unknown.status, unknown.body);
      const rejected = (await rx.next("/admin/result", 60_000)) as Json | undefined;
      if (rejected) save(String(rejected.Result?.ResultCode) === "0" ? "daraja.reversal.result.success" : "daraja.reversal.result.failure", undefined, rejected);
    }

    if (!receipt) throw new Error("no completed transaction to reverse");
    const first = await reverse(receipt);
    save("daraja.reversal.response", first.status, first.body);
    const firstResult = (await rx.next("/admin/result")) as Json | undefined;
    if (firstResult) {
      const ok = String(firstResult.Result?.ResultCode) === "0";
      save(ok ? "daraja.reversal.result.success" : "daraja.reversal.result.failure", undefined, firstResult);
      if (ok) {
        await reverse(receipt);
        const second = (await rx.next("/admin/result")) as Json | undefined;
        if (second && String(second.Result?.ResultCode) !== "0") save("daraja.reversal.result.failure", undefined, second);
      }
    }
  });

  rx.close();
}

async function momoUser(base: string, key: string, product: "collection" | "disbursement", host: string) {
  const subscription = { "Ocp-Apim-Subscription-Key": key };
  const userId = randomUUID();
  const created = await call("POST", `${base}/v1_0/apiuser`, { ...subscription, "X-Reference-Id": userId }, { providerCallbackHost: host });
  save("momo.apiuser.create", created.status, created.body);
  const apiKey = await call("POST", `${base}/v1_0/apiuser/${userId}/apikey`, subscription);
  save("momo.apikey.create", apiKey.status, apiKey.body);
  const basic = Buffer.from(`${userId}:${(apiKey.body as Json).apiKey}`).toString("base64");
  const token = await call("POST", `${base}/${product}/token/`, { ...subscription, authorization: `Basic ${basic}` });
  save("momo.token", token.status, token.body);
  return {
    ...subscription,
    authorization: `Bearer ${(token.body as Json).access_token}`,
    "X-Target-Environment": "sandbox",
    ...(callbackBase && { "X-Callback-Url": hook("/momo") }),
  };
}

async function pollMomo(url: string, headers: Record<string, string>) {
  let status = await call("GET", url, headers);
  for (let i = 0; i < 24 && (status.body as Json).status === "PENDING"; i++) {
    await sleep(2500);
    status = await call("GET", url, headers);
  }
  return status;
}

async function recordMomo() {
  const base = env("MOMO_BASE", "https://sandbox.momodeveloper.mtn.com");
  guardLocal(base);
  const host = env("MOMO_CALLBACK_HOST");
  const rx = startReceiver();

  await step("MoMo collection", async () => {
    const headers = await momoUser(base, env("MOMO_COLLECTION_KEY"), "collection", host);
    const payers = env("MOMO_PAYERS", "46733123450").split(",");

    for (const [index, payer] of payers.entries()) {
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
      if (index === 0) {
        const duplicate = await pay();
        save("momo.error.duplicate_reference", duplicate.status, duplicate.body);
      }

      const status = await pollMomo(`${base}/collection/v1_0/requesttopay/${ref}`, headers);
      const final = (status.body as Json).status;
      if (final === "SUCCESSFUL") save("momo.requesttopay.status.successful", status.status, status.body);
      if (final === "FAILED") save("momo.requesttopay.status.failed", status.status, status.body);

      const callback = await rx.next("/momo", 15_000);
      if (callback && final === "SUCCESSFUL") save("momo.callback.successful", undefined, callback);
      if (callback && final === "FAILED") save("momo.callback.failed", undefined, callback);
    }

    const balance = await call("GET", `${base}/collection/v1_0/account/balance`, headers);
    if (balance.status < 400) save("momo.balance", balance.status, balance.body);
    else console.log(`balance returned HTTP ${balance.status} ${JSON.stringify(balance.body)} (not saved)`);
  });

  await step("MoMo disbursement", async () => {
    const headers = await momoUser(base, env("MOMO_DISBURSEMENT_KEY"), "disbursement", host);
    const ref = randomUUID();
    const res = await call("POST", `${base}/disbursement/v1_0/transfer`, { ...headers, "X-Reference-Id": ref }, {
      amount: "5",
      currency: "EUR",
      externalId: "contract-2",
      payee: { partyIdType: "MSISDN", partyId: env("MOMO_PAYEE", "46733123450") },
      payerMessage: "contract",
      payeeNote: "contract",
    });
    save("momo.transfer.response", res.status, res.body);
    const status = await pollMomo(`${base}/disbursement/v1_0/transfer/${ref}`, headers);
    if ((status.body as Json).status === "SUCCESSFUL") save("momo.transfer.status.successful", status.status, status.body);
  });

  rx.close();
}

function report() {
  const ids = new Set<string>();
  for (const file of ["daraja.json", "momo.json"]) {
    const path = join(root, "contracts", file);
    if (existsSync(path)) for (const fx of JSON.parse(readFileSync(path, "utf8")) as { id: string }[]) ids.add(fx.id);
  }
  const prefix = target === "daraja" ? "daraja." : "momo.";
  const missing = [...ids].filter((id) => id.startsWith(prefix) && !saved.has(id));
  console.log(`\nrecorded ${saved.size} fixture(s) into ${outDir}`);
  if (missing.length) console.log(`not recorded (still docs-mirror or unverified):\n  ${missing.join("\n  ")}`);
}

if (target === "daraja") await recordDaraja();
else if (target === "momo") await recordMomo();
else {
  console.error("usage: tsx scripts/record.ts <daraja|momo>");
  process.exit(1);
}
report();
process.exit(0);
