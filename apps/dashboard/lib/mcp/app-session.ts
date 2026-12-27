import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db, items, workspaces, workspaceUsers } from "@crumb/db";
import type { Session } from "@/lib/auth";
import { actAs } from "@/lib/acting";
import { hasScope } from "@/lib/api-scopes";
import { isDemo } from "@/lib/demo";
import type { ToolCtx, ToolDef } from "./tools";

// Tools that do what a page of the app does. Each runs the page's own loaders
// and server actions as the key's owner (lib/acting), so permissions, events,
// emails and limits are the page's, and nothing is written twice.

export type Args = Record<string, unknown>;
export type AppCtx = { session: Session; args: Args; /** A link into the app. */ link: (path: string) => string; /** This key may change settings. */ settings: boolean };

type Prop = { type?: string; enum?: readonly string[]; items?: { type?: string; enum?: readonly string[]; properties?: Schema["properties"]; required?: readonly string[] } & Record<string, unknown>; maxItems?: number };
type Schema = { properties: Record<string, Prop & Record<string, unknown>>; required?: readonly string[] };

/** What a connection without the settings scope is told. */
export const SETTINGS_SCOPE_HELP = "forbidden: this connection can't change settings or delete requests. Connect Crumb again to allow it, or use an API key with Full admin access.";

export const bad = (msg: string): never => { throw new Error(msg); };

// What nobody can undo takes two calls. The first changes nothing: it says what
// would happen and gives a code. The second passes that code. The code is made
// from what the first call showed, so it stops working when any of it changes,
// and a repeated call doesn't do it twice. It is no secret: roles and scopes
// decide who may, and the assistant asks the person.
export const CODE = { type: "string", description: "The code from the call that showed what would happen. Pass it only after the person saw that and said yes." };
export const codeOf = (...shown: unknown[]) => createHash("sha256").update(JSON.stringify(shown)).digest("hex").slice(0, 10);
export const needCode = (given: unknown, code: string, from: string) => {
  if (text(given) !== code) bad(`Nothing happened. That code doesn't fit, or something changed since. Call ${from} again and show the person what it says now.`);
};

const isA = (type: string | undefined, v: unknown) =>
  type === undefined || (type === "array" ? Array.isArray(v) : type === "integer" ? Number.isInteger(v)
    : type === "object" ? !!v && typeof v === "object" && !Array.isArray(v) : typeof v === type);

/** Holds the arguments against the tool's own schema: a misspelled one says so instead of doing half the work. */
export function checkArgs(schema: Schema, args: Args): void {
  for (const k of schema.required ?? []) if (args[k] === undefined || args[k] === null || args[k] === "") bad(`${k} is required`);
  for (const [k, v] of Object.entries(args)) {
    const p = schema.properties[k];
    if (!p) bad(`Unknown argument "${k}". It takes: ${Object.keys(schema.properties).join(", ") || "nothing"}.`);
    if (v === undefined || v === null) continue;
    // As far as a database number goes: 1e308 is whole too.
    if (p!.type === "integer" && typeof v === "number" && Math.abs(v) >= 2 ** 31) bad(`${k} is too large`);
    if (!isA(p!.type, v)) bad(`${k} must be ${p!.type === "array" ? "a list" : `a ${p!.type}`}`);
    if (p!.enum && !p!.enum.includes(v as string)) bad(`${k} must be one of: ${p!.enum.join(", ")}`);
    if (Array.isArray(v)) {
      if (p!.maxItems && v.length > p!.maxItems) bad(`${k} takes at most ${p!.maxItems}`);
      if (v.some(x => !isA(p!.items?.type, x))) bad(`Every entry of ${k} must be a ${p!.items!.type}`);
      const row = p!.items;
      if (row?.properties) v.forEach((x, i) => {
        try { checkArgs(row as Schema, x as Args); } catch (e) { bad(`${k}, entry ${i + 1}: ${(e as Error).message}`); }
      });
    }
  }
}

export function appTool(t: { name: string; description: string; input?: Schema; writes?: true; /** Changes the workspace's own settings: the key needs the settings scope. */ settings?: true; run: (c: AppCtx) => Promise<unknown> }): ToolDef & { writes: boolean; settings: boolean } {
  const schema = t.input ?? { properties: {} };
  return {
    name: t.name,
    description: t.description,
    writes: !!t.writes,
    settings: !!t.settings,
    inputSchema: { type: "object", ...schema, additionalProperties: false },
    async handler(given, ctx: ToolCtx) {
      checkArgs(schema, given);
      // Some assistants send null for what they leave out.
      const args = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== null));
      const [row] = await db.select({ workspace: workspaces, user: workspaceUsers }).from(workspaceUsers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceUsers.workspaceId))
        .where(and(eq(workspaceUsers.id, ctx.actorWorkspaceUserId), eq(workspaces.id, ctx.workspaceId))).limit(1);
      if (!row) return bad("forbidden");
      if (t.writes && isDemo(row.workspace)) bad("The demo is read-only.");
      const session: Session = { workspace: row.workspace, user: { ...row.user, perms: ctx.perms } };
      return actAs(session, () => t.run({ session, args, settings: hasScope(ctx, "settings"), link: path => `${ctx.origin ?? ""}${path}` }));
    },
  };
}

/** The value of an { ok } answer, or its error thrown. */
export function ok<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  if (!r.ok) bad((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
}

export const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
export const usd = (cents: number, show: boolean): number | null => (show ? cents / 100 : null);

/** The named requests, in the order given. One that isn't here stops the call before anything changes. */
export async function findItems(workspaceId: string, shortIds: string[]) {
  const wanted = [...new Set(shortIds.map(s => s.trim().toUpperCase()))].filter(Boolean);
  if (!wanted.length) bad("short_ids is required");
  const rows = await db.select({ id: items.id, shortId: items.shortId, title: items.title, portalState: items.portalState })
    .from(items).where(and(eq(items.workspaceId, workspaceId), inArray(items.shortId, wanted)));
  const by = new Map(rows.map(r => [r.shortId, r]));
  const missing = wanted.filter(s => !by.has(s));
  if (missing.length) bad(`not_found: No request ${missing.join(", ")} in this workspace. Nothing was changed.`);
  return wanted.map(s => by.get(s)!);
}

/** A teammate by email, or "me". */
export async function findTeammate({ workspace, user }: Session, who: string): Promise<{ id: string; name: string }> {
  if (who.trim().toLowerCase() === "me") return user;
  const [m] = await db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers)
    .where(and(eq(workspaceUsers.workspaceId, workspace.id), eq(workspaceUsers.email, who.trim().toLowerCase()))).limit(1);
  return m ?? bad("assignee_not_found");
}

// One import at a time per workspace: two calls with the same rows side by side
// would both find nothing and both write.
// ponytail: in-process, like the CRM sync. One dashboard process is the deployment shape.
const g = globalThis as typeof globalThis & { __crumbImports?: Map<string, Promise<unknown>> };
const queue = (g.__crumbImports ??= new Map());
export function inTurn<T>(workspaceId: string, run: () => Promise<T>): Promise<T> {
  const mine = (queue.get(workspaceId) ?? Promise.resolve()).then(run, run);
  const settled = mine.catch(() => {}).then(() => { if (queue.get(workspaceId) === settled) queue.delete(workspaceId); });
  queue.set(workspaceId, settled);
  return mine;
}
