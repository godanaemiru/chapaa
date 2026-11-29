# chapaa

A local emulator for African mobile-money APIs. Point your existing M-Pesa (Daraja) code at `localhost` and get realistic callbacks and failures. No KYC, no sandbox credentials, no internet.

**Website and live demo: <https://godanaemiru.github.io/chapaa/>**: press a test phone number and see the exact callback chapaa sends.

> **Alpha.** Most response shapes were observed on the real Daraja and MTN MoMo sandboxes (23 of 35 contract fixtures); 8 follow the Daraja v3 docs and 4 are from memory and unconfirmed (MoMo Disbursement and the Daraja Account Balance result). Treat a passing test against chapaa as "matches what we recorded", and still test against the real sandbox before going live. See [Contract tests](#contract-tests) for exactly what is verified, and issues and recorded fixtures are very welcome.

Supported: Daraja (STK Push, C2B, B2C, Transaction Status, Reversal, Account Balance) and MTN MoMo (Collections, Disbursements).

Checked against real client code: the Daraja flows run unmodified through the npm libraries `mpesa-api`, `@kepas/daraja-js`, `daraja.js` and `daraja-sdk-ts` (pointed at chapaa with a network redirect, since none of them has a base-URL option), including their callback parsers. That shows chapaa is compatible with what typical clients send and parse, not that it matches the real sandbox.

## Run

```bash
npx chapaa           # http://localhost:8080
```

From a clone:

```bash
npm install
npm run dev
```

Inspector UI: <http://localhost:8080/__chapaa/>

## Trigger failures

Pick the outcome with a magic phone number or the `X-Chapaa-Scenario` header (header wins).

| Phone | Scenario | Behaviour |
|---|---|---|
| `254700000001` | `user_cancelled` | callback `ResultCode 1032` |
| `254700000002` | `insufficient_funds` | callback `ResultCode 1` |
| `254700000003` | `timeout` | no callback; query returns `1037` |
| `254700000004` | `duplicate_callback` | success callback delivered twice |
| `254700000005` | `delayed_callback` | success state now, callback after 90s |
| `46733123451`–`55` | same five, for MTN MoMo | MoMo callbacks are `POST` (without `payerMessage`); a failure's `reason` is a string such as `APPROVAL_REJECTED`, `NOT_ENOUGH_FUNDS` or `EXPIRED` |
| `254700000006` / `46733123456` | `early_callback` | the callback is delivered **before** the API call returns, to catch code that stores the transaction id only after the response |
| anything else | `success` | success callback after 2s |

## Configuration (env)

| Variable | Default | |
|---|---|---|
| `PORT` | `8080` | |
| `CHAPAA_CALLBACK_DELAY_MS` | `2000` | delay before the outcome is final |
| `CHAPAA_DELAYED_CALLBACK_MS` | `90000` | delay for `delayed_callback` |
| `CHAPAA_DB` | unset | SQLite file path; see Persistence |
| `CHAPAA_STRICT_AUTH` | unset | `1` makes chapaa reject bad tokens and keys like the real APIs; see Strict auth |
| `CHAPAA_REWRITE_LOCALHOST_TO` | unset | e.g. `host.docker.internal`, so callbacks to `localhost` reach the host from inside Docker |

## GitHub Action

Run the emulator in CI next to your tests. It works on Linux, macOS and Windows runners.

```yaml
steps:
  - uses: actions/checkout@v4
  - uses: godanaemiru/chapaa@v0.2.9
    id: chapaa
    with:
      callback-delay-ms: 200
      chaos-seed: 1
  - run: npm test
    env:
      DARAJA_BASE_URL: ${{ steps.chapaa.outputs.url }}   # also exported to every later step as CHAPAA_URL
  - if: failure()
    run: cat "${{ steps.chapaa.outputs.log-file }}"
```

- Your app and tests reach it at `http://127.0.0.1:8080` (change with `port`). Callback URLs pointing at localhost work as they are, because everything runs on the same machine.
- Call `POST $CHAPAA_URL/__chapaa/reset` between test files so they start clean, and `PUT $CHAPAA_URL/__chapaa/chaos` to turn faults on for one test.
- Inputs mirror the environment variables below: `port`, `db`, `callback-delay-ms`, `delayed-callback-ms`, `rewrite-localhost-to`, `chaos-http-error-rate`, `chaos-outcome-failure-rate`, `chaos-latency-ms`, `chaos-callback-jitter-ms`, `chaos-seed`, `retry-max-attempts`, `retry-base-delay-ms`, `retry-factor`, plus `node-version` (default 22), `wait-timeout` (default 30 s) and `package`.
- `package: local` (the default) builds the chapaa source that ships with the action, which takes about 20 s. Once chapaa is published to npm, `package: chapaa@x.y.z` skips the build.
- The step fails, with the emulator log printed, if the port is already taken or the server doesn't come up in time.
- The emulator keeps running until the job ends; it isn't stopped by a post step.

## Strict auth

By default chapaa accepts any token, credential and key, so a missing or expired token in your code goes unnoticed until you hit the real sandbox. Set `CHAPAA_STRICT_AUTH=1` to turn on the checks:

- **Daraja:** an `Authorization: Bearer` token must be one that `/oauth/v1/generate` issued and that has not expired, otherwise `404` / `404.001.03` ("Invalid Access Token"). Set `CHAPAA_DARAJA_CONSUMER_KEY` and `CHAPAA_DARAJA_CONSUMER_SECRET` to also reject other OAuth credentials with an empty `400`; without them any well-formed `key:secret` is accepted.
- **MoMo:** every call needs an `Ocp-Apim-Subscription-Key` (`401` without). Set `CHAPAA_MOMO_SUBSCRIPTION_KEYS=key1,key2` to reject keys outside that list. The token call needs the Basic credentials of an API user that has an API key (create both with `/v1_0/apiuser` and `/apikey` first), and later calls need a token chapaa issued.
- `CHAPAA_TOKEN_TTL_MS` (default `3600000`) sets how long tokens live. Set it low to test that your code refreshes expired tokens.

Tokens are kept in memory, so a restart invalidates them even with `CHAPAA_DB`. The Daraja error codes and the empty `400` were seen on the real sandbox. The MoMo `401` messages are the standard text of the API gateway and were not recorded. Separate keys per MoMo product, and what the real MoMo API says for an expired bearer token, are not emulated.

## Persistence

By default all state is in memory and lost on exit. Set `CHAPAA_DB=./chapaa.db` to keep it in a SQLite file: transactions with their callback history, C2B URL registrations and MoMo API users survive restarts.

```bash
docker run -p 8080:8080 -v chapaa-data:/data -e CHAPAA_DB=/data/chapaa.db chapaa
```

- In Git Bash on Windows, prefix the `docker run` command with `MSYS_NO_PATHCONV=1`, or Git Bash rewrites `/data/chapaa.db` into a Windows path.
- Needs Node.js 22.13 or newer (it uses the built-in `node:sqlite`, which prints an experimental warning). Without `CHAPAA_DB` it still runs on Node 20.
- Changes are written about every 200 ms and again on shutdown, so a hard kill can lose the last fraction of a second.
- Transactions still pending at shutdown come back as timed out (Daraja query `ResultCode 1037`, MoMo `FAILED`/`EXPIRED`), since their timers are gone. Callbacks that were scheduled but not yet sent, such as a 90 s `delayed_callback`, are dropped.
- `POST /__chapaa/reset` clears the stored transactions too. Registrations and API users are kept.
- The schema is versioned: an older chapaa refuses to open a database written by a newer one.

## Chaos mode

Off by default. Faults apply to provider routes only, never to `/__chapaa/*`.

| Variable | Effect |
|---|---|
| `CHAPAA_CHAOS_HTTP_ERROR_RATE` | fraction (0–1) of API requests answered `503` before processing |
| `CHAPAA_CHAOS_OUTCOME_FAILURE_RATE` | fraction of transactions with no magic phone or header that get a random non-success scenario |
| `CHAPAA_CHAOS_CALLBACK_JITTER_MS` | each callback is delayed by a random 0–N ms extra, so callbacks for transactions started close together arrive in a different order than they were created |
| `CHAPAA_CHAOS_LATENCY_MS` | `min-max` (or a single value) added to every API request |
| `CHAPAA_CHAOS_SEED` | makes the random choices reproducible, for CI |

Change it while running, e.g. per test: `PUT /__chapaa/chaos` with `{"httpErrorRate": 0.2, "latencyMs": {"min": 100, "max": 800}}`; `GET` shows the current values. Explicit scenarios (magic phone, header) are never overridden by chaos.

## Callback retries

By default each callback is sent once. Set `CHAPAA_RETRY_MAX_ATTEMPTS` above 1 to retry on connection errors and non-2xx responses, waiting `CHAPAA_RETRY_BASE_DELAY_MS` (default 1000) × `CHAPAA_RETRY_FACTOR` (default 2) to the power of the attempt. Each attempt is listed in the inspector. Whether and how the real providers retry is unverified, so match it to your own provider's docs. Validation calls and manual resends are never retried.

## Implemented

- Daraja: `GET /oauth/v1/generate`, `POST /mpesa/stkpush/v1/processrequest`, `POST /mpesa/stkpushquery/v1/query`
- Daraja C2B: `POST /mpesa/c2b/{v1,v2}/registerurl`, `POST /mpesa/c2b/v1/simulate`. Simulate calls your ValidationURL first (reply `{"ResultCode":"0"}` to accept), then your ConfirmationURL. If validation is unreachable, `ResponseType` decides (`Completed` accepts, `Cancelled` rejects).
- Daraja B2C: `POST /mpesa/b2c/{v1,v3}/paymentrequest` with an async result to `ResultURL`. `user_cancelled` maps to `ResultCode 2001`, `insufficient_funds` to `1`.
- Daraja Transaction Status `POST /mpesa/transactionstatus/v1/query` and Reversal `POST /mpesa/reversal/v1/request`: look up the original by receipt number (from an STK callback, C2B `TransID` or B2C result). An unknown id returns 400. A second reversal returns result code `11`.
- MTN MoMo: `POST /v1_0/apiuser`, `POST /v1_0/apiuser/:id/apikey`, `GET /v1_0/apiuser/:id`, `POST /{collection,disbursement}/token`, `POST /collection/v1_0/requesttopay` + `GET …/:ref`, `POST /disbursement/v1_0/transfer` + `GET …/:ref`, `GET /{collection,disbursement}/v1_0/account/balance` (static `1000 EUR` for now). Duplicate `X-Reference-Id` returns 409. Credentials and subscription keys are accepted without checking.
- Inspector: `GET /__chapaa/transactions`, `GET`/`PUT /__chapaa/chaos`, `POST /__chapaa/reset`, `POST /__chapaa/transactions/:id/resend`

## Roadmap

See the MVP scope: Daraja C2B/B2C/Reversal/Transaction Status, MTN MoMo collections and disbursements, contract tests against real sandboxes.

## Contract tests

`npm test` includes a contract suite (`test/contract.test.ts`) that drives chapaa and compares every response and callback with a fixture in `contracts/`: same keys, same JSON types, and a few exact values such as `ResponseCode: "0"`. It catches emulator drift, for example a missing `ResultParameter` or a number where the real API sends a string.

Each fixture says where it came from:

| `source` | Meaning | Count |
|---|---|---|
| `sandbox` | observed on the real Daraja and MTN MoMo sandboxes (2026-11-28 and 2026-11-29) | 23 |
| `docs-mirror` | written from the Daraja v3 docs, read through a third-party GitHub mirror of the Safaricom pages, not the official portal | 8 |
| `unverified` | written from memory; the suite only pins current behaviour | 4 |

Nine of the 23 `sandbox` fixtures are MoMo: the API user, API key and token calls, the request to pay (HTTP 202), the duplicate-reference error (HTTP 409), and the status and callback of both a failed payment and a successful one. The other fourteen are Daraja: the OAuth token, the STK Push response, the STK query both while pending (HTTP 200 with result code `4999`) and once settled, a real STK callback (a cancelled payment, code `1032`), the C2B simulate response, the B2C, Account Balance and Reversal responses, three error bodies (missing `Authorization` header on STK Push and on OAuth, and a bad request), and two failure results: B2C with `2001` ("The initiator information is invalid.") and a reversal of an unknown transaction with `R000002`. The B2C failure and the reversal failure match what the docs mirror showed. Successful B2C, Transaction Status and Reversal results, and the Account Balance result, are not recorded: the sandbox rejected our initiator security credential in two runs (`2001`), and the balance result's `ErrorMsg` says why: "The current security credential of the user has expired." Recording them needs a sandbox initiator whose credential is still valid. The four `unverified` fixtures are the MoMo Disbursement calls and balance, and the Daraja Account Balance result. Treat a green run as "matches what we believe", not "matches the provider", until a full recording has been made.

Real recordings have corrected chapaa twice so far. A pending STK query was emulated as an HTTP 500 error, and the sandbox usually returns a normal 200 with result code `4999` ("The transaction is still under processing"). A cancelled payment's description was "Request cancelled by user", and the sandbox sends "Request Cancelled by user." with a capital C and a full stop.

Behaviour that chapaa does not reproduce yet:
- The sandbox answered a pending STK query once with HTTP 500, `errorCode` `500.001.1001` and an empty `errorMessage`, instead of the usual 200 with `4999`. It is not deterministic, and chapaa always returns the 200 form.
- A failed Account Balance request returns result code `2001` with parameters `ActionType`, `ErrorMsg` and `BOCompletedTime`. chapaa has no failing balance scenario.
- The C2B URL registration call returned HTTP 500 (`500.003.1001`, "Service is currently unreachable") in every recording run, so it isn't recorded, and neither is the C2B confirmation callback that depends on it.
- The sandbox resolved every test payment as cancelled, so a successful-payment callback isn't recorded either.

### Recording real fixtures

Needs sandbox credentials (not included). The recorder writes `contracts/recorded/<id>.json`, which overrides the matching fixture on the next test run, and prints which fixtures it could not record. Its request flow was exercised only against chapaa itself (as a stand-in server), never against the live sandboxes, so expect to adjust it on the first real run.

```bash
# Daraja
DARAJA_CONSUMER_KEY=... DARAJA_CONSUMER_SECRET=... DARAJA_PASSKEY=... DARAJA_PHONE=2547... \
  npm run contract:record -- daraja

# MTN MoMo (the callback host must be a hostname, not an IP)
MOMO_COLLECTION_KEY=... MOMO_CALLBACK_HOST=example.com npm run contract:record -- momo
```

What each extra variable unlocks:

| Fixtures | Needs |
|---|---|
| Daraja OAuth, error bodies, STK Push and query | the variables above only |
| STK callback, C2B register/simulate/confirmation, B2C results, Transaction Status, Reversal results | `CALLBACK_URL`, a public base URL (for example from a tunnel) that forwards to the recorder's local port `RECORD_PORT` (default 8787). The recorder serves `/stk`, `/confirm`, `/validate`, `/b2c/result`, `/admin/result` and `/momo` under it |
| C2B | optionally `DARAJA_C2B_SHORTCODE` (default 600984) |
| B2C, Transaction Status, Reversal | `DARAJA_INITIATOR` plus either `DARAJA_SECURITY_CREDENTIAL` or `DARAJA_CERT_PATH` (the portal's sandbox certificate) and `DARAJA_INITIATOR_PASSWORD`; optionally `DARAJA_B2C_SHORTCODE` (default 600992) |
| MoMo disbursement | `MOMO_DISBURSEMENT_KEY`, optionally `MOMO_PAYEE` |
| MoMo failed status | `MOMO_PAYERS=46733123450,<another sandbox number>`: one request is made per number, and the `SUCCESSFUL` and `FAILED` outcomes are each recorded |

Each step runs on its own, so a missing variable only skips that step. Recorded `access_token` and `apiKey` values are replaced with `REDACTED`. After recording, run `npm test` and fix whatever differs. Recorded fixtures keep the `exact`, `optional` and `types` hints from the doc fixture, so edit those by hand if the real API turns out to omit a field sometimes. The recorder refuses a local `DARAJA_BASE` or `MOMO_BASE` unless `RECORD_OUT` points at a scratch folder, so output from a local server can't be saved as sandbox fixtures.

### Known differences from the real APIs

- By default chapaa accepts any bearer token, any OAuth credentials and any MoMo subscription key; set `CHAPAA_STRICT_AUTH=1` for [strict auth](#strict-auth). The real sandboxes reject them: Daraja answers an invalid token with `404 / 404.001.03` ("Invalid Access Token"), bad OAuth credentials with an empty `400`, and MoMo answers a missing or invalid subscription key with `401` and a `{statusCode, message}` body. chapaa only reproduces the missing-header case (`404.001.04` for Daraja).
- Daraja rejects re-registering C2B URLs that are already registered (`500.003.1001`); chapaa lets you register again.
- MoMo requires the callback URL host to be a hostname matching the API user's `providerCallbackHost` (not an IP; `INVALID_CALLBACK_URL_HOST` otherwise). chapaa accepts any URL, so a callback to `127.0.0.1` works locally but would be rejected by the real sandbox.
- MoMo documents that a callback is sent once, with no retry, which is why retries are off by default. The sandbox sends the callback as a `POST` with the status body minus `payerMessage`, and chapaa now does the same.
- The sandbox gave `INTERNAL_PROCESSING_ERROR` as the failure reason for its failing test number, `46733123450`. The reasons chapaa uses for its own scenarios (`APPROVAL_REJECTED`, `NOT_ENOUGH_FUNDS`, `EXPIRED`) are not confirmed: the failure-reason table I could read lists `NOT_ENOUGH_FUNDS` but not the other two.
- `GET /collection/v1_0/account/balance` returned HTTP 404 (`RESOURCE_NOT_FOUND`) on the sandbox for a freshly created API user, and later HTTP 500 (`INTERNAL_PROCESSING_ERROR`), so the MoMo balance fixture is still from memory.
- The sandbox treated `46733123450` as a failing number and an ordinary number (`46733123499`) as a successful one. A successful payment's status body has `financialTransactionId` and its callback matches chapaa's, so that flow is confirmed.
- MoMo Disbursements are not recorded: no Disbursement subscription was available.
- Daraja's documented samples disagree with their own parameter tables on string versus number for `ResponseCode`, `ResultCode` and `expires_in`. chapaa follows the samples, and the OAuth contract accepts either type for `expires_in`.
- Daraja `Password`, `SecurityCredential` and MoMo credentials and subscription keys are accepted without checking.

## Adding a provider

Implement a `ProviderPlugin` (`src/providers/types.ts`): a Fastify plugin that uses the shared `Store` and `CallbackDispatcher`. See `src/providers/daraja/index.ts`.

## Not affiliated

Not affiliated with or endorsed by Safaricom, MTN or any provider. Product names are used only to describe API compatibility.

## License

MIT
