import Link from "next/link";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Card, CardHead, PageHead } from "@crumb/ui";
import { accounts, db, items } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { may } from "@/lib/permissions";
import { DeletePicked } from "./DeletePicked";

export const dynamic = "force-dynamic";
export const metadata = { title: "Delete requests" };

// Where an admin deletes requests that an assistant listed (prepare_delete in
// lib/mcp), when they would rather do it here than let it call delete_requests.
export default async function DeleteRequests(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await props.searchParams;
  const { workspace, user } = await getActiveSession();
  const spam = q.spam === "1";
  const ids = [...new Set(String(q.ids ?? "").split(","))].filter(s => /^[A-Z]{1,8}-\d{1,9}$/.test(s)).slice(0, 50);
  const rows = ids.length === 0 ? [] : await db
    .select({ shortId: items.shortId, title: items.title, account: accounts.name, mergedCount: sql<number>`(select count(*)::int from items d where d.merged_into_id = items.id)` })
    .from(items).innerJoin(accounts, eq(accounts.id, items.accountId))
    .where(and(eq(items.workspaceId, workspace.id), inArray(items.shortId, ids)));
  const canDelete = may(user, "settings.manage") && !isDemo(workspace);
  return (
    <>
      <PageHead title={spam ? "Mark as spam" : "Delete requests"} actions={canDelete && rows.length > 0 ? <DeletePicked rows={rows} spam={spam} /> : undefined} />
      <Card>
        <CardHead title={rows.length === 1 ? "1 request" : `${rows.length} requests`} />
        {rows.length === 0
          ? <div className="card-body"><p className="text-sm muted" style={{ margin: 0 }}>These requests are gone.</p></div>
          : <div>
              {rows.map(r => (
                <div key={r.shortId} className="tell-row">
                  <span className="col" style={{ minWidth: 0 }}>
                    <Link href={`/thread/${r.shortId}`} className="text-sm fw-med">{r.title}</Link>
                    <span className="text-xs muted">{r.shortId} · {r.account}</span>
                  </span>
                </div>
              ))}
            </div>}
      </Card>
      {!canDelete && <p className="text-sm muted">Only workspace admins can do that.</p>}
    </>
  );
}
