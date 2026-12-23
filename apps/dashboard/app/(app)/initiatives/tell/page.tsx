import Link from "next/link";
import { Card, CardHead, PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { formatDate } from "@/lib/timefmt";
import { toldRequests, untoldRequests } from "@/lib/items/untold";
import { Info } from "../../insights/charts";
import { TellRow } from "./TellRow";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tell customers" };

// The last step of a request: what shipped, and who still has to hear it.
export default async function TellCustomers() {
  const { workspace, user } = await getActiveSession();
  const canTell = (user.role === "admin" || user.role === "pm") && !isDemo(workspace);
  const [untold, told] = await Promise.all([untoldRequests(workspace.id), toldRequests(workspace.id)]);
  return (
    <>
      <PageHead
        title={<>Tell customers <Info label="How telling customers works">Crumb emails the people it may email. For someone who asked in another tool, open the request and answer them there.</Info></>}
        actions={<Link href="/notices" className="btn">Message many customers</Link>}
      />
      <Card>
        <CardHead title={untold.rows.length ? `Shipped, not told yet · ${untold.rows.length}${untold.more ? "+" : ""}` : "Shipped, not told yet"} />
        {untold.rows.length === 0
          ? <div className="card-body"><p className="text-sm muted" style={{ margin: 0 }}>Everyone has heard back.</p></div>
          : <div>{untold.rows.map((r) => <TellRow key={r.shortId} {...r} canTell={canTell} />)}</div>}
      </Card>
      {told.length > 0 && (
        <Card>
          <CardHead title="Told" />
          <div>
            {told.map((t) => (
              <div key={t.shortId} className="tell-row">
                <span className="col" style={{ minWidth: 0 }}>
                  <Link href={`/thread/${t.shortId}`} className="text-sm fw-med">{t.title}</Link>
                  <span className="text-xs muted">{t.n} {t.n === 1 ? "person" : "people"}</span>
                </span>
                <span className="text-xs muted">{formatDate(t.at)}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}
