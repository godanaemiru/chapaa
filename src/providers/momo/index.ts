import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { TokenBook, basicCredentials, bearer } from "../../core/tokens.js";
import { isScenario } from "../../core/scenarios.js";
import type { Scenario, Transaction } from "../../core/types.js";
import { scheduleOutcome } from "../outcome.js";
import type { ProviderContext, ProviderPlugin } from "../types.js";

type Product = "collection" | "disbursement";

const PRODUCTS: Record<Product, { kind: string; resource: string; party: "payer" | "payee" }> = {
  collection: { kind: "requesttopay", resource: "requesttopay", party: "payer" },
  disbursement: { kind: "transfer", resource: "transfer", party: "payee" },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The sandbox reports the failure reason as a plain string code (observed 2026-11-29), not an object.
const FAILURES: Record<string, string> = {
  user_cancelled: "APPROVAL_REJECTED",
  insufficient_funds: "NOT_ENOUGH_FUNDS",
  timeout: "EXPIRED",
};

function apiError(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ code, message });
}

function header(req: FastifyRequest, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function makeGuard(ctx: ProviderContext, tokens: TokenBook) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const authorization = header(req, "authorization");
    if (!authorization?.startsWith("Bearer ") || (ctx.config.auth.strict && !tokens.isValid(bearer(authorization)))) {
      return reply.code(401).send({
        statusCode: 401,
        message: "Access denied due to invalid subscription key or bearer token.",
      });
    }
  };
}

async function subscriptionKeyHook(ctx: ProviderContext, req: FastifyRequest, reply: FastifyReply) {
  if (!ctx.config.auth.strict) return;
  const key = header(req, "ocp-apim-subscription-key");
  const valid = ctx.config.auth.momoSubscriptionKeys;
  if (!key) {
    return reply.code(401).send({
      statusCode: 401,
      message: "Access denied due to missing subscription key. Make sure to include subscription key when making requests to an API.",
    });
  }
  if (valid && !valid.includes(key)) {
    return reply.code(401).send({
      statusCode: 401,
      message: "Access denied due to invalid subscription key. Make sure to provide a valid key for an active subscription.",
    });
  }
}

function statusBody(tx: Transaction, party: "payer" | "payee") {
  const request = tx.request as Record<string, unknown>;
  const body: Record<string, unknown> = {
    amount: request.amount,
    currency: request.currency,
    externalId: request.externalId,
    [party]: request[party],
    payerMessage: request.payerMessage,
    payeeNote: request.payeeNote,
    status: tx.state === "pending" ? "PENDING" : tx.state === "succeeded" ? "SUCCESSFUL" : "FAILED",
  };
  if (tx.state === "succeeded") body.financialTransactionId = tx.ids.financialTransactionId;
  if (tx.state === "failed" || tx.state === "timeout") body.reason = FAILURES[tx.scenario] ?? "EXPIRED";
  return body;
}

// The callback body is the status body without payerMessage (observed on the sandbox, 2026-11-29).
function callbackBody(tx: Transaction, party: "payer" | "payee") {
  const { payerMessage: _omitted, ...rest } = statusBody(tx, party);
  return rest;
}

function finalize(
  ctx: ProviderContext,
  tx: Transaction,
  scenario: Scenario,
  party: "payer" | "payee",
) {
  return scheduleOutcome(ctx, tx, scenario, () => {
    if (scenario === "user_cancelled" || scenario === "insufficient_funds") tx.state = "failed";
    else if (scenario === "timeout") tx.state = "timeout";
    else {
      tx.state = "succeeded";
      tx.ids.financialTransactionId = String(Math.floor(Math.random() * 9e9) + 1e9);
    }
    return scenario === "timeout" ? undefined : callbackBody(tx, party);
  });
}

