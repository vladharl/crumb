// Loaded before the server starts (Dockerfile: node -r ./server-guard.cjs).
// Next keeps a copy of a whole request body in memory before any route or
// sign-in check runs, on every address, so the size limits have to sit in
// front of it. Calls to other services get a time limit here too, for the ones
// that don't set their own.
"use strict";
const http = require("node:http");

const MB = 1024 * 1024;
// The largest file is 10 MB (lib/attachments/store.ts), plus the form around it.
const MAX_BODY = 11 * MB;
// Signals take files of up to 20 MB (app/api/v1/signals/route.ts).
const MAX_SIGNALS_BODY = 21 * MB;
// All bodies being received or handled at the same moment.
const MAX_TOTAL = 96 * MB;
// A small request still gets in while large ones fill the total.
const SMALL = 1 * MB;
const FETCH_TIMEOUT_MS = 60_000;

let total = 0;

const maxFor = (url) => (/^\/api\/v1\/signals(?:[/?]|$)/.test(url ?? "") ? MAX_SIGNALS_BODY : MAX_BODY);

function refuse(req, res, status, error) {
  res.writeHead(status, {
    "content-type": "application/json", "access-control-allow-origin": "*", connection: "close",
    ...(status === 503 ? { "retry-after": "10" } : {}),
  });
  res.end(JSON.stringify({ error }), () => req.destroy());
}

// Counts the body as it arrives: a chunked request states no length.
function count(req, res, max) {
  let got = 0;
  const push = req.push;
  req.push = function (chunk, encoding) {
    if (chunk) {
      got += chunk.length;
      total += chunk.length;
      if (got > max || (total > MAX_TOTAL && got > SMALL)) {
        req.destroy();
        return false;
      }
    }
    return push.call(this, chunk, encoding);
  };
  res.once("close", () => { total -= got; got = 0; });
}

const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (event, req, res, ...rest) {
  // The app has no WebSockets, and Next would pass an upgrade on.
  if (event === "upgrade") { res.destroy(); return true; }
  if (event === "request") {
    const max = maxFor(req.url);
    const length = Number(req.headers["content-length"] ?? 0);
    if (length > max) { refuse(req, res, 413, "body_too_large"); return true; }
    if (length > SMALL && total + length > MAX_TOTAL) { refuse(req, res, 503, "busy"); return true; }
    if (length > 0 || req.headers["transfer-encoding"]) count(req, res, max);
  }
  return emit.call(this, event, req, res, ...rest);
};

const realFetch = globalThis.fetch;
globalThis.fetch = function fetch(input, init) {
  if (init?.signal || input instanceof Request) return realFetch(input, init);
  return realFetch(input, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
};
