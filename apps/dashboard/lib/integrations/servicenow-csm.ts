import "server-only";
import { and, eq, isNotNull, like } from "drizzle-orm";
import { db, inboundCaptures, workspaces, type TrackerConfig, type Workspace } from "@crumb/db";
import * as Sn from "@/lib/integrations/servicenow";
import { ingestRecord, type IngestOutcome } from "@/lib/feedback/ingest";
import { integrationsAllowed } from "@/lib/entitlements";

// Two-way ServiceNow CSM, on the ServiceNow connection a workspace already has
// for tickets (Settings > Integrations > ServiceNow > Customer cases):
//
//   in:  every 15 minutes (the tracker sweep), cases changed since the last
//        read that match the admin's encoded query go through the same
//        Autopilot gate as Zendesk tickets: filed, folded into an existing
//        request, held for review, or dropped as not feedback.
//   out: a case that became (or joined) a request is linked to it. Crumb adds
//        a work note on the case then, and on every status change after.
//
// The case link is marked project "csm": the tracker sweep never moves the
// request when the case closes (a closed case is not a shipped feature), and
// no evidence note (counts, ARR) goes on a customer's case.

import { linkCsmCapture } from "@/lib/integrations/servicenow-link";

export { CSM_PROJECT } from "@/lib/integrations/servicenow-link";
const PAGES_PER_RUN = 10;
// Encoded-query date values may be read in the API user's time zone, so each
// run reaches back 14 hours past the cursor. Cases already read are skipped.
const OVERLAP_MS = 14 * 3600_000;

type SnLive = NonNullable<TrackerConfig["servicenow"]>;

export function csmOn(c: TrackerConfig | null | undefined): c is TrackerConfig & { servicenow: SnLive & { csm: NonNullable<SnLive["csm"]> } } {
  return !!c?.servicenow && !c.servicenow.brokenAt && !!c.servicenow.csm?.on;
}

// "2026-12-21 05:00:00" ± ms, in the same format.
export function snTime(d: Date): string {
  return d.toISOString().slice(0, 19).replace("T", " ");
}
export function sinceFor(cursor: string | null | undefined, now = new Date()): string {
  const t = cursor ? Date.parse(cursor.replace(" ", "T") + "Z") : NaN;
  // No cursor yet: start at the moment the admin turned it on (set by the action).
  return snTime(new Date((Number.isFinite(t) ? t : now.getTime()) - OVERLAP_MS));
}

export function caseRecord(c: Sn.SnCase) {
  return {
    externalId: c.sysId,
    authorEmail: c.contactEmail,
    authorName: c.contactName,
    subject: c.title || null,
    text: [c.title, c.description].filter(Boolean).join("\n\n"),
    url: c.url,
    occurredAt: c.updatedOn ? new Date(c.updatedOn.replace(" ", "T") + "Z") : null,
    raw: { number: c.number, table: Sn.CASE_TABLE, sysId: c.sysId, state: c.state },
    ...(c.account ? { accountName: c.account } : {}),
  };
}

export async function syncCsm(ws: Workspace): Promise<IngestOutcome & { read: number }> {
  const out = { promoted: 0, attached: 0, held: 0, dropped: 0, skipped: 0, read: 0 };
  const t = ws.trackers;
  if (!csmOn(t) || !integrationsAllowed(ws)) return out;
  const sn = t.servicenow;
  const since = sinceFor(sn.csm.cursor);
  let newest = sn.csm.cursor ?? null;
  for (let page = 0; page < PAGES_PER_RUN; page++) {
    const cases = await Sn.listCases(sn, sn.csm.query, since, page * 100);
    for (const c of cases) {
      out.read++;
      if (!newest || c.updatedOn > newest) newest = c.updatedOn;
      const rec = caseRecord(c);
      if (!rec.text.trim()) { out.skipped++; continue; }
      const r = await ingestRecord(ws, "servicenow", rec);
      for (const k of ["promoted", "attached", "held", "dropped", "skipped"] as const) out[k] += r[k];
      // Filed or folded in by Autopilot: link the case now. (A held case links
      // when someone accepts it, in captures/actions.ts.)
      if (r.promoted || r.attached) {
        const caps = await db
          .select({ itemId: inboundCaptures.createdItemId, rawMeta: inboundCaptures.rawMeta })
          .from(inboundCaptures)
          .where(and(
            eq(inboundCaptures.workspaceId, ws.id), eq(inboundCaptures.source, "servicenow"),
            like(inboundCaptures.externalId, `${c.sysId}#%`), eq(inboundCaptures.status, "accepted"), isNotNull(inboundCaptures.createdItemId),
          ));
        for (const cap of caps) await linkCsmCapture(ws.id, cap.itemId!, cap.rawMeta).catch(() => undefined);
      }
    }
    if (cases.length < 100) break;
  }
  // Brought in: filed, folded into a request, or waiting in review.
  const filed = (sn.csm.filed ?? 0) + out.promoted + out.attached + out.held;
  // Re-read the row: a settings save during the run must not be undone.
  const [row] = await db.select({ trackers: workspaces.trackers }).from(workspaces).where(eq(workspaces.id, ws.id)).limit(1);
  const cur = row?.trackers?.servicenow;
  if (cur?.csm) {
    await db.update(workspaces).set({
      trackers: { ...row!.trackers, servicenow: { ...cur, csm: { ...cur.csm, cursor: newest, filed, lastAt: new Date().toISOString() } } },
    }).where(eq(workspaces.id, ws.id));
  }
  return out;
}
