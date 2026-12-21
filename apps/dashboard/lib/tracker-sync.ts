import "server-only";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db, itemTickets, workspaces, type TrackerConfig } from "@crumb/db";
import * as Ado from "./integrations/azure-devops";
import * as Sn from "./integrations/servicenow";
import { TrackerAuthError, markBroken, type TrackerKind } from "./integrations/trackers";
import { syncExternalStatus, type TicketInput } from "./item-tickets";
import { statusLabel } from "@crumb/ui";
import { log } from "./log";
import { CSM_PROJECT } from "./integrations/servicenow-link";

// Azure DevOps and ServiceNow, next to Linear, Jira and GitHub: create or link
// a ticket from a request, keep its status in Crumb (a sweep every 15
// minutes: neither sends Crumb webhooks without an admin setting one up on
// their side), push Crumb's status when two-way push is on, and keep the
// evidence note current.

export type TrackerProvider = TrackerKind;
export const TRACKERS: TrackerProvider[] = ["azure_devops", "servicenow"];
export const isTracker = (p: string): p is TrackerProvider => (TRACKERS as string[]).includes(p);

type Cat = "todo" | "doing" | "done" | "canceled";
// Canceled counts as done for "engineering finished", as Linear's canceled does.
const stored = (c: Cat | null) => (c === "canceled" ? "done" : c);

const live = (c: TrackerConfig | null | undefined) => ({
  ado: c?.azureDevops && !c.azureDevops.brokenAt ? c.azureDevops : null,
  sn: c?.servicenow && !c.servicenow.brokenAt ? c.servicenow : null,
});

export function trackersConnected(c: TrackerConfig | null | undefined): TrackerProvider[] {
  const l = live(c);
  return [...(l.ado ? ["azure_devops" as const] : []), ...(l.sn ? ["servicenow" as const] : [])];
}

async function guard<T>(workspaceId: string, f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (err) {
    if (err instanceof TrackerAuthError) await markBroken(workspaceId, err.tracker);
    throw err;
  }
}

// Where a new ticket can go: Azure DevOps projects, ServiceNow tables.
export async function trackerTargets(workspaceId: string, c: TrackerConfig | null | undefined, p: TrackerProvider) {
  const l = live(c);
  if (p === "azure_devops") {
    if (!l.ado) return null;
    const projects = await guard(workspaceId, () => Ado.listProjects(l.ado!));
    return { targets: projects.map(x => ({ id: x.name, label: x.name })), defaultTarget: l.ado.project };
  }
  if (!l.sn) return null;
  return { targets: Sn.SN_TABLES.map(t => ({ id: t.id, label: `${t.label} (${t.id})` })), defaultTarget: l.sn.table };
}

export async function createTrackerTicket(
  workspaceId: string, c: TrackerConfig | null | undefined, p: TrackerProvider,
  target: string | null, title: string, description: string,
): Promise<TicketInput | null> {
  const l = live(c);
  if (p === "azure_devops") {
    if (!l.ado) return null;
    const w = await guard(workspaceId, () => Ado.createWorkItem(l.ado!, target || l.ado!.project, l.ado!.type, title, description));
    return { provider: p, key: w.key, uid: Ado.adoUid(l.ado, w.id), url: w.url, status: w.state, statusCategory: "todo", project: w.project };
  }
  if (!l.sn) return null;
  const table = Sn.cleanSnTable(target) ?? l.sn.table;
  const r = await guard(workspaceId, () => Sn.createRecord(l.sn!, table, title, description));
  return { provider: p, key: r.number, uid: Sn.snUid(l.sn, table, r.sysId), url: r.url, status: r.state, statusCategory: stored(Sn.snCategory(r)), project: table };
}

