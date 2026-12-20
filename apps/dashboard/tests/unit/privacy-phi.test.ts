import { describe, expect, it } from "vitest";
import { findPhi, redactPhi, redactTerms } from "@/lib/privacy/phi";
import { redactText } from "@/lib/privacy/redact";

const r = (t: string) => redactPhi(t).text;

// lib/privacy/phi: the 18 Safe Harbor identifiers, and ordinary product
// feedback that must stay readable.
describe("redactPhi", () => {
  it("removes labeled and titled names, Last, First too", () => {
    expect(r("Patient: Maria Gonzalez called about labs")).toBe("Patient: [name removed] called about labs");
    expect(r("pt GONZALEZ, MARIA had a reaction")).toBe("pt [name removed] had a reaction");
    expect(r("Seen by Dr. Alan Smith today")).toBe("Seen by Dr. [name removed] today");
    expect(r("My name is Jo Park.")).toBe("My name is [name removed].");
  });

  it("removes a common first name followed by a capitalised word", () => {
    expect(r("Chart for Linda Hughes wont load")).toBe("Chart for [name removed] wont load");
  });

  it("keeps feedback words that look like names", () => {
    const t = "Will Smart filters ship in May? The page loads in 500 ms Then freezes.";
    expect(r(t)).toBe(t.replace("May?", "May?"));
    expect(findPhi(t).filter(s => s.kind === "name")).toEqual([]);
  });

  it("removes dates of every common form and ages over 89", () => {
    expect(r("DOB 03/14/1957")).toBe("DOB [date removed]");
    expect(r("admitted March 14, 2026 and 2026-03-20")).toBe("admitted [date removed] and [date removed]");
    expect(r("she is 92 years old")).toBe("she is [age removed] old");
    expect(r("she is 45 years old")).toBe("she is 45 years old");
  });

  it("removes addresses, PO boxes and ZIP codes", () => {
    expect(r("lives at 42 North Elm Street, Apt 4B")).toBe("lives at [address removed]");
    expect(r("send to PO Box 1182")).toBe("send to [address removed]");
    expect(r("Boston, MA 02118")).toBe("Boston, MA [ZIP removed]");
    expect(r("I clicked 3 times on the way")).toBe("I clicked 3 times on the way");
  });

  it("removes record, plan, license and device numbers after their label", () => {
    expect(r("MRN: 00482913")).toBe("MRN: [record number removed]");
    expect(r("Member ID W123456789")).toBe("Member ID [record number removed]");
    expect(r("serial number SN-88213-X")).toBe("serial number [record number removed]");
    expect(r("license keys are broken")).toBe("license keys are broken");
  });

  it("removes contact details, network ids and long numbers", () => {
    expect(r("call (415) 555-0132, fax 415-555-0199")).toBe("call [phone removed], fax [phone removed]");
    expect(r("mail jo@clinic.org")).toBe("mail [email removed]");
    expect(r("ssn 123 45 6789")).toBe("ssn [SSN removed]");
    expect(r("see https://portal.clinic.org/p/88 from 10.2.3.4")).toBe("see [URL removed] from [IP removed]");
    expect(r("VIN 1HGCM82633A004352")).toBe("VIN [vehicle ID removed]");
    expect(r("ref 88213371")).toBe("ref [ID removed]");
  });

  it("leaves ordinary feedback alone", () => {
    const t = "Exporting the labs tab to CSV takes 30 seconds on version 4.2. Please add a filter by clinic.";
    expect(r(t)).toBe(t);
  });

  it("runs as the phi redaction kind", () => {
    const out = redactText("Patient: Maria Gonzalez, card 4242 4242 4242 4242", ["card", "phi"]);
    expect(out.text).toBe("Patient: [name removed], card [card number removed]");
    expect(out.kinds).toContain("phi");
  });
});

describe("redactTerms", () => {
  it("removes whole-word terms a reviewer typed, ignoring case", () => {
    expect(redactTerms("Zebulon said zebulon's chart", ["Zebulon"]).text).toBe("[PHI removed] said [PHI removed]'s chart");
    expect(redactTerms("abc", ["a"]).count).toBe(0);
  });
});
