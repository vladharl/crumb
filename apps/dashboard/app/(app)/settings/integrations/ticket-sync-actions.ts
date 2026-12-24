"use server";

import { may } from "@/lib/permissions";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, workspaces, type TicketSyncConfig } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { integrationsAllowed } from "@/lib/entitlements";
import * as Linear from "@/lib/integrations/linear";
import * as Jira from "@/lib/integrations/jira";
import { clearProviderInstall, IntegrationAuthError } from "@/lib/integrations/revoke";
import {
  EVIDENCE_FIELDS, PUSHED_STATUSES, resolveSyncConfig, suggestMapping, type EvidenceField,
} from "@/lib/ticket-sync-config";
import { log } from "@/lib/log";

// Settings, Connections, Two-way sync: the admin's status mapping per Linear
// team or Jira project, the evidence comment and the push switch.

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function admin() {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage")) return { error: "admin_only" as const };
  if (!integrationsAllowed(workspace)) return { error: "plan_required" as const };
  return { workspace };
}

export type TrackerState = { id: string; name: string; category: "todo" | "doing" | "done" | "canceled" | null };

// A Linear team's workflow states or a Jira project's statuses, with a
// suggested mapping for the statuses not mapped yet.
export async function loadTrackerStates(provider: "linear" | "jira", target: string): Promise<Result<{
  states: TrackerState[]; mapping: Record<string, string>; suggested: Record<string, string>;
}>> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error! };
  const ws = a.workspace;
  try {
    let states: TrackerState[];
    if (provider === "linear") {
      const token = await Linear.liveToken(ws);
      if (!token) return { ok: false, error: "linear_not_connected" };
      states = (await Linear.listStates(token, target)).map(s => ({
        id: s.id, name: s.name,
        category: s.type === "completed" ? "done" : s.type === "canceled" ? "canceled" : s.type === "started" ? "doing" : s.type === "unstarted" ? "todo" : null,
      }));
    } else {
      if (!ws.jiraAccessToken) return { ok: false, error: "jira_not_connected" };
      // Jira transitions go by status name, so the name is the id.
      states = (await Jira.listProjectStatuses(ws, target)).map(s => ({
        id: s.name, name: s.name, category: Jira.statusCategory(s.category),
      }));
    }
    const mapping = resolveSyncConfig(ws.ticketSync)[provider][target] ?? {};
    return { ok: true, states, mapping, suggested: suggestMapping(states) };
  } catch (err) {
    if (err instanceof IntegrationAuthError) {
      await clearProviderInstall(ws.id, err.provider);
      return { ok: false, error: `${err.provider}_revoked` };
    }
    log.error("ticket sync: list states failed", { scope: `crumb/${provider}`, err });
    return { ok: false, error: "provider_list_failed" };
  }
}

export async function saveStatusMapping(provider: "linear" | "jira", target: string, mapping: Record<string, string>): Promise<Result> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error! };
  if (!target || target.length > 200) return { ok: false, error: "bad_target" };
  const clean: Record<string, string> = {};
  for (const s of PUSHED_STATUSES) {
    const v = mapping[s];
    if (typeof v === "string" && v.trim() && v.length <= 200) clean[s] = v.trim();
  }
  const cfg = a.workspace.ticketSync ?? {};
  const next: TicketSyncConfig = { ...cfg, [provider]: { ...(cfg[provider] ?? {}), [target]: clean } };
  await db.update(workspaces).set({ ticketSync: next }).where(eq(workspaces.id, a.workspace.id));
  revalidatePath("/settings", "layout");
  return { ok: true };
}

export async function saveSyncOptions(input: {
  pushStatus?: boolean;
  evidence?: { enabled: boolean; fields: EvidenceField[] };
}): Promise<Result> {
  const a = await admin();
  if ("error" in a) return { ok: false, error: a.error! };
  const cfg = a.workspace.ticketSync ?? {};
  const next: TicketSyncConfig = { ...cfg };
  if (typeof input.pushStatus === "boolean") next.pushStatus = input.pushStatus;
  if (input.evidence) {
    next.evidence = {
      enabled: !!input.evidence.enabled,
      fields: (input.evidence.fields ?? []).filter((f): f is EvidenceField => EVIDENCE_FIELDS.includes(f)),
    };
  }
  await db.update(workspaces).set({ ticketSync: next }).where(eq(workspaces.id, a.workspace.id));
  revalidatePath("/settings", "layout");
  return { ok: true };
}
