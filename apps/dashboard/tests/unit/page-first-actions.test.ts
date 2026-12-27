import { describe, expect, it } from "vitest";
import { pageFirst } from "@/build-plugins/page-first-actions.mjs";

describe("which page runs an action that started on another page", () => {
  it("is a page with a fixed address, then any page, and a route handler last", () => {
    const workers = {
      "app/api/mcp/route": { moduleId: "1", async: false },
      "app/(app)/thread/[shortId]/page": { moduleId: "2", async: false },
      "app/(app)/inbox/page": { moduleId: "3", async: false },
    };
    const out = JSON.parse(pageFirst(JSON.stringify({ node: { a1: { workers, filename: "x.ts" } }, edge: {}, encryptionKey: "k" })));
    expect(Object.keys(out.node.a1.workers)).toEqual(["app/(app)/inbox/page", "app/(app)/thread/[shortId]/page", "app/api/mcp/route"]);
    expect(out.node.a1.workers).toEqual(workers);
    expect(out.node.a1.filename).toBe("x.ts");
    expect(out.encryptionKey).toBe("k");
  });
});
