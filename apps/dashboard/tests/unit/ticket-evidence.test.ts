import { describe, expect, it } from "vitest";
import { evidenceText } from "@/lib/ticket-evidence";
import { resolveSyncConfig, suggestMapping } from "@/lib/ticket-sync-config";

const E = {
  requests: 3,
  customers: 2,
  arrCents: 43_200_000,
  accounts: [
    { name: "Northwind", arrCents: 42_000_000 },
    { name: "Quill", arrCents: 1_200_000 },
  ],
  quotes: [{ text: "Export times   out\\non big regions.", account: "Northwind" }],
  links: [{ shortId: "FB-42", url: "https://crumb.example.com/thread/FB-42" }, { shortId: "FB-43", url: null }],
};

describe("evidence comment", () => {
  it("shows every field the admin picked", () => {
    const t = evidenceText(E, ["count", "arr", "accounts", "quotes"]);
    expect(t).toContain("3 requests from 2 accounts");
    expect(t).toContain("$432k ARR behind it");
    expect(t).toContain("Top accounts: Northwind ($420k), Quill ($12k)");
    expect(t).toContain("(Northwind)");
    expect(t).toContain("[FB-42](https://crumb.example.com/thread/FB-42)");
    expect(t).not.toContain("FB-43");
  });

  it("leaves out names, ARR and quotes when they are off", () => {
    const t = evidenceText(E, ["count"]);
    expect(t).toContain("3 requests from 2 accounts");
    expect(t).not.toContain("ARR");
    expect(t).not.toContain("Northwind");
    // Quotes without account names don't name the account.
    expect(evidenceText(E, ["count", "quotes"])).not.toContain("Northwind");
  });
});

describe("sync config", () => {
  it("pushes nothing by default and posts evidence with every field", () => {
    const c = resolveSyncConfig(null);
    expect(c.pushStatus).toBe(false);
    expect(c.evidence).toEqual({ enabled: true, fields: ["count", "arr", "accounts", "quotes"] });
    expect(resolveSyncConfig({ evidence: { enabled: false } }).evidence.enabled).toBe(false);
    expect(c.autoShip).toBe("off");
  });

  it("suggests a mapping from the tracker's categories and leaves In review alone", () => {
    const m = suggestMapping([
      { id: "backlog", category: null }, { id: "todo", category: "todo" }, { id: "doing", category: "doing" },
      { id: "done", category: "done" }, { id: "cancel", category: "canceled" },
    ]);
    expect(m).toEqual({ planned: "todo", progress: "doing", shipped: "done", declined: "cancel" });
    // Jira has no canceled category: Won't ship stays for the admin to pick.
    expect(suggestMapping([{ id: "Done", category: "done" }]).declined).toBeUndefined();
  });
});
