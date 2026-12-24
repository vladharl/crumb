import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";

// The limits in front of the server (server-guard.cjs).

const MB = 1024 * 1024;
let port = 0;
let handled = 0;
const realFetch = globalThis.fetch;
const realEmit = http.Server.prototype.emit;
const server = http.createServer((req, res) => {
  handled++;
  let n = 0;
  req.on("data", (c: Buffer) => { n += c.length; });
  req.on("end", () => res.end(String(n)));
});

beforeAll(async () => {
  createRequire(import.meta.url)("../../server-guard.cjs");
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  http.Server.prototype.emit = realEmit;
  globalThis.fetch = realFetch;
  server.close();
});

// Sends `size` bytes; chunked unless `length` states one. Null: cut off.
function send(path: string, size: number, length?: number): Promise<{ status: number; body: string } | null> {
  return new Promise((resolve) => {
    const req = http.request({ port, path, method: "POST", headers: length === undefined ? {} : { "content-length": length } }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; }).on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", () => resolve(null));
    const piece = Buffer.alloc(MB);
    let left = size;
    const next = () => {
      if (left <= 0 || req.destroyed) { req.end(); return; }
      const c = piece.subarray(0, Math.min(MB, left));
      left -= c.length;
      req.write(c, () => setImmediate(next));
    };
    next();
  });
}

describe("server-guard", () => {
  it("lets a 10 MB file through, with and without a stated length", async () => {
    expect(await send("/api/v1/uploads", 10 * MB, 10 * MB)).toEqual({ status: 200, body: String(10 * MB) });
    expect(await send("/api/v1/uploads", 10 * MB)).toEqual({ status: 200, body: String(10 * MB) });
  });

  it("refuses a larger stated length before any handler runs", async () => {
    const before = handled;
    expect(await send("/login", 0, 90 * MB)).toEqual({ status: 413, body: '{"error":"body_too_large"}' });
    expect(handled).toBe(before);
  });

  it("cuts off a chunked body that grows past the limit", async () => {
    expect(await send("/login", 14 * MB)).toBeNull();
  });

  it("allows a 20 MB signals file and nothing longer named like it", async () => {
    expect((await send("/api/v1/signals?x=1", 20 * MB, 20 * MB))?.status).toBe(200);
    expect((await send("/api/v1/signalsx", 0, 20 * MB))?.status).toBe(413);
  });

  it("closes a WebSocket upgrade", async () => {
    let upgraded = false;
    server.on("upgrade", (_req, socket) => { upgraded = true; socket.destroy(); });
    await new Promise<void>((resolve) => {
      const req = http.get({ port, path: "/", headers: { connection: "Upgrade", upgrade: "websocket" } }, () => resolve());
      req.on("error", () => resolve());
    });
    expect(upgraded).toBe(false);
  });

  it("gives the room back, so many large bodies in a row all pass", async () => {
    for (let i = 0; i < 12; i++) expect((await send("/a", 10 * MB, 10 * MB))?.status).toBe(200);
  });
});
