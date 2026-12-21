import "server-only";
import { TOOLS, toolScope, type ToolCtx } from "@/lib/mcp/tools";
import type { Scope } from "@/lib/api-scopes";

// REST API v2: the same operations as the MCP tools, as plain HTTP. Each route
// names the tool it runs and how the request becomes the tool's arguments, so
// REST, MCP and the dashboard share one set of checks, events and emails. The
// OpenAPI document is built from this table and the tools' input schemas.

export type V2Route = {
  method: "GET" | "POST" | "PATCH";
  /** Path under /api/v2, with {short_id} for the item id. */
  path: string;
  /** The MCP tool that does the work. */
  tool: string;
  summary: string;
  /** Arguments from the query string (GET) or the JSON body (POST, PATCH). */
  from: "query" | "body";
  /** Success status. */
  status?: 200 | 201;
};

export const V2_ROUTES: V2Route[] = [
  { method: "GET",   path: "/items",                    tool: "list_items",         from: "query", summary: "List requests, newest first" },
  { method: "GET",   path: "/items/search",             tool: "search_items",       from: "query", summary: "Search requests by text" },
  { method: "POST",  path: "/items",                    tool: "create_item",        from: "body",  summary: "Create a request for a customer", status: 201 },
  { method: "GET",   path: "/items/{short_id}",         tool: "get_item",           from: "query", summary: "Get one request with its replies" },
  { method: "PATCH", path: "/items/{short_id}/status",  tool: "update_item_status", from: "body",  summary: "Change a request's status" },
  { method: "PATCH", path: "/items/{short_id}/assignee",tool: "assign_item",        from: "body",  summary: "Assign or unassign a request" },
  { method: "POST",  path: "/items/{short_id}/replies", tool: "reply_to_item",      from: "body",  summary: "Reply to a request, or add a team note", status: 201 },
  { method: "GET",   path: "/roadmap",                  tool: "list_roadmap",       from: "query", summary: "List the roadmap" },
  { method: "GET",   path: "/accounts",                 tool: "list_accounts",      from: "query", summary: "List customer accounts" },
  { method: "GET",   path: "/salesforce/requests",      tool: "salesforce_record_requests", from: "query", summary: "Requests behind a Salesforce Account or Opportunity" },
  { method: "POST",  path: "/salesforce/feedback",      tool: "salesforce_log_feedback",    from: "body",  summary: "Log a request from a Salesforce record", status: 201 },
  { method: "GET",   path: "/zendesk/requests",         tool: "zendesk_ticket_requests",    from: "query", summary: "Requests from a Zendesk ticket's customer" },
  { method: "POST",  path: "/zendesk/feedback",         tool: "zendesk_log_feedback",       from: "body",  summary: "Log a Zendesk ticket as a request, or add it to one", status: 201 },
  { method: "GET",   path: "/outlook/requests",         tool: "outlook_sender_requests",    from: "query", summary: "Requests from an email sender's account (Crumb for Outlook)" },
  { method: "POST",  path: "/outlook/feedback",         tool: "outlook_log_feedback",       from: "body",  summary: "Log an email as a request, or add it to one", status: 201 },
  { method: "GET",   path: "/extension/requests",       tool: "extension_customer_requests", from: "query", summary: "Requests from a customer, for the browser extension" },
  { method: "POST",  path: "/extension/feedback",       tool: "extension_log_feedback",      from: "body",  summary: "Log feedback from a web page, or add it to a request", status: 201 },
];

/** The route for a method and path segments, and the short id it names. */
export function matchRoute(method: string, segs: readonly string[]): { route: V2Route; shortId: string | null } | null {
  for (const route of V2_ROUTES) {
    if (route.method !== method) continue;
    const want = route.path.split("/").filter(Boolean);
    if (want.length !== segs.length) continue;
    let shortId: string | null = null;
    const ok = want.every((w, i) => {
      if (w === "{short_id}") { shortId = segs[i]!; return /^[A-Za-z]{1,8}-\d{1,9}$/.test(segs[i]!); }
      return w === segs[i];
    });
    if (ok) return { route, shortId };
  }
  return null;
}

