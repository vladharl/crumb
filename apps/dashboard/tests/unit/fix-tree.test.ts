import { describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/integrations/github", () => ({ githubApi: api }));

import { listRepo } from "@/lib/fix/repo";
import { offLimits } from "@/lib/fix/rules";
import { buildTree, everyNode, markOf, shownNodes, togglePath } from "@/lib/fix/tree";

describe("files auto-fix never changes", () => {
  const tree = buildTree(["index.html", "src/cart.js", "src/pricing/tax.ts", "lib/a.ts"]);

  it("lists folders first and opens only what is unfolded", () => {
    expect(shownNodes(tree, new Set()).map((n) => n.path)).toEqual(["lib", "src", "index.html"]);
    expect(shownNodes(tree, new Set(["src"])).map((n) => n.path)).toEqual(["lib", "src", "src/pricing", "src/cart.js", "index.html"]);
    expect(everyNode(tree)).toHaveLength(7);
    expect(buildTree([], ["a/b"]).map((n) => n.path)).toEqual(["a"]);
  });

  it("marks what a pick covers, the way a fix is checked", () => {
    const never = ["SRC/pricing"];
    expect(markOf("src/pricing", never)).toBe("on");
    expect(markOf("src/pricing/tax.ts", never)).toBe("folder");
    expect(offLimits("src/pricing/tax.ts", never)).toBe(true);
    expect(markOf("src", never)).toBe("some");
    expect(markOf("src/cart.js", never)).toBe("off");
    expect(markOf("src/price", ["src/pricing"])).toBe("off");
    expect(markOf("src/auth.ts", [])).toBe("always");
  });

  it("a folder takes the place of the picks in it, and nothing else goes", () => {
    expect(togglePath(["src/pricing", "old/gone.ts"], "src")).toEqual(["old/gone.ts", "src"]);
    expect(togglePath(["src", "old/gone.ts"], "src")).toEqual(["old/gone.ts"]);
  });

  it("reads source and test files, and names saved paths that are gone", async () => {
    const of = (paths: string[], truncated = false) => api.mockResolvedValueOnce(Response.json({ truncated, tree: [{ path: "src", type: "tree" }, ...paths.map((path) => ({ path, type: "blob" }))] }));
    of(["src/cart.js", "test/shop.test.js", "README.md", ".github/workflows/x.yml", "package.json"]);
    expect(await listRepo({ installId: "1", repoIds: null }, "a/b", ["Src", "README.md", "old/gone.ts"]))
      .toEqual({ files: ["src/cart.js", "test/shop.test.js"], folders: [], gone: ["old/gone.ts"], partial: false });
    of(["src/cart.js"], true);
    expect(await listRepo({ installId: "1", repoIds: null }, "a/b", ["old/gone.ts"])).toMatchObject({ gone: [], partial: true });
    of(Array.from({ length: 10_001 }, (_, i) => `src/d${i % 3}/f${i}.ts`));
    expect(await listRepo({ installId: "1", repoIds: null }, "a/b", [])).toMatchObject({ files: [], folders: ["src/d0", "src/d1", "src/d2"], partial: true });
    api.mockResolvedValueOnce(new Response("{}", { status: 502 }));
    await expect(listRepo({ installId: "1", repoIds: null }, "a/b", [])).rejects.toThrow("502");
  });
});
