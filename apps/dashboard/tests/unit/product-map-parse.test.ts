import { describe, expect, it } from "vitest";
import { parseMapText } from "@/lib/product-map-parse";

const names = (r: ReturnType<typeof parseMapText>) => r.themes.map((t) => [t.name, t.areas.map((a) => a.name)]);

describe("parseMapText", () => {
  it("reads a Mermaid mindmap and drops the product root", () => {
    const r = parseMapText("```mermaid\nmindmap\n  root((Acme))\n    Billing\n      Invoices\n      Plans[Plans and pricing]\n    Reporting\n      Dashboards\n```");
    expect(r.format).toBe("mindmap");
    expect(names(r)).toEqual([["Billing", ["Invoices", "Plans and pricing"]], ["Reporting", ["Dashboards"]]]);
    expect(r.warnings).toEqual([]);
  });

  it("keeps sub-areas as a third level", () => {
    const r = parseMapText("mindmap\n  Acme\n    Billing\n      Invoices\n        PDF export\n        Tax lines");
    expect(names(r)).toEqual([["Billing", ["Invoices"]]]);
    expect(r.themes[0]!.areas[0]!.subs?.map((x) => x.name)).toEqual(["PDF export", "Tax lines"]);
    expect(r.warnings).toEqual([]);
  });

  it("keeps three levels and says what it left out", () => {
    const r = parseMapText("# Billing\n- Invoices\n  - PDF export\n    - Fonts\n    - Margins\n# Reporting\n- Dashboards\n");
    expect(r.themes[0]!.areas[0]!.subs?.map((x) => x.name)).toEqual(["PDF export"]);
    expect(r.warnings[0]).toMatch(/^2 items below the sub-area level/);
  });

  it("reads a flowchart with labels, chains and edge text", () => {
    const r = parseMapText("flowchart TD\n  A[Acme] --> B[Billing]\n  A --> C(Reporting)\n  B -->|owns| D[Invoices]\n  C -- has --> E[Dashboards] --> F[Widgets]");
    expect(r.format).toBe("flowchart");
    expect(names(r)).toEqual([["Billing", ["Invoices"]], ["Reporting", ["Dashboards"]]]);
  });

  it("reads a Markdown outline with headings and bullets", () => {
    const r = parseMapText("# Billing\n- Invoices\n- Plans\n\n# Reporting\n* Dashboards\n");
    expect(r.format).toBe("outline");
    expect(names(r)).toEqual([["Billing", ["Invoices", "Plans"]], ["Reporting", ["Dashboards"]]]);
  });

  it("reads an indented list", () => {
    const r = parseMapText("Billing\n  Invoices\nReporting\n  Dashboards\n  Exports");
    expect(names(r)).toEqual([["Billing", ["Invoices"]], ["Reporting", ["Dashboards", "Exports"]]]);
  });

  it("reads JSON with evidence", () => {
    const r = parseMapText(JSON.stringify({ themes: [{ name: "Billing", areas: [{ name: "Invoices", evidence: ["src/invoices/"] }] }] }));
    expect(r.format).toBe("json");
    expect(r.themes[0]!.areas[0]).toEqual({ name: "Invoices", evidence: ["src/invoices/"] });
  });

  it("merges duplicate themes and areas", () => {
    const r = parseMapText("- Billing\n  - Invoices\n- billing\n  - Invoices\n  - Plans");
    expect(names(r)).toEqual([["Billing", ["Invoices", "Plans"]]]);
  });

  it("explains an empty or unreadable paste", () => {
    expect(parseMapText("   ").format).toBe("empty");
    expect(parseMapText("mindmap\n").warnings[0]).toMatch(/No themes found/);
  });
});

import { condenseTree } from "@/lib/product-map-repo";

describe("condenseTree", () => {
  it("keeps product folders and surfaces, drops tooling and tests", () => {
    const r = condenseTree([
      "app/(app)/inbox/page.tsx", "app/(app)/inbox/InboxTable.tsx", "app/api/v1/items/route.ts",
      "node_modules/react/index.js", "tests/unit/a.test.ts", "packages/db/drizzle/0001.sql",
      "lib/billing/invoice.ts", "lib/billing/plans.ts", "public/images/logo.png", "pnpm-lock.yaml",
    ]);
    expect(r.listing).toContain("app/(app)/inbox/ (2)");
    expect(r.listing).toContain("lib/billing/ (2)");
    expect(r.listing).toContain("app/api/v1/items/route.ts");
    expect(r.listing).not.toMatch(/node_modules|tests\/|drizzle|logo\.png|pnpm-lock/);
    expect(r.kept).toBe(5);
  });

  it("stays under the size cap", () => {
    const many = Array.from({ length: 5000 }, (_, i) => `src/feature${i}/pages/page.tsx`);
    expect(condenseTree(many, 2000).listing.length).toBeLessThanOrEqual(2000);
  });
});
