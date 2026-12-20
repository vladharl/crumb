import { describe, expect, it } from "vitest";
import { can, DENIABLE, isBaseRole, isPermission, type Perms } from "@/lib/permissions";

describe("permissions", () => {
  it("built-in roles allow every deniable permission", () => {
    const p: Perms = { role: "viewer", roleName: "Viewer", deny: new Set() };
    for (const d of DENIABLE) expect(can(p, d.key)).toBe(true);
  });

  it("a custom role takes away only what it denies", () => {
    const p: Perms = { role: "pm", roleName: "Sales PM", deny: new Set(["arr.view"]) };
    expect(can(p, "arr.view")).toBe(false);
    expect(can(p, "data.export")).toBe(true);
    expect(can(p, "accounts.import")).toBe(true);
  });

  it("rejects unknown names", () => {
    expect(isPermission("arr.view")).toBe(true);
    expect(isPermission("billing.manage")).toBe(false);
    expect(isBaseRole("pm")).toBe(true);
    expect(isBaseRole("owner")).toBe(false);
  });
});
