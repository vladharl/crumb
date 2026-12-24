import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { Card, CardHead } from "@crumb/ui";
import { db, accounts, items, statusEvents } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { CopySnippetButton } from "../../settings/install/CopySnippetButton";

const DAYS = 90;

// A loop recap to paste into a renewal or QBR email: what this account asked
// for that shipped in the last 90 days, and what is in progress or planned.
// Copy only; Crumb sends nothing. Hidden when there is nothing to say.
export async function AccountRecapTile({ accountId }: { accountId: string }) {
  const { workspace } = await getActiveSession();
  const since = new Date(Date.now() - DAYS * 86_400_000);
  const mine = and(eq(items.workspaceId, workspace.id), eq(items.accountId, accountId));
  const [[account], shipped, moving] = await Promise.all([
    db.select({ name: accounts.name }).from(accounts)
      .where(and(eq(accounts.workspaceId, workspace.id), eq(accounts.id, accountId))).limit(1),
    db.selectDistinct({ id: items.id, title: items.title }).from(items)
      .innerJoin(statusEvents, eq(statusEvents.itemId, items.id))
      .where(and(mine, eq(items.status, "shipped"), eq(statusEvents.toStatus, "shipped"), gte(statusEvents.at, since))),
    db.select({ title: items.title, status: items.status }).from(items)
      .where(and(mine, inArray(items.status, ["progress", "planned"])))
      .orderBy(desc(items.createdAt)).limit(20),
  ]);
  if (!account || (shipped.length === 0 && moving.length === 0)) return null;

  const section = (label: string, titles: string[]) =>
    titles.length ? `${label} (${titles.length}):\n${titles.map((t) => `- ${t}`).join("\n")}` : "";
  const text = [
    `Here is where ${account.name}'s requests stand:`,
    section(`Shipped in the last ${DAYS} days`, shipped.map((s) => s.title)),
    section("In progress", moving.filter((m) => m.status === "progress").map((m) => m.title)),
    section("Planned", moving.filter((m) => m.status === "planned").map((m) => m.title)),
  ].filter(Boolean).join("\n\n");

  return (
    <Card>
      <CardHead title="Update to send" after={<CopySnippetButton snippet={text} label="Copy update" />} />
      <div className="card-body">
        <pre className="text-sm" style={{ margin: 0, whiteSpace: "pre-wrap", fontFamily: "inherit" }}>{text}</pre>
      </div>
    </Card>
  );
}
