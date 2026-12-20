import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { phiWords, scanFile, scannable } from "@/lib/privacy/ocr";

// lib/privacy/ocr: screenshots get black boxes over PHI, text files are
// redacted, and files that can't be read are held.
describe("phiWords", () => {
  it("marks the OCR words inside a PHI span", () => {
    const ws = ["Patient:", "Maria", "Gonzalez", "MRN:", "00482913", "labs", "tab"].map(text => ({ text }));
    expect(phiWords(ws).hit).toEqual([false, true, true, false, true, false, false]);
  });
});

describe("scanFile", () => {
  it("covers PHI in a PNG screenshot and leaves the rest", async () => {
    const bytes = readFileSync(join(__dirname, "fixtures/phi-chart.png"));
    const r = await scanFile(bytes, "image/png");
    expect(r.action).toBe("redacted");
    if (r.action !== "redacted") return;
    expect(r.kinds).toEqual(expect.arrayContaining(["name", "record", "date", "phone"]));
    // The name "Maria" sits at about x 130..198, y 25..45 in the fixture: black now.
    const png = PNG.sync.read(r.bytes);
    const px = (x: number, y: number) => png.data[(y * png.width + x) * 4];
    expect(px(160, 35)).toBe(0);
    // "Chart view crashes" (row 3) stays readable: a white pixel between words.
    expect(px(15, 150)).toBe(255);
  }, 60_000);

  it("redacts text files and holds what it can't read", async () => {
    const t = await scanFile(Buffer.from("DOB 03/14/1957"), "text/plain");
    expect(t.action === "redacted" && t.bytes.toString()).toBe("DOB [date removed]");
    expect((await scanFile(Buffer.from("%PDF-1.7"), "application/pdf")).action).toBe("hold");
    expect(scannable("image/webp")).toBe(null);
  });
});
