// For Daraja client libraries that hard-code sandbox.safaricom.co.ke and have no base-URL option.
// Preload this file and every request to the Safaricom hosts goes to a local jaribio over plain http:
//
//   npx jaribio                                            (in one terminal, listens on 8080)
//   REDIRECT_PORT=8080 node -r ./redirect-sandbox-to-jaribio.cjs your-app.js
//
// It patches https.request and fetch. Libraries that use another HTTP stack may need a different hook.
// Set REDIRECT_QUIET=1 to hide the log lines. This is for tests only: never preload it in production.
const http = require("node:http");
const https = require("node:https");

const PORT = Number(process.env.REDIRECT_PORT);
const HOSTS = new Set(["sandbox.safaricom.co.ke", "api.safaricom.co.ke"]);
const log = (msg) => process.env.REDIRECT_QUIET || console.log(`  [redirect] ${msg}`);

const realHttpsRequest = https.request;
const realHttpRequest = http.request;

function normalise(args) {
  let [first, second, third] = args;
  let options = {};
  let cb;
  if (typeof first === "string" || first instanceof URL) {
    const u = new URL(first);
    options = { protocol: u.protocol, hostname: u.hostname, port: u.port, path: u.pathname + u.search };
    if (typeof second === "function") cb = second;
    else {
      Object.assign(options, second);
      cb = third;
    }
  } else {
    Object.assign(options, first);
    cb = second;
  }
  return { options, cb };
}

function patched(original) {
  return function (...args) {
    const { options, cb } = normalise(args);
    const host = options.hostname || (options.host || "").split(":")[0];
    if (!HOSTS.has(host)) return original.apply(this, args);
    log(`${options.method || "GET"} ${host}${options.path}`);
    const { agent, host: _h, servername, ...rest } = options;
    return realHttpRequest({ ...rest, protocol: "http:", hostname: "127.0.0.1", port: PORT, headers: { ...rest.headers, host: `127.0.0.1:${PORT}` } }, cb);
  };
}

https.request = patched(realHttpsRequest);
https.get = (...args) => {
  const req = https.request(...args);
  req.end();
  return req;
};

if (typeof globalThis.fetch === "function") {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(raw);
    if (!HOSTS.has(u.hostname)) return realFetch(input, init);
    log(`${(init && init.method) || "GET"} ${u.hostname}${u.pathname}${u.search}`);
    const target = `http://127.0.0.1:${PORT}${u.pathname}${u.search}`;
    return realFetch(typeof input === "object" && !(input instanceof URL) ? new Request(target, input) : target, init);
  };
}
