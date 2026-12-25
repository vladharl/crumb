"use server";

import { connectFailed } from "@/lib/integrations/connect-log";
import { may } from "@/lib/permissions";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, workspaces, type TrackerConfig } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { integrationsAllowed } from "@/lib/entitlements";
import { seal } from "@/lib/crypto-at-rest";
import { auditAs } from "@/lib/audit-server";
import { isDemo } from "@/lib/demo";
import * as Ado from "@/lib/integrations/azure-devops";
import * as Sn from "@/lib/integrations/servicenow";
import { TrackerAuthError, type TrackerKind } from "@/lib/integrations/trackers";
import { adoStateMap, saveTrackers } from "@/lib/tracker-sync";
import { log } from "@/lib/log";

// Settings > Connections > Azure DevOps and ServiceNow. Admin only. Connect
// checks the credential with one real call before it is stored (sealed).
// Errors are codes TrackerCards.tsx words.
export type TrackerResult = { ok: true } | { ok: false; error: string };

async function adminSession(needsPlan = true) {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "connections.manage")) return { ok: false as const, error: "forbidden" };
  if (isDemo(workspace)) return { ok: false as const, error: "demo_read_only" };
  if (needsPlan && !integrationsAllowed(workspace)) return { ok: false as const, error: "plan_required" };
  return { ok: true as const, workspace, user };
}

// The work item type new tickets get, by process: Agile, Scrum, Basic, CMMI.
const ADO_TYPES = ["User Story", "Product Backlog Item", "Issue", "Requirement"];

export async function connectAzureDevops(input: { org: string; pat: string }): Promise<TrackerResult> {
  const s = await adminSession();
  if (!s.ok) return s;
  const org = Ado.cleanAdoOrg(input.org);
  const pat = (input.pat ?? "").trim();
  if (!org) return { ok: false, error: "tracker_bad_org" };
  if (pat.length < 20 || /\s/.test(pat)) return { ok: false, error: "tracker_bad_token" };
  const cfg: Ado.AdoConfig = { org, pat: seal(pat), project: "", type: "" };
  try {
    const projects = await Ado.listProjects(cfg);
    const project = projects[0]?.name;
    if (!project) return { ok: false, error: "tracker_no_projects" };
    const types = await Ado.listTypes(cfg, project);
    cfg.project = project;
    cfg.type = ADO_TYPES.find(t => types.includes(t)) ?? types[0] ?? "Issue";
    cfg.states = { [project]: await adoStateMap(cfg, project).catch(() => ({})) };
  } catch (err) {
    connectFailed("azure_devops", err instanceof TrackerAuthError ? "auth" : "unreachable", { workspaceId: s.workspace.id, err });
    if (err instanceof TrackerAuthError) return { ok: false, error: "tracker_rejected" };
    log.warn("azure devops connect failed", { scope: "crumb/trackers", workspaceId: s.workspace.id, err: String(err) });
    return { ok: false, error: "tracker_unreachable" };
  }
  await saveTrackers(s.workspace.id, { ...(s.workspace.trackers ?? {}), azureDevops: cfg });
  await auditAs(s.workspace.id, s.user, { action: "tracker.connected", target: { type: "integration", label: `Azure DevOps (${org})` } });
  revalidatePath("/settings", "layout");
  return { ok: true };
}

