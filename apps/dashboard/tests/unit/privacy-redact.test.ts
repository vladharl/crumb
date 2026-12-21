import { describe, expect, it } from "vitest";
import { ibanValid, luhnValid, redactText } from "@/lib/privacy/redact";

// lib/privacy/redact: what each kind removes, and what it must leave alone.
describe("redactText", () => {
  it("removes card numbers that pass Luhn, with spaces or dashes", () => {
    expect(redactText("card 4242 4242 4242 4242 ok", ["card"]).text).toBe("card [card number removed] ok");
    expect(redactText("4111-1111-1111-1111", ["card"]).text).toBe("[card number removed]");
    expect(redactText("4111111111111111", ["card"]).count).toBe(1);
  });

  it("keeps long numbers that fail Luhn, order ids and versions", () => {
    const t = "Order 1234567890123 failed on build 2026.12.20.1234567890123";
    expect(redactText(t, ["card"]).text).toBe(t);
    expect(luhnValid("4242424242424241")).toBe(false);
  });

  // Pads a prefix to a length and adds the check digit, so each passes Luhn.
  const make = (prefix: string, length: number) => {
    const body = prefix.padEnd(length - 1, "0");
    return [..."0123456789"].map((d) => body + d).find(luhnValid)!;
  };

  it("removes cards from every issuing network", () => {
    const cards: Array<[prefix: string, ...lengths: number[]]> = [
      ["4", 13, 16, 19], ["51", 16], ["55", 16], ["2221", 16], ["2720", 16], ["34", 15], ["37", 15],
      ["300", 14, 19], ["36", 14], ["38", 14], ["39", 14], ["3528", 16, 19], ["3589", 16], ["31", 19],
      ["6011", 16, 19], ["644", 16], ["65", 16], ["62", 16, 19], ["5018", 13, 19], ["5893", 16], ["6759", 13, 19],
      ["2200", 16, 19], ["2205", 16], ["81", 16], ["82", 16], ["508", 16], ["506099", 16, 19], ["636", 16],
      ["9792", 16], ["8600", 16], ["5614", 16], ["9860", 16], ["9704", 16, 19], ["1946", 16], ["1", 15],
    ];
    for (const [prefix, ...lengths] of cards) for (const n of lengths) {
      expect(redactText(`x ${make(prefix, n)} y`, ["card"]).text, `${prefix} at ${n}`).toBe("x [card number removed] y");
    }
  });

  it("keeps long numbers no card starts with, even when they pass Luhn", () => {
    const kept = ["1797881038301", make("1797882447", 16), make("7", 16), make("0", 14), make("9", 18), make("4", 14), make("51", 18)];
    for (const n of kept) {
      expect(luhnValid(n)).toBe(true);
      expect(redactText(`Order ${n} is late`, ["card"]).text).toBe(`Order ${n} is late`);
    }
  });

  it("removes SSNs written with dashes only", () => {
    expect(redactText("ssn 123-45-6789.", ["ssn"]).text).toBe("ssn [SSN removed].");
    expect(redactText("ref 123456789", ["ssn"]).text).toBe("ref 123456789");
  });

  it("removes valid IBANs and labeled account numbers", () => {
    expect(ibanValid("GB82 WEST 1234 5698 7654 32")).toBe(true);
    expect(redactText("pay GB82WEST12345698765432 now", ["bank"]).text).toBe("pay [bank number removed] now");
    expect(redactText("Account number: 000123456789", ["bank"]).text).toBe("Account number: [bank number removed]");
    expect(redactText("routing 021000021", ["bank"]).text).toBe("routing [bank number removed]");
    expect(redactText("GB00WEST12345698765432", ["bank"]).count).toBe(0);
  });

  it("removes emails and phone numbers only when asked", () => {
    const t = "Mail jo@acme.com or call (415) 555-0132 / +44 20 7946 0958";
    expect(redactText(t, ["card", "ssn", "bank"]).text).toBe(t);
    expect(redactText(t, ["email", "phone"]).text).toBe("Mail [email removed] or call [phone removed] / [phone removed]");
  });

  it("does nothing with no kinds, and ignores unknown kinds", () => {
    expect(redactText("4242 4242 4242 4242", []).count).toBe(0);
    expect(redactText("4242 4242 4242 4242", ["nope"]).count).toBe(0);
    expect(redactText("4242 4242 4242 4242", null).count).toBe(0);
  });

  it("leaves dates, times, prices and short numbers", () => {
    const t = "On 2026-12-20 at 14:30 we paid $1,299.00 for 3 seats, ticket #48213.";
    expect(redactText(t, ["card", "ssn", "bank", "phone"]).text).toBe(t);
  });
});
