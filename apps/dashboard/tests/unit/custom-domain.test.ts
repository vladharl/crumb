import { afterEach, describe, expect, it, vi } from "vitest";
import { domainAction, isAppHost, publicPageUrl } from "@/lib/custom-domain-edge";

vi.mock("node:dns", () => ({ promises: { resolveTxt: vi.fn() } }));
import { promises as dns } from "node:dns";
import { normalizeDomain, recordsFor, txtMatches } from "@/lib/custom-domain";

const route = { slug: "acme", home: "/ideas" };

describe("custom domain routing", () => {
  it("opens the home page at /", () => {
    expect(domainAction("/", "GET", route)).toEqual({ kind: "rewrite", path: "/acme/ideas" });
    expect(domainAction("/", "GET", { slug: "acme", home: null })).toEqual({ kind: "not_found" });
  });
  it("maps public pages under the slug", () => {
    expect(domainAction("/roadmap", "GET", route)).toEqual({ kind: "rewrite", path: "/acme/roadmap" });
    expect(domainAction("/ideas/FB-1", "POST", route)).toEqual({ kind: "rewrite", path: "/acme/ideas/FB-1" });
  });
  it("sends dashboard routes to a 404 under the slug", () => {
    expect(domainAction("/settings", "GET", route)).toEqual({ kind: "rewrite", path: "/acme/settings" });
  });
  it("redirects old /<slug> links to the short form, GET only", () => {
    expect(domainAction("/acme/changelog", "GET", route)).toEqual({ kind: "redirect", path: "/changelog" });
    expect(domainAction("/acme", "GET", route)).toEqual({ kind: "redirect", path: "/" });
    expect(domainAction("/acme/ideas", "POST", route)).toEqual({ kind: "rewrite", path: "/acme/ideas" });
    expect(domainAction("/acmex/ideas", "GET", route)).toEqual({ kind: "rewrite", path: "/acme/acmex/ideas" });
  });
  it("passes assets and the API", () => {
    for (const p of ["/_next/static/x.js", "/api/v1/x", "/icon.svg", "/fonts/a.woff2"]) expect(domainAction(p, "GET", route)).toEqual({ kind: "pass" });
  });
  it("knows the app's own hosts", () => {
    expect(isAppHost("crumb-app.example.net", "https://crumb-app.example.net")).toBe(true);
    expect(isAppHost("localhost:3000", undefined)).toBe(true);
    expect(isAppHost("10.0.0.4", undefined)).toBe(true);
    expect(isAppHost("feedback.acme.com", "https://crumb-app.example.net")).toBe(false);
  });
});

describe("custom domain links", () => {
  it("uses the domain only once it is live", () => {
    expect(publicPageUrl({ slug: "acme", customDomain: "f.acme.com", customDomainStatus: "active" }, "https://app.x", "/roadmap")).toBe("https://f.acme.com/roadmap");
    expect(publicPageUrl({ slug: "acme", customDomain: "f.acme.com", customDomainStatus: "pending" }, "https://app.x", "/roadmap")).toBe("https://app.x/acme/roadmap");
  });
});

describe("custom domain names and DNS", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.mocked(dns.resolveTxt).mockReset(); });

  it("normalizes what an admin types", () => {
    vi.stubEnv("CRUMB_APP_URL", "https://crumb-app.example.net");
    expect(normalizeDomain(" https://Feedback.Acme.com/ideas?x=1 ")).toBe("feedback.acme.com");
    expect(normalizeDomain("feedback.acme.com.:443")).toBe("feedback.acme.com");
    for (const bad of ["acme", "1.2.3.4", "-x.acme.com", "a_b.acme.com", "localhost", "crumb-app.example.net", "x.crumb-app.example.net", ""]) {
      expect(normalizeDomain(bad), bad).toBeNull();
    }
  });

  it("matches the TXT record, split or not", async () => {
    vi.mocked(dns.resolveTxt).mockResolvedValueOnce([["other"], ["crumb-verify=", "abc"]]);
    expect(await txtMatches("f.acme.com", "abc")).toBe(true);
    expect(dns.resolveTxt).toHaveBeenCalledWith("_crumb.f.acme.com");
    vi.mocked(dns.resolveTxt).mockResolvedValueOnce([["crumb-verify=nope"]]);
    expect(await txtMatches("f.acme.com", "abc")).toBe(false);
    vi.mocked(dns.resolveTxt).mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ENOTFOUND" }));
    expect(await txtMatches("f.acme.com", "abc")).toBe(false);
  });

  it("lists the CNAME and TXT records", () => {
    vi.stubEnv("CRUMB_CUSTOM_DOMAIN_TARGET", "domains.example.net");
    const recs = recordsFor("f.acme.com", "abc", null);
    expect(recs.map(r => [r.type, r.name, r.value])).toEqual([
      ["CNAME", "f.acme.com", "domains.example.net"],
      ["TXT", "_crumb.f.acme.com", "crumb-verify=abc"],
    ]);
  });
});
