import { describe, expect, it } from "vitest";
import { embedUrl, safeColor, talkLang } from "../../../widget/src/talk";

describe("talk.js helpers", () => {
  it("picks the first language it speaks", () => {
    expect(talkLang(["es-MX", "en-US"])).toBe("es");
    expect(talkLang(["de-DE", "pt-BR"])).toBe("pt");
    expect(talkLang(["ja"])).toBe("en");
    expect(talkLang([])).toBe("en");
  });

  it("only takes hex or rgb colours", () => {
    expect(safeColor("#1f6feb")).toBe("#1f6feb");
    expect(safeColor(" rgb(10, 20, 30) ")).toBe("rgb(10, 20, 30)");
    expect(safeColor("red; } .btn { display:none")).toBeNull();
    expect(safeColor("url(https://x)")).toBeNull();
    expect(safeColor(undefined)).toBeNull();
  });

  it("builds the framed chat URL", () => {
    expect(embedUrl("https://crumb.example/", "south beam")).toBe("https://crumb.example/south%20beam/talk/embed");
  });
});
