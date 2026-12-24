"use server";

import { may } from "@/lib/permissions";
import { SCOPE_PRESETS } from "@/lib/api-scopes";
import { auditAs } from "@/lib/audit-server";
import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, apiKeys } from "@crumb/db";
import { requireSession } from "@/lib/auth";
import { newApiKey } from "@/lib/api-keys";

const MAX_KEYS = 20;

export type CreateResult =
  | { ok: true; id: string; name: string; raw: string; prefix: string }
  | { ok: false; error: string };

export async function createApiKey(formData: FormData): Promise<CreateResult> {
  const { workspace, user } = await requireSession();
  if (!may(user, "keys.create")) return { ok: false, error: "Your role can't manage API keys." };

  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { ok: false, error: "Give the key a name." };
  if (name.length > 80) return { ok: false, error: "Name is too long (80 chars max)." };
  const preset = SCOPE_PRESETS.find((p) => p.value === String(formData.get("scopes") ?? "read,write"));
  if (!preset) return { ok: false, error: "Pick what the key may do." };
  const scopes = [...preset.scopes];

  const active = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(and(eq(apiKeys.workspaceId, workspace.id), isNull(apiKeys.revokedAt), isNull(apiKeys.oauthClientId)));
  if (active.length >= MAX_KEYS) return { ok: false, error: `Limit of ${MAX_KEYS} active keys reached.` };

  const k = newApiKey();
  const [created] = await db
    .insert(apiKeys)
    .values({
      workspaceId: workspace.id,
      createdByWorkspaceUserId: user.id,
      name,
      tokenHash: k.hash,
      prefix: k.prefix,
      scopes,
    })
    .returning({ id: apiKeys.id });

  await auditAs(workspace.id, user, { action: "api_key.created", target: { type: "api_key", id: created!.id, label: `${name} (${k.prefix}…)` }, meta: { scopes } });
  revalidatePath("/settings/api-keys");
  // Return the raw key once — it's never recoverable after this.
  return { ok: true, id: created!.id, name, raw: k.raw, prefix: k.prefix };
}

export type MutationResult = { ok: true } | { ok: false; error: string };

export async function revokeApiKey(id: string): Promise<MutationResult> {
  const { workspace, user } = await requireSession();
  if (!may(user, "keys.create")) return { ok: false, error: "Your role can't manage API keys." };
  const r = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, workspace.id), isNull(apiKeys.revokedAt)))
    .returning({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix });
  if (r.length === 0) return { ok: false, error: "Key not found." };
  await auditAs(workspace.id, user, { action: "api_key.revoked", target: { type: "api_key", id: r[0]!.id, label: `${r[0]!.name} (${r[0]!.prefix}…)` } });
  revalidatePath("/settings/api-keys");
  return { ok: true };
}
