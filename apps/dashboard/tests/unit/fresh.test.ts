import { describe, expect, it } from "vitest";
import { walk, wayBack } from "@/components/fresh";

const none = new Set<string>();

describe("walk", () => {
  it("adds a page, and drops the ones Back left behind", () => {
    const t = walk(walk([], "/inbox?sort=newest", false), "/thread/FB-1", false);
    expect(t).toEqual(["/inbox?sort=newest", "/thread/FB-1"]);
    expect(walk(t, "/inbox?sort=newest", true)).toEqual(["/inbox?sort=newest"]);
  });
  it("starts over on a page it never saw, since what's behind it is unknown", () => {
    expect(walk(["/inbox", "/home"], "/accounts/1", true)).toEqual(["/accounts/1"]);
  });
});

describe("wayBack", () => {
  it("goes back when the previous page is right behind", () => {
    expect(wayBack(["/accounts/1", "/thread/FB-1"], "/thread/FB-1", none, "/inbox")).toBe("back");
  });
  it("uses the fallback when the page was opened by its link", () => {
    expect(wayBack(["/thread/FB-1"], "/thread/FB-1", none, "/inbox")).toBe("/inbox");
  });
  it("skips the page's own other views", () => {
    expect(wayBack(["/insights/dashboards?x=1", "/d/1", "/d/1?seg=a"], "/d/1", none, "/f")).toBe("/insights/dashboards?x=1");
  });
  it("skips pages already deleted", () => {
    const t = ["/home", "/thread/FB-1", "/thread/FB-2"];
    expect(wayBack(t, "/thread/FB-2", new Set(["/thread/FB-1"]), "/inbox")).toBe("/home");
  });
});
