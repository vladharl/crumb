import { describe, expect, it } from "vitest";
import { errorStatus, matchRoute, openApiDoc, pathKnown, queryArgs, routeScope } from "@/lib/api-v2";
import { hasScope, normalizeScopes, scopeLabel } from "@/lib/api-scopes";

describe("API v2 routes", () => {
  it("matches paths and pulls out the short id", () => {
    expect(matchRoute("GET", ["items"])?.route.tool).toBe("list_items");
    expect(matchRoute("GET", ["items", "search"])?.route.tool).toBe("search_items");
    const m = matchRoute("PATCH", ["items", "FB-42", "status"]);
    expect(m?.route.tool).toBe("update_item_status");
    expect(m?.shortId).toBe("FB-42");
    expect(matchRoute("GET", ["items", "not an id"])).toBeNull();
    expect(matchRoute("DELETE", ["items"])).toBeNull();
    expect(pathKnown(["roadmap"])).toBe(true);
    expect(pathKnown(["nope"])).toBe(false);
  });

  it("needs write for changes and read for lists", () => {
    expect(routeScope(matchRoute("GET", ["accounts"])!.route)).toBe("read");
    expect(routeScope(matchRoute("POST", ["items", "FB-1", "replies"])!.route)).toBe("write");
    expect(routeScope(matchRoute("POST", ["items"])!.route)).toBe("write");
  });

  it("reads query strings as tool arguments", () => {
    expect(queryArgs(new URLSearchParams("q=export&limit=5&status=open"))).toEqual({ query: "export", limit: 5, status: "open" });
  });

  it("maps tool error codes to HTTP statuses", () => {
    expect(errorStatus("not_found")).toBe(404);
    expect(errorStatus("assignee_not_found")).toBe(404);
    expect(errorStatus("forbidden")).toBe(403);
    expect(errorStatus("bad_type")).toBe(400);
  });

  it("builds an OpenAPI 3.1 document with a scope per operation", () => {
    const d = openApiDoc("https://crumb.example") as { openapi: string; servers: Array<{ url: string }>; paths: Record<string, Record<string, { security: Array<{ bearer: string[] }>; parameters?: Array<{ name: string; in: string }> }>> };
    expect(d.openapi).toBe("3.1.0");
    expect(d.servers[0]!.url).toBe("https://crumb.example/api/v2");
    expect(d.paths["/items/{short_id}/status"]!.patch!.security[0]!.bearer).toEqual(["write"]);
    const search = d.paths["/items/search"]!.get!.parameters!.map(p => p.name);
    expect(search).toContain("q");
    expect(d.paths["/items/{short_id}"]!.get!.parameters!.filter(p => p.in === "path").map(p => p.name)).toEqual(["short_id"]);
  });
});

describe("API key scopes", () => {
  it("keeps known scopes in a fixed order and names the preset", () => {
    expect(normalizeScopes(["write", "bogus", "read"])).toEqual(["read", "write"]);
    expect(scopeLabel(["read"])).toBe("Read only");
    expect(scopeLabel(["admin", "read", "write"])).toBe("Read, write and security log");
    expect(scopeLabel(["settings", "admin", "read", "write"])).toBe("Full admin");
    expect(hasScope({ scopes: ["read"] }, "write")).toBe(false);
  });
});
