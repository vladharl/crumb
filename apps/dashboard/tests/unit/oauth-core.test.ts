import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseScopeParam, pkceMatches, redirectAllowed, redirectWith, validRedirectUri } from "@/lib/oauth-core";

describe("OAuth core", () => {
  it("reads the scope parameter, defaulting to read", () => {
    expect(parseScopeParam("write read")).toEqual(["read", "write"]);
    expect(parseScopeParam("")).toEqual(["read"]);
    expect(parseScopeParam("bogus")).toEqual(["read"]);
  });

  it("allows https redirect URLs and http only on localhost", () => {
    expect(validRedirectUri("https://app.example.com/cb")).toBe(true);
    expect(validRedirectUri("http://localhost:9999/cb")).toBe(true);
    expect(validRedirectUri("http://evil.example.com/cb")).toBe(false);
    expect(validRedirectUri("https://app.example.com/cb#x")).toBe(false);
    expect(validRedirectUri("javascript:alert(1)")).toBe(false);
  });

  it("matches redirect URLs exactly", () => {
    expect(redirectAllowed(["https://a.com/cb"], "https://a.com/cb")).toBe(true);
    expect(redirectAllowed(["https://a.com/cb"], "https://a.com/cb/../x")).toBe(false);
    expect(redirectAllowed(["https://a.com/cb"], "https://a.com/cb?x=1")).toBe(false);
  });

  it("checks PKCE S256", () => {
    const v = "a".repeat(43);
    const c = createHash("sha256").update(v).digest("base64url");
    expect(pkceMatches(v, c)).toBe(true);
    expect(pkceMatches("b".repeat(43), c)).toBe(false);
    expect(pkceMatches("short", c)).toBe(false);
  });

  it("adds the code and state to the redirect", () => {
    expect(redirectWith("https://a.com/cb?x=1", { code: "c1", state: "s", error: null })).toBe("https://a.com/cb?x=1&code=c1&state=s");
  });
});
