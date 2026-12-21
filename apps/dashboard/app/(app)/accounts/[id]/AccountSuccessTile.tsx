import { and, eq } from "drizzle-orm";
import { Card, CardHead, Pill } from "@crumb/ui";
import { db, accounts } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { formatDate } from "@/lib/timefmt";

// What the customer success tools say about this account: Gainsight health,
// renewal and risk, Pendo usage and NPS. Hidden when neither has matched it.

// Gainsight scores are 0-100. Colors follow the usual thirds.
function healthVariant(n: number | null): string {
  if (n == null) return "muted";
  return n >= 70 ? "green" : n >= 40 ? "amber" : "rust";
}

// NPS answers run 0-10: 9 and up promote, 6 and below detract.
function npsVariant(n: number): string {
  return n >= 9 ? "green" : n >= 7 ? "amber" : "rust";
}

const RISKY = /risk|churn|critical|red|escalat/i;

function ago(iso: string): string {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days}d ago`;
}

export async function AccountSuccessTile({ accountId }: { accountId: string }) {
  const { workspace } = await getActiveSession();
  const [row] = await db.select({ success: accounts.success }).from(accounts)
    .where(and(eq(accounts.id, accountId), eq(accounts.workspaceId, workspace.id)));
  const gs = row?.success?.gainsight;
  const pendo = row?.success?.pendo;
  if (!gs && !pendo) return null;

  return (
    <Card>
      <CardHead title="Customer success" />
      <div className="card-body col gap-3">
        {gs && (
          <div className="col gap-2">
            <span className="eyebrow">Gainsight</span>
            <div className="row gap-2 center" style={{ flexWrap: "wrap" }}>
              <Pill variant={healthVariant(gs.health)} dot>Health {gs.health ?? gs.healthLabel ?? "unknown"}</Pill>
              {gs.risk && <Pill variant={RISKY.test(gs.risk) ? "rust" : "muted"}>{gs.risk}</Pill>}
            </div>
            {gs.renewal && <span className="text-sm">Renews {formatDate(new Date(`${gs.renewal}T00:00:00Z`))}</span>}
          </div>
        )}
        {pendo && (
          <div className="col gap-2">
            <span className="eyebrow">Pendo · 30 days</span>
            <div className="row gap-4">
              <div className="col gap-1"><span className="text-xs muted">Visitors</span><span className="text-lg">{pendo.visitors30d}</span></div>
              <div className="col gap-1"><span className="text-xs muted">Active days</span><span className="text-lg">{pendo.activeDays30d}</span></div>
              {pendo.nps != null && (
                <div className="col gap-1"><span className="text-xs muted">NPS answer</span>
                  <Pill variant={npsVariant(pendo.nps)}>{pendo.nps} / 10</Pill></div>
              )}
            </div>
            {pendo.lastVisit && <span className="text-xs muted">Last visit {ago(pendo.lastVisit)}</span>}
          </div>
        )}
      </div>
    </Card>
  );
}
