import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/tier", () => ({ isCloud: () => true, isSelfHost: () => false }));
vi.mock("@/lib/stripe", () => ({ isActiveStatus: (s: string | null) => s === "active" || s === "trialing" }));

const { cleanSignupSource, poweredByUrl, showPoweredBy, signupSource } = await import("@/lib/growth");

describe("signupSource", () => {
  it("keeps ref and utm keys in a fixed order", () => {
    expect(signupSource({ utm_medium: "widget", ref: "acme", utm_source: "badge", other: "x" }))
      .toBe("ref=acme;utm_source=badge;utm_medium=widget");
  });
  it("falls back to the referer host", () => {
    expect(signupSource({}, "https://news.ycombinator.com/item?id=1")).toBe("referer=news.ycombinator.com");
  });
  it("strips anything outside the safe alphabet", () => {
    expect(signupSource({ ref: "<script>alert(1)</script>" })).toBe("ref=scriptalert1script");
  });
  it("is null when nothing is known", () => {
    expect(signupSource({}, null)).toBeNull();
    expect(signupSource({}, "not a url")).toBeNull();
  });
});

describe("cleanSignupSource", () => {
  it("drops unknown keys and bad values", () => {
    expect(cleanSignupSource("ref=acme;evil=1;utm_source=b<a>d")).toBe("ref=acme;utm_source=bad");
    expect(cleanSignupSource(42)).toBeNull();
  });
});

describe("powered by", () => {
  it("shows on free Cloud workspaces only", () => {
    expect(showPoweredBy({ planId: "free", subscriptionStatus: null, trialEndsAt: null })).toBe(true);
    expect(showPoweredBy({ planId: "team", subscriptionStatus: "active", trialEndsAt: null })).toBe(false);
    expect(showPoweredBy({ planId: "team", subscriptionStatus: "canceled", trialEndsAt: null })).toBe(true);
  });
  it("tags the link with the workspace and surface", () => {
    expect(poweredByUrl("acme", "roadmap"))
      .toBe("https://crumb.localhostlabs.net/?ref=acme&utm_source=badge&utm_medium=roadmap");
  });
});
