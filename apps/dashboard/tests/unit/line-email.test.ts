import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isAutoMail, lineEmailBody, lineEmailText } from "@/lib/line/email-parse";
import { buildInboxAddress, buildLineAddress, parseLineAddress, verifyInboxToken, verifyLineToken } from "@/lib/inbound-address";

describe("Crumb Line by email", () => {
  it("skips mail no person wrote", () => {
    expect(isAutoMail({ from: "noreply@shop.com" })).toBe(true);
    expect(isAutoMail({ from: "MAILER-DAEMON@mx.example.com" })).toBe(true);
    expect(isAutoMail({ from: "ana@taxi.com", headers: { "Auto-Submitted": "auto-replied" } })).toBe(true);
    expect(isAutoMail({ from: "ana@taxi.com", headers: { "auto-submitted": "no" } })).toBe(false);
    expect(isAutoMail({ from: "ana@taxi.com", headers: { Precedence: "bulk" } })).toBe(true);
    expect(isAutoMail({ from: "ana@taxi.com", subject: "Out of Office: back Monday" })).toBe(true);
    expect(isAutoMail({ from: "ana@taxi.com", subject: "Respuesta automática" })).toBe(true);
    expect(isAutoMail({ from: "ana@taxi.com", subject: "The app charged me twice" })).toBe(false);
  });

  it("reads the subject and the body as one message", () => {
    expect(lineEmailText("App charged me twice", "It happened last night.")).toBe("App charged me twice\n\nIt happened last night.");
    expect(lineEmailText("Re: App charged me twice", "")).toBe("App charged me twice");
    expect(lineEmailText("RE: Fwd: ", "only the body")).toBe("only the body");
    expect(lineEmailText("Refund", "Refund please, ride 42")).toBe("Refund please, ride 42");
    expect(lineEmailText(null, "  ")).toBe("");
  });

  it("puts the disclosure first", () => {
    expect(lineEmailBody(["Thanks, I filed it."], "I'm Acme's automated assistant.")).toBe("I'm Acme's automated assistant.\n\nThanks, I filed it.");
    expect(lineEmailBody(["One.", " ", "Two."], null)).toBe("One.\n\nTwo.");
  });

  describe("addresses", () => {
    const before = process.env.CRUMB_INBOUND_SECRET;
    beforeEach(() => { process.env.CRUMB_INBOUND_SECRET = "test-secret"; });
    afterEach(() => { process.env.CRUMB_INBOUND_SECRET = before; });

    it("round-trips and can't be swapped with the inbox address", () => {
      const addr = buildLineAddress("Fleetway", "in.crumb.test");
      const p = parseLineAddress(`"Fleetway" <${addr}>`)!;
      expect(p.slug).toBe("fleetway");
      expect(verifyLineToken(p.slug, p.token)).toBe(true);
      expect(verifyInboxToken(p.slug, p.token)).toBe(false);
      const inbox = buildInboxAddress("fleetway", "in.crumb.test");
      expect(parseLineAddress(inbox)).toBeNull();
      expect(verifyLineToken("other", p.token)).toBe(false);
    });

    it("fails closed without the secret", () => {
      const p = parseLineAddress(buildLineAddress("fleetway", "in.crumb.test"))!;
      process.env.CRUMB_INBOUND_SECRET = "";
      expect(verifyLineToken(p.slug, p.token)).toBe(false);
    });
  });
});
