import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

vi.mock("server-only", () => ({}));

describe("PKCE from signed state", () => {
  it("derives a stable RFC 7636 verifier and S256 challenge", async () => {
    process.env.CRUMB_OAUTH_STATE_SECRET = "test-secret";
    const { pkceVerifier, pkceChallenge, signState } = await import("@/lib/integrations/state");
    const state = signState("salesforce", "ws_1");
    const v = pkceVerifier(state);
    expect(v).toBe(pkceVerifier(state));
    expect(v).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(pkceChallenge(v)).toBe(createHash("sha256").update(v).digest("base64url"));
    expect(pkceVerifier(signState("salesforce", "ws_1"))).not.toBe(v);
  });
});
