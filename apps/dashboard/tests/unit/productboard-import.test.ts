import { describe, it, expect } from "vitest";
import { htmlToText, planImport, type PbExport } from "@/lib/import/productboard";

const base = (): PbExport => ({
  products: [{ id: "p1", name: "Mobile app" }],
  components: [
    { id: "c1", name: "Checkout", parent: { product: { id: "p1" } } },
    { id: "c2", name: "Apple Pay", parent: { component: { id: "c1" } } },
  ],
  features: [
    { id: "f1", name: "Saved cards", status: { name: "In progress" }, parent: { component: { id: "c1" } } },
    { id: "f2", name: "Card scan", status: { name: "Planned" }, parent: { feature: { id: "f1" } } },
    { id: "f3", name: "Old idea", archived: true, status: { name: "Released" } },
  ],
  companies: [{ id: "co1", name: "Southbeam" }],
  users: [{ id: "u1", email: "Ana@Southbeam.io", name: "Ana" }],
  notes: [],
});

describe("htmlToText", () => {
  it("keeps paragraphs and list items as lines", () => {
    expect(htmlToText("<p>Hi &amp; bye</p><ul><li>one</li><li>two</li></ul>")).toBe("Hi & bye\n- one\n- two");
  });
});

describe("planImport", () => {
  it("maps products to themes and nested components to their product", () => {
    const plan = planImport(base());
    expect(plan.areas).toEqual([
      { key: "p:p1", name: "Mobile app", parentKey: null },
      { key: "c:c1", name: "Checkout", parentKey: "p:p1" },
      { key: "c:c2", name: "Apple Pay", parentKey: "p:p1" },
    ]);
  });

  it("counts a subfeature note toward its parent feature", () => {
    const x = base();
    x.notes = [{ id: "n1", title: "Scan my card", company: { id: "co1" }, user: { id: "u1" }, features: [{ id: "f2" }], displayUrl: "https://acme.productboard.com/n/1" }];
    const plan = planImport(x);
    expect(plan.initiatives).toEqual([
      { featureId: "f1", name: "Saved cards", description: "", status: "in_progress", areaKey: "c:c1" },
    ]);
    expect(plan.requests[0]).toMatchObject({
      title: "Scan my card", email: "ana@southbeam.io", author: "Ana", company: "Southbeam",
      featureId: "f1", status: "progress", url: "https://acme.productboard.com/n/1",
    });
  });

  it("skips archived and empty notes and drops archived features", () => {
    const x = base();
    x.notes = [
      { id: "n1", state: "archived", title: "Gone" },
      { id: "n2", title: "  ", content: "<p></p>" },
      { id: "n3", content: "<p>Dark mode please</p><p>at night</p>", features: [{ id: "f3" }], tags: ["ui"] },
    ];
    const plan = planImport(x);
    expect(plan.skipped).toEqual({ noTitle: 1, archived: 1 });
    expect(plan.initiatives).toEqual([]);
    expect(plan.requests).toHaveLength(1);
    expect(plan.requests[0]).toMatchObject({ title: "Dark mode please", featureId: null, company: "Productboard import" });
    expect(plan.requests[0]!.body).toContain("Tags: ui");
  });

  it("gives a note without a person a stand-in contact that is never emailed", () => {
    const x = base();
    x.notes = [{ id: "n1", title: "Bulk export", company: { id: "co1" }, displayUrl: "javascript:alert(1)" }];
    const r = planImport(x).requests[0]!;
    expect(r.email).toBe("productboard+southbeam@import.invalid");
    expect(r.company).toBe("Southbeam");
    expect(r.url).toBeNull();
  });

  it("uses the email domain as the account when there is no company", () => {
    const x = base();
    x.notes = [{ id: "n1", title: "SSO", user: { email: "li@northwind.dev" }, source: { origin: "portal" } }];
    const r = planImport(x).requests[0]!;
    expect(r.company).toBe("northwind.dev");
    expect(r.body).toContain("Voted on the Productboard portal.");
  });

  it("matches a person to a company by email domain", () => {
    const x = base();
    x.companies.push({ id: "co2", name: "Initech", domain: "www.initech.example" });
    x.notes = [{ id: "n1", title: "Dark mode", user: { email: "li@initech.example" } }];
    expect(planImport(x).requests[0]!.company).toBe("Initech");
  });
});
