import { describe, expect, it } from "vitest";
import { LOCALES, acceptLanguageTags, customerLocale, matchLocale, pickLocale } from "../../lib/i18n/locales";
import { publicDay, publicStrings } from "../../lib/i18n/public";
import { en } from "../../lib/i18n/public-en";
import { formatDate } from "../../lib/timefmt";
import {
  renderPublicFollowConfirmHtml, renderRoadmapUpdateText, renderShippedAnnouncementHtml, statusHeadline,
} from "../../lib/email/template";

// The vendor's customers read the public pages and emails in their language
// (audit #24: English, Spanish, Canadian French; plus pt, de, ja, zh).

const texts = (v: unknown): string[] =>
  typeof v === "string" ? [v]
  : typeof v === "function" ? [String((v as (...a: unknown[]) => unknown)(2, "x", "y"))]
  : v && typeof v === "object" ? Object.values(v).flatMap(texts)
  : [];

const shape = (v: unknown, path = ""): string[] =>
  v && typeof v === "object" && typeof v !== "function"
    ? Object.entries(v).flatMap(([k, x]) => [`${path}${k}`, ...shape(x, `${path}${k}.`)])
    : [];

describe("tables", () => {
  it("has every English key in every language, and nothing extra", () => {
    const want = shape(en).sort();
    for (const l of LOCALES) expect(shape(publicStrings(l)).sort(), l).toEqual(want);
  });

  it("keeps words plain: no markup or em-dashes", () => {
    for (const l of LOCALES) {
      for (const s of texts(publicStrings(l))) {
        expect(s, `${l}: ${s}`).not.toMatch(/[<>\u2014]/);
        expect(s.trim(), `${l}: empty string`).not.toBe("");
      }
    }
  });

  it("really translates: other languages differ from English on the main words", () => {
    for (const l of LOCALES.filter(x => x !== "en")) {
      const t = publicStrings(l);
      expect([t.ideasTitle, t.postIdea, t.signOut], l).not.toEqual([en.ideasTitle, en.postIdea, en.signOut]);
    }
  });

  it("Canadian French is French, with Quebec words where they differ", () => {
    const fr = publicStrings("fr"), ca = publicStrings("fr-CA");
    expect(ca.postIdea).toBe(fr.postIdea);
    expect(ca.email).not.toBe(fr.email);
    expect(ca.email.toLowerCase()).toContain("courriel");
  });

  it("falls back to English for an unknown locale", () => {
    expect(publicStrings("ko" as never)).toBe(en);
    expect(publicStrings(null)).toBe(en);
  });
});

describe("matching", () => {
  it("reads tags by exact match, then parent", () => {
    expect(matchLocale("pt-BR")).toBe("pt");
    expect(matchLocale("fr_CA")).toBe("fr-CA");
    expect(matchLocale("fr-BE")).toBe("fr");
    expect(matchLocale("zh-Hans-CN")).toBe("zh");
    expect(matchLocale("ES")).toBe("es");
    expect(matchLocale("ko")).toBeNull();
    expect(matchLocale("not a tag")).toBeNull();
    expect(matchLocale("")).toBeNull();
  });

  it("orders Accept-Language by q, and skips * and q=0", () => {
    expect(acceptLanguageTags("en;q=0.5, fr-CA, fr;q=0.9, *;q=0.1, de;q=0")).toEqual(["fr-CA", "fr", "en"]);
    expect(pickLocale(acceptLanguageTags("ko-KR,ko;q=0.9,ja;q=0.8"))).toBe("ja");
    expect(pickLocale(acceptLanguageTags("ko-KR"), "es")).toBe("es");
    expect(acceptLanguageTags(null)).toEqual([]);
  });

  it("sends a customer's email in their language, else the workspace's, else English", () => {
    expect(customerLocale("ja", "es")).toBe("ja");
    expect(customerLocale(null, "es")).toBe("es");
    expect(customerLocale("xx", "bogus")).toBe("en");
  });
});

describe("dates", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  it("keeps English as before and uses the locale's own form otherwise", () => {
    expect(publicDay("en", "2026-10-07T03:00:00Z", now)).toBe(formatDate("2026-10-07T03:00:00Z", { utc: true, now }));
    expect(publicDay("de", "2026-10-07T03:00:00Z", now)).toBe(
      new Intl.DateTimeFormat("de", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date("2026-10-07T03:00:00Z")),
    );
    expect(publicDay("ja", "2025-10-07T03:00:00Z", now)).toContain("2025");
    expect(publicDay("fr", "nope", now)).toBe("");
  });
});

describe("customer emails", () => {
  it("stay the same in English when no locale is given", () => {
    const a = renderRoadmapUpdateText({ workspaceName: "Acme", initiativeName: "SSO", change: "moved to Now" });
    const b = renderRoadmapUpdateText({ workspaceName: "Acme", initiativeName: "SSO", change: "moved to Now", locale: "en" });
    expect(a).toBe(b);
    expect(a).toContain("SSO");
    expect(statusHeadline("shipped", "SSO")).toBe(statusHeadline("shipped", "SSO", "en"));
  });

  it("speak the customer's language and mark the page with it", () => {
    const html = renderShippedAnnouncementHtml({ workspaceName: "Acme", title: "SSO", body: "", reason: "follow", locale: "es" });
    expect(html).toContain('lang="es"');
    expect(html).toContain(publicStrings("es").liveNow);
    const confirm = renderPublicFollowConfirmHtml({ workspaceName: "Acme", initiativeName: "SSO", link: "https://x.test/c", locale: "fr-CA" } as never);
    expect(confirm).toContain('lang="fr-CA"');
    expect(statusHeadline("shipped", "SSO", "ja")).toContain("：");
    expect(statusHeadline("planned", "SSO", "fr")).toMatch(/ : SSO$/);
  });

  it("escape names inside translated lines", () => {
    const html = renderShippedAnnouncementHtml({ workspaceName: "<b>Acme</b>", title: "<i>x</i>", body: "", reason: "asked", locale: "de" });
    expect(html).not.toContain("<b>Acme</b>");
    expect(html).not.toContain("<i>x</i>");
  });
});
