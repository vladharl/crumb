import { may } from "@/lib/permissions";
import { targetText } from "@/lib/roadmap-timeline";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Card, PageHead, Pill, STATUS_LABELS } from "@crumb/ui";
import { db, workspaceUsers } from "@crumb/db";
import { asc, eq } from "drizzle-orm";
import { getActiveSession } from "@/lib/server";
import { usageAnalyticsAllowed } from "@/lib/entitlements";
import { knownEventNames } from "@/lib/usage/signals";
import { InitiativeStatusPill } from "../InitiativeChip";
import type { BoardCol } from "../columns";
import { EditPanel } from "./EditPanel";
import { loadHeader } from "./load";

export async function InitiativeHeaderTile({ id }: { id: string }) {
  const { workspace, user } = await getActiveSession();
  const data = await loadHeader(workspace.id, id);
  if (!data) notFound();
  const canManage = may(user, "roadmap.edit");
  const { initiative, stats, total } = data;

  // Teammates who can own this initiative — populates the owner picker.
  const members = canManage
    ? await db
        .select({ id: workspaceUsers.id, name: workspaceUsers.name })
        .from(workspaceUsers)
        .where(eq(workspaceUsers.workspaceId, workspace.id))
        .orderBy(asc(workspaceUsers.name))
    : [];

  // Suggestions for the "tracked events" picker: event names this workspace has
  // actually emitted. Only fetched for editors with the analytics entitlement;
  // empty otherwise (the field stays free-text so you can pre-name an event a
  // not-yet-shipped feature will emit).
  const eventOptions = canManage && usageAnalyticsAllowed(workspace)
    ? await knownEventNames(workspace.id)
    : [];

  return (
    <>
      <PageHead
        crumb={<Link href="/initiatives" style={{ color: "inherit" }}>Roadmap items</Link>}
        title={initiative.name}
        lede={initiative.description ?? undefined}
        actions={
          <EditPanel
            initiative={{
              id: initiative.id,
              name: initiative.name,
              description: initiative.description,
              internalNotes: initiative.internalNotes,
              status: initiative.status,
              color: initiative.color,
              ownerWorkspaceUserId: initiative.ownerWorkspaceUserId,
              trackedEventNames: initiative.trackedEventNames,
              roadmapColumn: (initiative.roadmapColumn as BoardCol | null) ?? null,
              isPublic: initiative.isPublic,
              targetQuarter: initiative.targetQuarter,
              targetDate: initiative.targetDate?.toISOString().slice(0, 10) ?? null,
              confidence: initiative.confidence,
              followers: initiative.followers,
            }}
            members={members}
            eventOptions={eventOptions}
            canManage={canManage}
          />
        }
      />

      <Card>
        <div className="card-body row gap-5" style={{ alignItems: "center", flexWrap: "wrap" }}>
          {initiative.color && (
            <span
              aria-hidden
              style={{
                width: 44, height: 44, borderRadius: "50%",
                background: initiative.color, flexShrink: 0,
                border: "1px solid var(--line)",
              }}
            />
          )}
          <div className="col gap-2 grow" style={{ minWidth: 220 }}>
            <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
              <span className="mono text-xs muted">{initiative.shortId}</span>
              <InitiativeStatusPill status={initiative.status} />
              {initiative.status !== "shipped" && (initiative.targetDate || initiative.targetQuarter) && <Pill>{targetText(initiative.targetDate?.toISOString().slice(0, 10) ?? null, initiative.targetQuarter).text}</Pill>}
              {initiative.ownerName && <Pill>Owner · {initiative.ownerName}</Pill>}
            </div>
            <div className="text-sm muted">
              {total} {total === 1 ? "request" : "requests"}.
            </div>
          </div>
          <div className="row gap-6 hero-stats" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
            {[
              // statusMix buckets: the first two hold two statuses each.
              [stats.open,     "Open / In review"] as const,
              [stats.progress, "Planned / In progress"] as const,
              [stats.shipped,  STATUS_LABELS.shipped] as const,
              // Closed without shipping: declined, duplicate, or closed by the customer.
              [stats.declined + stats.otherClosed, "Closed"] as const,
              // Set aside is paused, not closed: the loop is still open.
              [stats.deferred, STATUS_LABELS.deferred] as const,
            ].filter(([n]) => n > 0).map(([n, l]) => (
              <div key={l} className="kpi" style={{ alignItems: "center" }}>
                <span className="num">{n}</span>
                <span className="lbl">{l}</span>
              </div>
            ))}
          </div>
        </div>
      </Card>
    </>
  );
}
