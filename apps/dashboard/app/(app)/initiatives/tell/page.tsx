import { may } from "@/lib/permissions";
import Link from "next/link";
import { Card, CardHead, PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { formatDate } from "@/lib/timefmt";
import { ticketDoneUntold, toldRequests, untoldRequests } from "@/lib/items/untold";
import { Info } from "../../insights/charts";
import { TellRow } from "./TellRow";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tell customers" };

// The last step of a request: what shipped, and who still has to hear it.
export default async function TellCustomers() {
  const { workspace, user } = await getActiveSession();
  const canTell = may(user, "roadmap.edit") && !isDemo(workspace);
  const [untold, done, told] = await Promise.all([untoldRequests(workspace.id), ticketDoneUntold(workspace.id), toldRequests(workspace.id)]);
  return (
    <>
      <PageHead
        title={<>Tell customers <Info label="How telling customers works">Crumb emails the people it may email. For someone who asked in another tool, open the request and answer them there.</Info></>}
        actions={<Link href="/notices" className="btn">Message many customers</Link>}
      />
      <Card>
        <CardHead title={untold.rows.length + done.length ? `Not told yet · ${untold.rows.length + done.length}${untold.more ? "+" : ""}` : "Not told yet"} />
        {untold.rows.length + done.length === 0
          ? <div className="card-body"><p className="text-sm muted" style={{ margin: 0 }}>Everyone has heard back.</p></div>
          : <div>
              {untold.rows.map((r) => <TellRow key={r.shortId} {...r} canTell={canTell} />)}
              {done.map((r) => (
                <div key={r.shortId} className="tell-row row-open">
                  <span className="col" style={{ minWidth: 0 }}>
                    <Link href={`/thread/${r.shortId}`} className="row-go text-sm fw-med">{r.title}</Link>
                    <span className="text-xs muted">{r.who} · {r.ticket ?? "Ticket"} is done, not marked Shipped yet</span>
                  </span>
                  <Link href={`/thread/${r.shortId}`} className="btn sm">Open request</Link>
                </div>
              ))}
            </div>}
      </Card>
      {told.length > 0 && (
        <Card>
          <CardHead title="Told" />
          <div>
            {told.map((t) => (
              <div key={t.shortId} className="tell-row row-open">
                <span className="col" style={{ minWidth: 0 }}>
                  <Link href={`/thread/${t.shortId}`} className="row-go text-sm fw-med">{t.title}</Link>
                  <span className="text-xs muted">{t.who ?? `${t.n} people`}</span>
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
