"use server";

import { may } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { and, eq, isNull, or } from "drizzle-orm";
import { db, oauthClients } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { auditAs } from "@/lib/audit-server";
import { createClient, deleteClient, disconnect } from "@/lib/oauth";
import { validRedirectUri } from "@/lib/oauth-core";

const MAX_APPS = 20;

export type AppResult = { ok: true; name: string; clientId: string; secret: string } | { ok: false; error: string };

/** Register an OAuth app. Admins only. The secret is shown once. */
export async function registerApp(name: string, uris: string): Promise<AppResult> {
  const { workspace, user } = await requireSession();
  if (!may(user, "keys.create")) return { ok: false, error: "Your role can't register apps." };
  const n = name.trim();
  if (!n || n.length > 80) return { ok: false, error: "Give the app a name (80 characters at most)." };
  const list = [...new Set(uris.split(/[\s,]+/).map(u => u.trim()).filter(Boolean))];
  if (list.length === 0 || list.length > 10) return { ok: false, error: "Add 1 to 10 redirect URLs." };
  const bad = list.find(u => !validRedirectUri(u));
  if (bad) return { ok: false, error: `${bad} must be https (or http on localhost), with no #.` };
  const live = await db.select({ id: oauthClients.id }).from(oauthClients)
    .where(and(eq(oauthClients.workspaceId, workspace.id), isNull(oauthClients.revokedAt)));
  if (live.length >= MAX_APPS) return { ok: false, error: `Limit of ${MAX_APPS} apps reached.` };
  const { client, secret } = await createClient(workspace.id, user.id, n, list);
  await auditAs(workspace.id, user, { action: "oauth_app.created", target: { type: "oauth_app", id: client.id, label: n }, meta: { redirect_uris: list } });
  revalidatePath("/settings/api-keys");
  return { ok: true, name: n, clientId: client.clientId, secret };
}

/** Delete an app: every token it holds stops at once. */
export async function removeApp(id: string): Promise<{ ok: boolean; error?: string }> {
  const { workspace, user } = await requireSession();
  if (!may(user, "keys.create")) return { ok: false, error: "Your role can't delete apps." };
  const c = await deleteClient(workspace.id, id);
  if (!c) return { ok: false, error: "App not found." };
  await auditAs(workspace.id, user, { action: "oauth_app.deleted", target: { type: "oauth_app", id: c.id, label: c.name } });
  revalidatePath("/settings/api-keys");
  return { ok: true };
}

/** Disconnect an app for one teammate. Anyone can disconnect their own; admins anyone's. */
export async function disconnectApp(clientId: string, userId: string): Promise<{ ok: boolean; error?: string }> {
  const { workspace, user } = await requireSession();
  if (!may(user, "keys.create") && user.id !== userId) return { ok: false, error: "You can disconnect only your own apps." };
  const [c] = await db.select().from(oauthClients).where(and(eq(oauthClients.id, clientId), or(isNull(oauthClients.workspaceId), eq(oauthClients.workspaceId, workspace.id)))).limit(1);
  if (!c) return { ok: false, error: "App not found." };
  await disconnect(workspace.id, clientId, userId);
  await auditAs(workspace.id, user, { action: "oauth.revoked", target: { type: "oauth_app", id: c.id, label: c.name }, meta: { for_user: userId } });
  revalidatePath("/settings/api-keys");
  return { ok: true };
}