// A pasted link or key on a connected tracker, or null when it isn't one.
export async function fetchTrackerRef(workspaceId: string, c: TrackerConfig | null | undefined, ref: string): Promise<TicketInput | "not_found" | null> {
  const l = live(c);
  if (l.ado) {
    const id = Ado.parseAdoRef(ref, l.ado.org);
    if (id && (/_workitems|^AB#/i.test(ref.trim()) || !l.sn)) {
      const w = await guard(workspaceId, () => Ado.getWorkItem(l.ado!, id));
      if (!w) return "not_found";
      const states = await Ado.listStates(l.ado, w.project, w.type).catch(() => []);
      const cat = states.find(s => s.name === w.state)?.category ?? null;
      return { provider: "azure_devops", key: w.key, uid: Ado.adoUid(l.ado, w.id), url: w.url, status: w.state, statusCategory: stored(cat), project: w.project };
    }
  }
  if (l.sn) {
    const s = Sn.parseSnRef(ref, l.sn.instance);
    if (s) {
      const table = s.table ?? (s.number ? Sn.snTableForNumber(s.number) : null) ?? l.sn.table;
      const r = await guard(workspaceId, () => (s.sysId ? Sn.getRecord(l.sn!, table, s.sysId) : Sn.findByNumber(l.sn!, table, s.number!)));
      if (!r) return "not_found";
      return { provider: "servicenow", key: r.number, uid: Sn.snUid(l.sn, table, r.sysId), url: r.url, status: r.state, statusCategory: stored(Sn.snCategory(r)), project: table };
    }
  }
  return null;
}

export async function recentTrackerTickets(c: TrackerConfig | null | undefined, p: TrackerProvider, target: string) {
  const l = live(c);
  if (p === "azure_devops" && l.ado) return Ado.listRecent(l.ado, target);
  if (p === "servicenow" && l.sn) return Sn.listRecent(l.sn, Sn.cleanSnTable(target) ?? l.sn.table);
  return [];
}

const adoId = (uid: string | null, key: string) => Number((uid ?? "").split(":")[1] ?? key.replace(/^AB#/, ""));
const snParts = (uid: string | null) => {
  const [, table, sysId] = (uid ?? "").split(":");
  return table && sysId ? { table, sysId } : null;
};

// Crumb status → tracker, when two-way push is on. Azure DevOps moves the work
// item to the state the connection mapped from its categories. ServiceNow
// tables each have their own state choices, so Crumb adds a work note there
// instead of moving the record.
export async function pushTrackerStatus(workspaceId: string, c: TrackerConfig | null | undefined, itemId: string, status: string): Promise<void> {
  const l = live(c);
  const rows = await db.select().from(itemTickets)
    .where(and(eq(itemTickets.itemId, itemId), inArray(itemTickets.provider, TRACKERS)));
  for (const t of rows) {
    try {
      if (t.provider === "azure_devops" && l.ado) {
        const project = t.project ?? l.ado.project;
        let map = l.ado.states?.[project];
        if (!map) {
          // First push into this project: learn its states once and keep them.
          map = await adoStateMap(l.ado, project).catch(() => ({}));
          l.ado.states = { ...(l.ado.states ?? {}), [project]: map };
          await saveTrackers(workspaceId, { ...c, azureDevops: l.ado });
        }
        const target = map[status];
        if (target && t.status !== target) await guard(workspaceId, () => Ado.setState(l.ado!, adoId(t.ticketUid, t.ticketKey), target));
      } else if (t.provider === "servicenow" && l.sn && t.project !== CSM_PROJECT) {
        const p = snParts(t.ticketUid);
        if (p) await guard(workspaceId, () => Sn.addWorkNote(l.sn!, p.table, p.sysId, `Crumb: the request is now ${statusLabel(status)}.`));
      }
    } catch (err) {
      log.warn("tracker push failed", { scope: "crumb/trackers", workspaceId, key: t.ticketKey, err: String(err) });
    }
  }
}

// A ServiceNow customer case that became this request gets a work note on
// each status change while Customer cases is on, whatever the ticket-sync
// push setting says (that setting is about the team's own tickets).
export async function pushCaseStatus(workspaceId: string, c: TrackerConfig | null | undefined, itemId: string, status: string): Promise<void> {
  const l = live(c);
  if (!l.sn || !c?.servicenow?.csm?.on) return;
  const rows = await db.select().from(itemTickets).where(and(
    eq(itemTickets.itemId, itemId), eq(itemTickets.provider, "servicenow"), eq(itemTickets.project, CSM_PROJECT),
  ));
  for (const t of rows) {
    const p = snParts(t.ticketUid);
    if (!p) continue;
    try {
      await guard(workspaceId, () => Sn.addWorkNote(l.sn!, p.table, p.sysId, `Crumb: the feedback is now ${statusLabel(status)}.`));
    } catch (err) {
      log.warn("case note failed", { scope: "crumb/servicenow", workspaceId, key: t.ticketKey, err: String(err) });
    }
  }
}

// The evidence note. Azure DevOps comments can be edited, so one comment
// stays current. ServiceNow work notes can't, so a new one goes only when the
// text changed. Returns the comment id to store.
export async function upsertTrackerEvidence(
  c: TrackerConfig | null | undefined,
  t: { provider: string; ticketKey: string; ticketUid: string | null; project: string | null },
  commentId: string | null, text: string,
): Promise<string | null> {
  const l = live(c);
  if (t.provider === "azure_devops" && l.ado) {
    return Ado.upsertComment(l.ado, t.project ?? l.ado.project, adoId(t.ticketUid, t.ticketKey), commentId, text);
  }
  const p = snParts(t.ticketUid);
  if (t.provider === "servicenow" && l.sn && p) {
    // Work notes are plain text: no Markdown bold.
    await Sn.addWorkNote(l.sn, p.table, p.sysId, text.replace(/\*\*(.+?)\*\*/g, "$1"));
    return "work_notes";
  }
  return null;
}

// The 15-minute sweep: every linked Azure DevOps and ServiceNow ticket, read
// in batches, and fed through the same status path the tracker webhooks use.
export async function sweepTrackers(): Promise<{ workspaces: number; checked: number; moved: number; cases: number }> {
  const ws = await db.select({ id: workspaces.id, trackers: workspaces.trackers }).from(workspaces).where(isNotNull(workspaces.trackers));
  let checked = 0, moved = 0, cases = 0;
  for (const w of ws) {
    const l = live(w.trackers);
    if (!l.ado && !l.sn) continue;
    const rows = await db.select().from(itemTickets)
      .where(and(eq(itemTickets.workspaceId, w.id), inArray(itemTickets.provider, TRACKERS)));
    try {
      if (l.ado) {
        const mine = rows.filter(r => r.provider === "azure_devops" && (r.ticketUid ?? "").startsWith(`${l.ado!.org.toLowerCase()}:`));
        const items = await guard(w.id, () => Ado.getWorkItems(l.ado!, [...new Set(mine.map(r => adoId(r.ticketUid, r.ticketKey)))]));
        const states = new Map<string, Array<{ name: string; category: Cat | null }>>();
        for (const it of items) {
          checked++;
          const k = `${it.project}|${it.type}`;
          if (!states.has(k)) states.set(k, await Ado.listStates(l.ado, it.project, it.type).catch(() => []));
          const uid = Ado.adoUid(l.ado, it.id);
          if (mine.every(r => r.ticketUid !== uid || r.status === it.state)) continue;
          const cat = stored(states.get(k)!.find(s => s.name === it.state)?.category ?? null);
          await syncExternalStatus(and(eq(itemTickets.workspaceId, w.id), eq(itemTickets.provider, "azure_devops"), eq(itemTickets.ticketUid, uid)), it.state,
            { uid, key: it.key, url: it.url, statusCategory: cat, project: it.project });
          moved++;
        }
      }
    } catch (err) {
      log.warn("tracker sweep failed", { scope: "crumb/trackers", workspaceId: w.id, tracker: "azure_devops", err: String(err) });
    }
    // Each tracker on its own: one refusing its token doesn't stop the other.
    try {
      if (l.sn) {
        // A customer case linked as feedback (project "csm") never moves the
        // request: a closed case is not a shipped feature.
        const mine = rows.filter(r => r.provider === "servicenow" && r.project !== CSM_PROJECT && (r.ticketUid ?? "").startsWith(`${l.sn!.instance}:`));
        const byTable = new Map<string, string[]>();
        for (const r of mine) { const p = snParts(r.ticketUid); if (p) byTable.set(p.table, [...(byTable.get(p.table) ?? []), p.sysId]); }
        for (const [table, ids] of byTable) {
          const recs = await guard(w.id, () => Sn.getRecords(l.sn!, table, [...new Set(ids)]));
          for (const r of recs) {
            checked++;
            const uid = Sn.snUid(l.sn, table, r.sysId);
            if (mine.every(x => x.ticketUid !== uid || x.status === r.state)) continue;
            await syncExternalStatus(and(eq(itemTickets.workspaceId, w.id), eq(itemTickets.provider, "servicenow"), eq(itemTickets.ticketUid, uid)), r.state,
              { uid, key: r.number, url: r.url, statusCategory: stored(Sn.snCategory(r)), project: table });
            moved++;
          }
        }
      }
    } catch (err) {
      log.warn("tracker sweep failed", { scope: "crumb/trackers", workspaceId: w.id, tracker: "servicenow", err: String(err) });
    }
    // Customer cases → feedback, when the admin turned it on. Loaded here, not
    // imported above: the feedback gate it runs reaches back into this module.
    if (l.sn && w.trackers?.servicenow?.csm?.on) {
      try {
        const { syncCsm } = await import("./integrations/servicenow-csm");
        const [full] = await db.select().from(workspaces).where(eq(workspaces.id, w.id)).limit(1);
        if (full) {
          const r = await guard(w.id, () => syncCsm(full));
          cases += r.read;
        }
      } catch (err) {
        log.warn("servicenow case pull failed", { scope: "crumb/servicenow", workspaceId: w.id, err: String(err) });
      }
    }
  }
  return { workspaces: ws.length, checked, moved, cases };
}

// Azure DevOps: Crumb status → state name, from the type's state categories,
// per project (the default at connect, others on their first push).
export async function adoStateMap(cfg: Ado.AdoConfig, project: string): Promise<Record<string, string>> {
  const states = await Ado.listStates(cfg, project, cfg.type);
  const first = (cat: Cat) => states.find(s => s.category === cat)?.name;
  const out: Record<string, string> = {};
  const planned = first("todo"), progress = first("doing"), done = first("done"), removed = first("canceled");
  if (planned) out.planned = planned;
  if (progress) out.progress = progress;
  if (done) out.shipped = done;
  if (removed) out.declined = removed;
  return out;
}

// The default project (Azure DevOps) or table (ServiceNow) for new tickets.
export async function setTrackerDefault(
  workspaceId: string, c: TrackerConfig | null | undefined, p: TrackerProvider, target: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const l = live(c);
  if (p === "azure_devops") {
    if (!l.ado) return { ok: false, error: "azure_devops_not_connected" };
    const projects = await guard(workspaceId, () => Ado.listProjects(l.ado!)).catch(() => null);
    if (projects && !projects.some(x => x.name === target)) return { ok: false, error: "project_not_found" };
    const states = l.ado.states?.[target] ? l.ado.states : { ...(l.ado.states ?? {}), [target]: await adoStateMap(l.ado, target).catch(() => ({})) };
    await saveTrackers(workspaceId, { ...c, azureDevops: { ...l.ado, project: target, states } });
    return { ok: true };
  }
  if (!l.sn) return { ok: false, error: "servicenow_not_connected" };
  const table = Sn.cleanSnTable(target);
  if (!table) return { ok: false, error: "project_not_found" };
  await saveTrackers(workspaceId, { ...c, servicenow: { ...l.sn, table } });
  return { ok: true };
}

export async function saveTrackers(workspaceId: string, next: TrackerConfig): Promise<void> {
  await db.update(workspaces).set({ trackers: next }).where(eq(workspaces.id, workspaceId));
}
