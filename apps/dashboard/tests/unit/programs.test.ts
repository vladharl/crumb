import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@crumb/db", () => ({ db: {}, workspaces: {} }));

const { checkOpenSource, checkStartup, parseRepo } = await import("@/lib/programs");

const gh = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("open-source check", () => {
  it("parses repo links", () => {
    expect(parseRepo("https://github.com/vladharl/crumb")).toEqual({ owner: "vladharl", repo: "crumb" });
    expect(parseRepo("github.com/a/b.git")).toEqual({ owner: "a", repo: "b" });
    expect(parseRepo("https://gitlab.com/a/b")).toBeNull();
  });
  it("accepts a public repo with an OSI license", async () => {
    const r = await checkOpenSource("https://github.com/Acme/Tool", gh({ full_name: "Acme/Tool", license: { spdx_id: "MIT" } }));
    expect(r).toEqual({ ok: true, grant: "oss:acme/tool" });
  });
  it("refuses forks, missing licenses and non-OSI licenses", async () => {
    expect((await checkOpenSource("github.com/a/b", gh({ fork: true, license: { spdx_id: "MIT" } }))).ok).toBe(false);
    expect((await checkOpenSource("github.com/a/b", gh({ license: null }))).ok).toBe(false);
    expect((await checkOpenSource("github.com/a/b", gh({ license: { spdx_id: "BUSL-1.1" } }))).ok).toBe(false);
    expect((await checkOpenSource("github.com/a/b", gh({}, 404))).ok).toBe(false);
  });
});

describe("startup check", () => {
  it("needs the terms, a work email and a matching domain", () => {
    expect(checkStartup("https://acme.io", "ann@acme.io", true)).toEqual({ ok: true, grant: "startup:acme.io" });
    expect(checkStartup("acme.io", "ann@eu.acme.io", true).ok).toBe(true);
    expect(checkStartup("acme.io", "ann@acme.io", false).ok).toBe(false);
    expect(checkStartup("acme.io", "ann@gmail.com", true).ok).toBe(false);
    expect(checkStartup("acme.io", "ann@other.io", true).ok).toBe(false);
  });
});
