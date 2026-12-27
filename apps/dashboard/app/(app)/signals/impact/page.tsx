import Link from "next/link";
import { Card, CardHead, PageHead, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { LinkedRows } from "@/components/LinkedRows";
import { can, may } from "@/lib/permissions";
import { getPerms } from "@/lib/permissions-server";
import { formatArr } from "@/lib/priority";
import { maskOne } from "@/lib/arr-mask";
import { signalsAiReady } from "@/lib/signals/process";
import { impactReport, isSignificant, MIN_COHORT, type ImpactRow, type Outcome } from "@/lib/signals/impact";
import { ImpactPick } from "./ImpactPick";
import { OutcomeUpload } from "./OutcomeUpload";
import s from "../../automation/alerts/alerts.module.css";
import sig from "../signals.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Churn and wins" };

const pct = (r: number) => `${(r * 100).toFixed(r > 0 && r < 0.1 ? 1 : 0)}%`;

function Reading({ r, outcome }: { r: ImpactRow; outcome: Outcome }) {
  if (!r.enough) return <span className="text-xs muted">Too few to tell</span>;
  if (!isSignificant(r)) return <span className="text-xs muted">Could be chance</span>;
  const higher = r.rate > r.baseRate;
  const bad = outcome === "churn" ? higher : !higher;
  return <Pill variant={bad ? "rust" : "green"}>{higher ? "Higher" : "Lower"}</Pill>;
}

export default async function Impact(props: { searchParams?: Promise<Record<string, string | undefined>> }) {
  const searchParams = await props.searchParams;
  const { workspace, user } = await getActiveSession();
  const canEdit = may(user, "requests.edit");
  const outcome: Outcome = searchParams?.outcome === "convert" ? "convert" : "churn";
  const days = [30, 90, 180].includes(Number(searchParams?.days)) ? Number(searchParams?.days) : 90;
  const [report, perms, ai] = await Promise.all([impactReport(workspace.id, outcome, days), getPerms(), signalsAiReady(workspace)]);
  const showArr = can(perms, "arr.view");
  const money = (cents: number) => formatArr(showArr ? cents : maskOne(cents), "", "—");
  const noun = outcome === "churn" ? "churned" : "converted";
  const sources = report.outcomes.uploaded + report.outcomes.crm;
  return (
    <div className={sig.page}>
      <PageHead crumb="Reports" title="Churn and wins"
        lede={`Of the customers who raised each topic, how many ${noun} within ${days} days, against customers who wrote in but never raised it.`}
        actions={<ImpactPick outcome={outcome} days={days} />} />
      {!ai && (
        <Card><div className={s.note}>
          {process.env.NEXT_PUBLIC_CRUMB_EDITION !== "cloud"
            ? "Impact reads topics, and topics run on Crumb Cloud."
            : "Crumb AI is off for this workspace, so new feedback is not sorted into topics. An admin can turn it on in Settings."}
        </div></Card>
      )}
      <Card>
        <CardHead title={outcome === "churn" ? "Churn by topic" : "Conversion by topic"} />
        {sources === 0 ? (
          <div className={s.note}>No {outcome === "churn" ? "churn" : "conversion"} events yet. Upload them below, or connect a CRM: {outcome === "churn" ? "lost renewals count as churn" : "won new deals count as conversions"}.</div>
        ) : report.rows.length === 0 ? (
          <div className={s.note}>No topics have customers on them yet. Feedback counts when it has a customer or an email address.</div>
        ) : (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead><tr>
                <th scope="col">Topic</th>
                <th scope="col" className={s.num}>Raised it</th>
                <th scope="col" className={s.num}>{outcome === "churn" ? "Churned" : "Converted"}</th>
                <th scope="col" className={s.num}>Everyone else</th>
                <th scope="col" className={s.num}>Lift</th>
                <th scope="col" className={s.num}>{outcome === "churn" ? "ARR lost" : "Won value"}</th>
                <th scope="col">Reading</th>
              </tr></thead>
              <LinkedRows>
                {report.rows.map(r => (
                  <tr key={r.id}>
                    <td><Link className="link-quiet" href={`/signals/topics/${r.id}`} data-row-link>{r.name}</Link></td>
                    <td className={s.num}>{r.n.toLocaleString("en-US")}</td>
                    <td className={s.num}>{pct(r.rate)} <span className="text-xs muted">({r.x})</span></td>
                    <td className={s.num}>{pct(r.baseRate)} <span className="text-xs muted">({r.baseX} of {r.baseN})</span></td>
                    <td className={s.num}>{r.lift == null ? "—" : `${r.lift.toFixed(1)}×`}</td>
                    <td className={s.num}>{money(outcome === "churn" ? r.arrCents : r.valueCents)}</td>
                    <td><Reading r={r} outcome={outcome} /></td>
                  </tr>
                ))}
              </LinkedRows>
            </table>
          </div>
        )}
        <div className={s.note} style={{ borderTop: "1px solid var(--hair)" }}>
          {report.customers.toLocaleString("en-US")} customers wrote in over the last year, and {report.withOutcome.toLocaleString("en-US")} {noun} within {days} days of their first feedback.
          {" "}Outcomes: {report.outcomes.uploaded.toLocaleString("en-US")} uploaded, {report.outcomes.crm.toLocaleString("en-US")} from CRM deals.
          {" "}A reading needs {MIN_COHORT} customers on each side. &quot;Higher&quot; or &quot;Lower&quot; means the gap would happen by chance less than 1 time in 20.
          {" "}This shows which topics travel with {outcome === "churn" ? "churn" : "conversion"}. It does not show that a topic causes it.
        </div>
      </Card>
      {canEdit && (
        <Card>
          <CardHead title="Upload outcomes" />
          <OutcomeUpload />
        </Card>
      )}
    </div>
  );
}
