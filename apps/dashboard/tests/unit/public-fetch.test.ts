import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ipIsPrivate, isDeliverableUrl, publicFetch, readTextUpTo } from "@/lib/public-fetch";

// The first lookup says "public" for every name. The connection's own lookup
// is the real one, so localhost is a name that changed in between.
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));

let server: Server, port = 0, hits = 0;
beforeAll(async () => {
  server = createServer((_req, res) => { hits++; res.end("x".repeat(5000)); });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterEach(() => { vi.unstubAllEnvs(); hits = 0; });
afterAll(() => { server.closeAllConnections(); server.close(); });

describe("publicFetch", () => {
  it("knows private, local and reserved addresses in every notation", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "198.18.0.1", "0.0.0.0", "255.255.255.255",
      "::1", "::", "::ffff:10.0.0.1", "::ffff:7f00:1", "fe80::1", "febf::1", "fd00::1", "64:ff9b::a00:1", "2002:7f00:1::", "nonsense"]) expect(ipIsPrivate(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "172.32.0.1", "8.8.8.8", "2606:4700::1111", "::ffff:8.8.8.8"]) expect(ipIsPrivate(ip), ip).toBe(false);
  });

  it("on Cloud refuses a private address, also in brackets", async () => {
    vi.stubEnv("CRUMB_TIER", "cloud");
    expect(await isDeliverableUrl("http://[::1]:3000/")).toBe(false);
    expect(await isDeliverableUrl("ftp://example.com/")).toBe(false);
    await expect(publicFetch(`http://127.0.0.1:${port}/`)).rejects.toThrow("blocked_address");
    expect(hits).toBe(0);
  });

  it("on Cloud checks the address again when it connects", async () => {
    vi.stubEnv("CRUMB_TIER", "cloud");
    expect(await isDeliverableUrl(`http://localhost:${port}/`)).toBe(true);
    const err = await publicFetch(`http://localhost:${port}/`).catch((e: Error) => e);
    expect(((err as Error).cause as Error).message).toBe("blocked_address");
    expect(hits).toBe(0);
  });

  it("on self-host reaches the admin's own services, and stops reading at the limit", async () => {
    vi.stubEnv("CRUMB_TIER", "self_host");
    expect(await readTextUpTo(await publicFetch(`http://localhost:${port}/`), 1200)).toHaveLength(1200);
  });
});
