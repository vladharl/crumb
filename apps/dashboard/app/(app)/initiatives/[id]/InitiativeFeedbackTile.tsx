import { may } from "@/lib/permissions";
import Link from "next/link";
import { Card, CardHead, StatusPill, TypeChip } from "@crumb/ui";
import type { Status, TypeKind } from "@crumb/ui";
import { ageFrom, getActiveSession } from "@/lib/server";
import { AddItemsButton } from "./AddItemsButton";
import { loadFeedback } from "./load";

const GRID = "64px 86px 1fr 140px 110px 90px 56px";

export async function InitiativeFeedbackTile({ id }: { id: string }) {
  const { workspace, user } = await getActiveSession();
  const feedback = await loadFeedback(workspace.id, id);
  const total = feedback.length;
  const canManage = may(user, "roadmap.edit");

  return (
    <Card style={{ padding: 0 }}>
      <CardHead title={`Feedback · ${total}`} after={canManage ? <AddItemsButton initiativeId={id} /> : null} />
      <div className="list embed-stack">
        {feedback.length === 0 && (
          <div className="card-body">
            <p className="text-sm muted" style={{ margin: 0 }}>
              No requests yet.
            </p>
          </div>
        )}
        {feedback.map(it => (
          <Link
            key={it.id}
            href={`/thread/${it.shortId}`}
            className="list-row"
            style={{ gridTemplateColumns: GRID }}
          >
            <span className="text-2xs mono muted">{it.shortId}</span>
            <span><TypeChip type={it.type as TypeKind} /></span>
            <span className="fw-med truncate">{it.title}</span>
            <span className="text-xs muted truncate">{it.accountName}</span>
            <StatusPill status={it.status as Status} plain={it.status === "open"} />
            <span className="text-xs muted">{it.submitterName}</span>
            <span className="text-xs muted mono">{ageFrom(it.createdAt)}</span>
          </Link>
        ))}
      </div>
    </Card>
  );
}