export async function connectServicenow(input: { instance: string; user: string; password: string }): Promise<TrackerResult> {
  const s = await adminSession();
  if (!s.ok) return s;
  const instance = Sn.cleanSnInstance(input.instance);
  const user = (input.user ?? "").trim();
  const password = input.password ?? "";
  if (!instance) return { ok: false, error: "tracker_bad_instance" };
  if (!user || !password) return { ok: false, error: "tracker_bad_token" };
  const cfg: Sn.SnConfig = { instance, user, password: seal(password), table: "rm_enhancement" };
  try {
    // Enhancements need the Agile Development plugin. Without it, incidents.
    await Sn.listRecent(cfg, cfg.table, 1).catch(async (err) => {
      if (err instanceof TrackerAuthError) throw err;
      cfg.table = "incident";
      await Sn.listRecent(cfg, cfg.table, 1);
    });
  } catch (err) {
    connectFailed("servicenow", err instanceof TrackerAuthError ? "auth" : "unreachable", { workspaceId: s.workspace.id, err });
    if (err instanceof TrackerAuthError) return { ok: false, error: "tracker_rejected" };
    log.warn("servicenow connect failed", { scope: "crumb/trackers", workspaceId: s.workspace.id, err: String(err) });
    return { ok: false, error: "tracker_unreachable" };
  }
  await saveTrackers(s.workspace.id, { ...(s.workspace.trackers ?? {}), servicenow: cfg });
  await auditAs(s.workspace.id, s.user, { action: "tracker.connected", target: { type: "integration", label: `ServiceNow (${instance})` } });
  revalidatePath("/settings", "layout");
  return { ok: true };
}

// Linked tickets stay on their requests (with their last status) but stop
// syncing. Connecting the same org or instance again picks them back up.
export async function disconnectTracker(kind: TrackerKind): Promise<TrackerResult> {
  const s = await adminSession(false);
  if (!s.ok) return s;
  const next: TrackerConfig = { ...(s.workspace.trackers ?? {}) };
  if (kind === "azure_devops") next.azureDevops = null;
  else next.servicenow = null;
  await db.update(workspaces).set({ trackers: next }).where(eq(workspaces.id, s.workspace.id));
  await auditAs(s.workspace.id, s.user, {
    action: "tracker.disconnected",
    target: { type: "integration", label: kind === "azure_devops" ? "Azure DevOps" : "ServiceNow" },
  });
  revalidatePath("/settings", "layout");
  return { ok: true };
}

// ServiceNow > Customer cases: file feedback from CSM cases picked by an
// encoded query. One read checks the query (and that the user can see the
// case table) before it is saved. startDays: how far back the first read goes.
export async function saveServicenowCases(input: { on: boolean; query: string; startDays: number }): Promise<TrackerResult> {
  const s = await adminSession();
  if (!s.ok) return s;
  const sn = s.workspace.trackers?.servicenow;
  if (!sn || sn.brokenAt) return { ok: false, error: "servicenow_not_connected" };
  const query = (input.query ?? "").trim();
  if (query.length > 500 || /[\r\n]/.test(query)) return { ok: false, error: "csm_bad_query" };
  if (input.on) {
    try {
      await Sn.listCases(sn, query, null, 0, 1);
    } catch (err) {
      if (err instanceof TrackerAuthError) return { ok: false, error: "tracker_rejected" };
      log.warn("servicenow case query failed", { scope: "crumb/servicenow", workspaceId: s.workspace.id, err: String(err) });
      return { ok: false, error: / 400 /.test(String(err)) ? "csm_bad_query" : "csm_unreachable" };
    }
  }
  const days = [0, 7, 30].includes(input.startDays) ? input.startDays : 0;
  const prev = sn.csm;
  // The first time it goes on, or with a new start: read from that moment on.
  const restart = input.on && (!prev?.on || prev.query !== query || days > 0);
  const cursor = restart
    ? new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19).replace("T", " ")
    : prev?.cursor ?? null;
  await saveTrackers(s.workspace.id, {
    ...(s.workspace.trackers ?? {}),
    servicenow: { ...sn, csm: { on: input.on, query, cursor, filed: prev?.filed ?? 0, lastAt: prev?.lastAt ?? null } },
  });
  await auditAs(s.workspace.id, s.user, {
    action: "tracker.cases_updated",
    target: { type: "integration", label: `ServiceNow cases ${input.on ? "on" : "off"}` },
  });
  revalidatePath("/settings", "layout");
  return { ok: true };
}
