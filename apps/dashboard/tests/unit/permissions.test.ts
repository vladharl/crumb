import { describe, expect, it } from "vitest";
import { ALL, builtInAllow, can, customAllow, denied, isPermission, may, mayGrant, permName, permWord, rolePerms, type Perms } from "@/lib/permissions";
import { permsOf } from "@/lib/permissions-db";

const row = (over: object = {}) => ({ role: "pm", isOwner: false, customRoleId: null, ...over });
const allows = (p: Perms) => ALL.filter((x) => can(p, x));

describe("built-in roles", () => {
  it("gives owners everything, and admins all but billing and hidden health information", () => {
    expect(builtInAllow("owner")).toEqual(ALL);
    expect(ALL.filter((p) => !builtInAllow("admin").includes(p))).toEqual(["phi.open", "billing.manage"]);
  });
  it("gives viewers and unknown roles nothing", () => {
    expect(builtInAllow("viewer")).toEqual([]);
    expect(builtInAllow("boss")).toEqual([]);
  });
  it("keeps support out of ARR, downloads and admin work", () => expect([...builtInAllow("support")]).toEqual(["requests.edit", "recordings.view"]));
});

describe("permsOf", () => {
  const custom = { name: "Sales", baseRole: "pm", deny: ["arr.view"], allow: null };
  it("reads a role made before `allow` as its base minus what it denies", () => {
    expect(customAllow(custom)).toEqual(builtInAllow("pm").filter((p) => p !== "arr.view"));
    expect(can(permsOf(row({ customRoleId: "r" }), custom), "arr.view")).toBe(false);
  });
  it("uses exactly what a newer role allows, and ignores names it doesn't know", () =>
    expect(allows(permsOf(row({ customRoleId: "r" }), { ...custom, allow: ["arr.view", "root"] }))).toEqual(["arr.view"]));
  it("gives nothing when the custom role can't be read", () => expect(allows(permsOf(row({ role: "admin", customRoleId: "gone" }), null))).toEqual([]));
  it("uses the workspace's own version of a built-in role", () => {
    const p = permsOf(row({ role: "admin" }), { name: "Admin", baseRole: "admin", deny: [], allow: ["team.manage"] });
    expect(allows(p)).toEqual(["team.manage"]);
    expect(p.roleName).toBe("Admin");
  });
  it("adds extra access on top", () => expect(allows(permsOf(row({ role: "viewer" }), null, ["arr.view"]))).toEqual(["arr.view"]));
  it("never limits an owner", () => expect(allows(permsOf(row({ isOwner: true, customRoleId: "r" }), custom))).toEqual(ALL));
});

describe("may", () => {
  it("goes by the permissions a session carries", () => {
    expect(may({ role: "admin", perms: rolePerms("viewer") }, "team.manage")).toBe(false);
    expect(may(null, "arr.view")).toBe(false);
  });
  it("says no without them for a custom role", () => expect(may({ role: "admin", customRoleId: "r", perms: null }, "team.manage")).toBe(false));
});

describe("mayGrant", () => {
  const limited = { deny: new Set(["arr.view"] as const) };
  it("lets full access grant anything", () => expect(mayGrant({ deny: new Set() }, [])).toBe(true));
  it("keeps the granter's own limits in what they hand out", () => {
    expect(mayGrant(limited, [])).toBe(false);
    expect(mayGrant(limited, ["data.export"])).toBe(false);
    expect(mayGrant(limited, ["arr.view", "data.export"])).toBe(true);
  });
  it("is not in the way of access the person already has", () => {
    expect(mayGrant(limited, [], [])).toBe(true);
    expect(mayGrant(limited, [], ["arr.view"])).toBe(false);
  });
  it("keeps an admin from making an owner", () => expect(mayGrant(rolePerms("admin"), denied(ALL))).toBe(false));
});

it("names what a cell and a sentence say", () => {
  expect([permWord("roadmap.edit", false), permWord("roadmap.edit", true), permWord("arr.view", true)]).toEqual(["See", "Edit", "Yes"]);
  expect([permName("roadmap.edit"), permName("arr.view")]).toEqual(["Edit roadmap", "See ARR"]);
  expect([isPermission("arr.view"), isPermission("root")]).toEqual([true, false]);
});
