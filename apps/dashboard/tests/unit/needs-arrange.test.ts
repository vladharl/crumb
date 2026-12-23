import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { arrangeNeeds, type NeedsItem } from "@/lib/needs-you";
import { groupNeeds } from "@/lib/needs-group";

const row = (kind: NeedsItem["kind"], id: string, at: string, more: Partial<NeedsItem> = {}): NeedsItem => ({
  key: `${kind}:${id}`, kind, section: "inbox", title: kind, sub: "", href: `/thread/${id}`, action: "Open", at, ...more,
});

describe("arrangeNeeds", () => {
  it("keeps the reply when a request also needs a check, and drops a mention of it", () => {
    const out = arrangeNeeds([
      row("reply", "FB-1", "2026-12-02"), row("portal", "FB-1", "2026-12-01"),
      row("reply", "FB-2", "2026-12-03"), row("fix", "FB-2", "2026-12-03"),
      row("mention", "FB-3", "2026-12-03"), row("reply", "FB-3", "2026-12-04"),
    ]);
    expect(out.map(n => n.key).sort()).toEqual(["fix:FB-2", "portal:FB-1", "reply:FB-1", "reply:FB-2", "reply:FB-3"]);
  });

  it("puts safety first, then the longest wait, then the rest, and suggestions last", () => {
    const out = arrangeNeeds([
      row("agent", "FB-9", "2026-12-20", { key: "agent:1", proposal: { id: "1" } }),
      row("mention", "FB-5", "2026-12-19"),
      row("reply", "FB-1", "2026-12-10"),
      row("reply", "FB-2", "2026-12-01"),
      row("line", "FB-3", "2026-12-18", { action: "Open now" }),
    ]);
    expect(out.map(n => n.href.slice(8))).toEqual(["FB-3", "FB-2", "FB-1", "FB-5", "FB-9"]);
  });

  it("puts a customer who renews within 30 days before an older reply", () => {
    const out = arrangeNeeds([
      row("reply", "FB-1", "2026-12-01"),
      row("reply", "FB-2", "2026-12-10", { soon: true }),
      row("reply", "FB-3", "2026-12-05", { soon: true }),
    ]);
    expect(out.map(n => n.href.slice(8))).toEqual(["FB-3", "FB-2", "FB-1"]);
  });

  it("puts a late answer before one that isn't, whoever renews", () => {
    const now = Date.UTC(2026, 11, 20);
    const out = arrangeNeeds([
      row("reply", "FB-1", "2026-12-19", { soon: true, due: now + 1000 }),
      row("reply", "FB-2", "2026-12-10", { due: now - 5000 }),
      row("line", "FB-3", "2026-12-11", { due: now - 9000 }),
    ], now);
    expect(out.map(n => n.href.slice(8))).toEqual(["FB-3", "FB-2", "FB-1"]);
  });

  it("keeps a suggestion about a request that also waits for a reply", () => {
    const out = arrangeNeeds([row("reply", "FB-1", "2026-12-01"), row("agent", "FB-1", "2026-12-01", { key: "agent:1", proposal: { id: "1" } })]);
    expect(out).toHaveLength(2);
  });
});

describe("groupNeeds", () => {
  it("puts every decision on a request on one card, led by the most pressing", () => {
    const cards = groupNeeds(arrangeNeeds([
      row("agent", "FB-1", "2026-12-05", { key: "agent:1", proposal: { id: "1" } }),
      row("fix", "FB-1", "2026-12-02"), row("portal", "FB-1", "2026-12-01"),
      row("agent", "FB-2", "2026-12-05", { key: "agent:2", proposal: { id: "2" } }),
      row("reply", "FB-2", "2026-12-01"),
      row("agent", "FB-3", "2026-12-05", { key: "agent:3", proposal: { id: "3" } }),
    ]));
    expect(cards.map(c => [c.lead.key, ...c.more.map(m => m.key)])).toEqual([
      ["reply:FB-2", "agent:2"],
      ["fix:FB-1", "portal:FB-1", "agent:1"],
      ["agent:3"],
    ]);
  });

  it("keeps things that aren't about a request apart", () => {
    const at = { href: "/settings/integrations#slack", section: "settings" as const };
    expect(groupNeeds([row("integration", "a", "2026-12-01", at), row("billing", "b", "2026-12-01", at)])).toHaveLength(2);
  });
});