function registerProduct(
  app: FastifyInstance,
  ctx: ProviderContext,
  product: Product,
  tokens: TokenBook,
  apiUsers: { get(id: string): { apiKey?: string } | undefined },
) {
  const { kind, resource, party } = PRODUCTS[product];
  const guard = makeGuard(ctx, tokens);

  app.post(`/${product}/token`, async (req, reply) => {
    const authorization = header(req, "authorization");
    const creds = basicCredentials(authorization);
    const denied = !authorization?.startsWith("Basic ") || (ctx.config.auth.strict && !(creds && creds.secret !== "" && apiUsers.get(creds.user)?.apiKey === creds.secret));
    if (denied) {
      return reply.code(401).send({ statusCode: 401, message: "Access denied due to invalid credentials." });
    }
    const token = randomBytes(24).toString("hex");
    tokens.issue(token);
    return { access_token: token, token_type: "access_token", expires_in: 3600 };
  });

  app.post(`/${product}/v1_0/${resource}`, { onRequest: guard }, async (req, reply) => {
    const referenceId = header(req, "x-reference-id");
    if (!referenceId || !UUID_RE.test(referenceId)) {
      return apiError(reply, 400, "INVALID_REFERENCE_ID", "X-Reference-Id must be a valid UUID.");
    }
    if (!header(req, "x-target-environment")) {
      return apiError(reply, 400, "MISSING_TARGET_ENVIRONMENT", "X-Target-Environment header is required.");
    }
    const scenarioHeader = header(req, "x-jaribio-scenario") ?? header(req, "x-chapaa-scenario");
    if (scenarioHeader && !isScenario(scenarioHeader)) {
      return apiError(reply, 400, "UNKNOWN_SCENARIO", `Unknown scenario: ${scenarioHeader}`);
    }

    const body = (req.body ?? {}) as Record<string, any>;
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return apiError(reply, 400, "INVALID_AMOUNT", "amount must be a positive number.");
    }
    if (!body.currency) return apiError(reply, 400, "INVALID_CURRENCY", "currency is required.");
    const partyId = body[party]?.partyId;
    if (!partyId) return apiError(reply, 400, "INVALID_PARTY", `${party}.partyId is required.`);

    const duplicate = ctx.store.findByExternalId("referenceId", referenceId);
    if (duplicate?.kind === kind) {
      return apiError(reply, 409, "RESOURCE_ALREADY_EXIST", "Duplicated reference id. Creation of resource failed.");
    }

    const phone = String(partyId);
    const scenario = ctx.chaos.resolve(phone, scenarioHeader);
    const callbackUrl = header(req, "x-callback-url");

    const tx: Transaction = {
      id: randomUUID(),
      provider: "momo",
      kind,
      state: "pending",
      scenario,
      amount,
      phone,
      ids: { referenceId },
      ...(callbackUrl && { callbackUrl }),
      request: body,
      createdAt: new Date().toISOString(),
      attempts: [],
    };
    ctx.store.add(tx);
    await finalize(ctx, tx, scenario, party);
    return reply.code(202).send();
  });

  app.get<{ Params: { referenceId: string } }>(
    `/${product}/v1_0/${resource}/:referenceId`,
    { onRequest: guard },
    async (req, reply) => {
      const tx = ctx.store.findByExternalId("referenceId", req.params.referenceId);
      if (!tx || tx.kind !== kind) {
        return apiError(reply, 404, "RESOURCE_NOT_FOUND", "Requested resource was not found.");
      }
      return statusBody(tx, party);
    },
  );

  app.get(`/${product}/v1_0/accountholder/:type/:id/active`, { onRequest: guard }, async () => ({ result: true }));

  app.get(`/${product}/v1_0/account/balance`, { onRequest: guard }, async () => ({
    availableBalance: "1000",
    currency: "EUR",
  }));
}

export const momoProvider: ProviderPlugin = (ctx) => async (app) => {
  const apiUsers = ctx.store.namespace<{ providerCallbackHost: string; apiKey?: string }>("momo.apiusers");
  const tokens = new TokenBook(() => ctx.config.auth.tokenTtlMs);

  app.addHook("onRequest", (req, reply) => subscriptionKeyHook(ctx, req, reply));

  app.post("/v1_0/apiuser", async (req, reply) => {
    const id = header(req, "x-reference-id");
    if (!id || !UUID_RE.test(id)) {
      return apiError(reply, 400, "INVALID_REFERENCE_ID", "X-Reference-Id must be a valid UUID.");
    }
    if (apiUsers.has(id)) {
      return apiError(reply, 409, "RESOURCE_ALREADY_EXIST", "Duplicated reference id. Creation of resource failed.");
    }
    const body = (req.body ?? {}) as { providerCallbackHost?: string };
    apiUsers.set(id, { providerCallbackHost: body.providerCallbackHost ?? "" });
    return reply.code(201).send();
  });

  app.post<{ Params: { id: string } }>("/v1_0/apiuser/:id/apikey", async (req, reply) => {
    const user = apiUsers.get(req.params.id);
    if (!user) return apiError(reply, 404, "RESOURCE_NOT_FOUND", "Requested resource was not found.");
    user.apiKey = randomBytes(16).toString("hex");
    return reply.code(201).send({ apiKey: user.apiKey });
  });

  app.get<{ Params: { id: string } }>("/v1_0/apiuser/:id", async (req, reply) => {
    const user = apiUsers.get(req.params.id);
    if (!user) return apiError(reply, 404, "RESOURCE_NOT_FOUND", "Requested resource was not found.");
    return { providerCallbackHost: user.providerCallbackHost, targetEnvironment: "sandbox" };
  });

  registerProduct(app, ctx, "collection", tokens, apiUsers);
  registerProduct(app, ctx, "disbursement", tokens, apiUsers);
};