/** Whether some route serves this path with another method (405, not 404). */
export const pathKnown = (segs: readonly string[]) =>
  ["GET", "POST", "PATCH"].some((m) => matchRoute(m, segs));

const INT_ARGS = new Set(["limit"]);
const BOOL_ARGS = new Set(["internal"]);

/** Query string values as tool arguments ("limit" becomes a number). */
export function queryArgs(params: URLSearchParams): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of params) {
    if (k === "q") out.query = v;
    else if (INT_ARGS.has(k)) out[k] = Number(v);
    else if (BOOL_ARGS.has(k)) out[k] = v === "true" || v === "1";
    else out[k] = v;
  }
  return out;
}

/** HTTP status for a tool's error code. */
export function errorStatus(code: string): number {
  if (code === "not_found" || code.endsWith("_not_found")) return 404;
  if (code === "forbidden" || code.startsWith("forbidden")) return 403;
  if (code === "demo_read_only") return 403;
  return 400;
}

export function toolFor(route: V2Route) {
  const tool = TOOLS.find((t) => t.name === route.tool);
  if (!tool) throw new Error(`v2 route names unknown tool ${route.tool}`);
  return tool;
}

export const routeScope = (route: V2Route): Scope => toolScope(route.tool);

export async function runRoute(route: V2Route, shortId: string | null, args: Record<string, unknown>, ctx: ToolCtx): Promise<unknown> {
  const a = shortId ? { ...args, short_id: shortId } : args;
  return toolFor(route).handler(a, ctx);
}

// ─── OpenAPI ────────────────────────────────────────────────

type Schema = Record<string, unknown> & { properties?: Record<string, Record<string, unknown>>; required?: string[] };

const ERR = { $ref: "#/components/responses/Error" };

/** The OpenAPI 3.1 document for v2. */
export function openApiDoc(origin: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of V2_ROUTES) {
    const tool = toolFor(r);
    const schema = tool.inputSchema as Schema;
    const props = { ...(schema.properties ?? {}) };
    const hasId = r.path.includes("{short_id}");
    if (hasId) delete props.short_id;
    const required = (schema.required ?? []).filter((k) => !(hasId && k === "short_id"));
    const params: unknown[] = [];
    if (hasId) params.push({ name: "short_id", in: "path", required: true, schema: { type: "string", example: "FB-42" } });
    let requestBody: unknown;
    if (r.from === "query") {
      for (const [k, v] of Object.entries(props)) {
        params.push({ name: k === "query" ? "q" : k, in: "query", required: required.includes(k), description: v.description, schema: { ...v, description: undefined } });
      }
    } else {
      requestBody = {
        required: true,
        content: { "application/json": { schema: { type: "object", properties: props, required, additionalProperties: false } } },
      };
    }
    const op = {
      operationId: tool.name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()),
      summary: r.summary,
      description: tool.description,
      security: [{ bearer: [routeScope(r)] }],
      ...(params.length ? { parameters: params } : {}),
      ...(requestBody ? { requestBody } : {}),
      responses: {
        [String(r.status ?? 200)]: { description: "OK", content: { "application/json": { schema: { type: "object" } } } },
        "400": ERR, "401": ERR, "403": ERR, "404": ERR, "429": ERR,
      },
    };
    (paths[r.path] ??= {})[r.method.toLowerCase()] = op;
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Crumb API",
      version: "2.0.0",
      description: "Requests, replies, the roadmap and accounts. Auth: a workspace API key (Settings > API keys) as a Bearer token. A key acts as the teammate who made it, limited by its scopes.",
    },
    servers: [{ url: `${origin}/api/v2` }],
    components: {
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer", description: "A workspace API key, crumb_sk_…. Scopes: read, write, admin." },
      },
      responses: {
        Error: {
          description: "An error",
          content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" }, message: { type: "string" } }, required: ["error"] } } },
        },
      },
    },
    security: [{ bearer: [] }],
    paths,
  };
}
