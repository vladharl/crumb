import Link from "next/link";
import { Card, CardHead, Ic, StatusPill, TypeChip } from "@crumb/ui";
import type { Status, TypeKind } from "@crumb/ui";
import { db, accountUsers, items, initiatives } from "@crumb/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { ageFrom, getActiveSession } from "@/lib/server";
import { InitiativeChip } from "../../initiatives/InitiativeChip";

const GRID = "60px minmax(0, 1fr) 110px 40px";

// The newest few; the inbox, filtered to the account, has the rest.
const SHOWN = 20;

const main = alias(items, "main");

async function loadFeedback(workspaceId: string, accountId: string) {
  // A request merged into another one counts as that one, so two of theirs in
  // one group are a single row, with the group's status. The numbers above
  // count the same way.
  const where = and(eq(items.workspaceId, workspaceId), eq(items.accountId, accountId), sql`NOT EXISTS (
    SELECT 1 FROM items o WHERE o.account_id = items.account_id AND COALESCE(o.merged_into_id, o.id) = COALESCE(items.merged_into_id, items.id)
      AND ((o.merged_into_id IS NOT NULL)::int, o.seq) < ((items.merged_into_id IS NOT NULL)::int, items.seq))`);
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: items.id,
        shortId: items.shortId,
        title: items.title,
        type: items.type,
        status: main.status,
        createdAt: items.createdAt,
        submitterName: accountUsers.name,
        initiativeId: main.initiativeId,
        initiativeName: initiatives.name,
        initiativeColor: initiatives.color,
      })
      .from(items)
      .innerJoin(accountUsers, eq(accountUsers.id, items.submitterId))
      .innerJoin(main, eq(main.id, sql`COALESCE(${items.mergedIntoId}, ${items.id})`))
      .leftJoin(initiatives, eq(initiatives.id, main.initiativeId))
      .where(where)
      .orderBy(desc(items.createdAt))
      .limit(SHOWN),
    db.select({ total: sql<number>`COUNT(*)::int` }).from(items).where(where),
  ]);
  return { rows, total };
}

export async function AccountFeedbackTile({ accountId }: { accountId: string }) {
  const { workspace } = await getActiveSession();
  const { rows: feedback, total } = await loadFeedback(workspace.id, accountId);

  return (
    <Card>
      <CardHead
        title={`Requests · ${total}`}
        after={total > 0 && (
          <Link href={`/inbox?tab=all&account=${accountId}`} className="rd-openthread">
            {total > SHOWN ? "View all in inbox" : "View in inbox"}
            <Ic.chevR style={{ width: 11, height: 11 }} />
          </Link>
        )}
      />
      <div className="list embed-stack">
        {feedback.length === 0 && (
          <div className="card-body">
            <p className="text-sm muted" style={{ margin: 0 }}>No requests yet.</p>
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
            {/* The card is half a page wide: the title gets the room, the rest
                sits under it. */}
            <span className="col gap-1 stack-full" style={{ minWidth: 0 }}>
              <span className="fw-med truncate">{it.title}</span>
              <span className="row gap-2 text-xs muted" style={{ flexWrap: "wrap", minWidth: 0 }}>
                <TypeChip type={it.type as TypeKind} />
                {it.submitterName}
                {it.initiativeId && (
                  <InitiativeChip
                    initiative={{
                      id: it.initiativeId,
                      shortId: "",
                      name: it.initiativeName ?? "",
                      color: it.initiativeColor,
                      status: "",
                    }}
                  />
                )}
              </span>
            </span>
            <StatusPill status={it.status as Status} plain={it.status === "open"} />
            <span className="text-xs muted mono">{ageFrom(it.createdAt)}</span>
          </Link>
        ))}
      </div>
    </Card>
  );
}
