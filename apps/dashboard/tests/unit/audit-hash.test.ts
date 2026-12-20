import { describe, expect, it } from "vitest";
import { GENESIS, canonical, hashEvent, type Hashed } from "@/lib/audit-hash";

const base: Hashed = {
  seq: 1, at: new Date("2026-12-20T06:00:00.000Z"), action: "member.role_changed",
  actorType: "user", actorId: "u1", actorLabel: "Lina <lina@x.io>",
  targetType: "member", targetId: "m1", targetLabel: "Sam",
  meta: { to: "pm", from: "viewer" }, ip: "203.0.113.7", userAgent: "UA", prevHash: GENESIS,
};

describe("security log hash chain", () => {
  it("sorts keys at every depth, so key order never changes a hash", () => {
    expect(canonical({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}');
    expect(hashEvent(base)).toBe(hashEvent({ ...base, meta: { from: "viewer", to: "pm" } }));
  });

  it("changes when any field or the previous hash changes", () => {
    const h = hashEvent(base);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    for (const patch of [
      { seq: 2 }, { at: new Date("2026-12-20T06:00:00.001Z") }, { action: "member.removed" }, { actorLabel: "Eve" },
      { targetId: "m2" }, { meta: { from: "viewer", to: "admin" } }, { ip: null }, { userAgent: "x" }, { prevHash: "f".repeat(64) },
    ] as Array<Partial<Hashed>>) {
      expect(hashEvent({ ...base, ...patch })).not.toBe(h);
    }
  });

  it("links: a second entry's hash depends on the first", () => {
    const h1 = hashEvent(base);
    const h2 = hashEvent({ ...base, seq: 2, prevHash: h1 });
    const forged = hashEvent({ ...base, seq: 2, prevHash: hashEvent({ ...base, actorLabel: "Eve" }) });
    expect(h2).not.toBe(forged);
  });
});
