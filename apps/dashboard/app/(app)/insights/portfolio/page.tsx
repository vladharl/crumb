import Link from "next/link";
import { Card, PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { LinkedRows } from "@/components/LinkedRows";
import { getPerms } from "@/lib/permissions-server";
import { can, may } from "@/lib/permissions";
import { formatArr } from "@/lib/priority";
import { maskArrDeep } from "@/lib/arr-mask";
import { parseScope, rangeLabel } from "@/lib/insights/scope";
import { loadPortfolio, type Ctx } from "@/lib/insights/data";
import { dur } from "../cards";
import { RangePick } from "./RangePick";
import s from "../insights.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Compare products" };

export default async function Portfolio(props: { searchParams?: Promise<Record<string, string | undefined>> }) {
  const searchParams = await props.searchParams;
  const { workspace, user } = await getActiveSession();
  const hideArr = !can(await getPerms(), "arr.view");
  const scope = parseScope({ t: searchParams?.t });
  const ctx: Ctx = { ws: workspace.id, s: scope, me: user.id, now: new Date(), hideArr };
  const raw = await loadPortfolio(ctx);
  const rows = hideArr ? maskArrDeep(raw) : raw;
  const lines = rows.filter(r => r.id);
  const q = searchParams?.t && searchParams.t !== "3m" ? `&t=${encodeURIComponent(searchParams.t)}` : "";
  return (
    <div className={s.page}>
      <PageHead crumb="Reports" title="Compare products" />
      <div className={s.reqHead}>
        <RangePick value={scope.range.key === "custom" ? "3m" : scope.range.key} />
        <span className="text-sm muted">New and shipped: {rangeLabel(scope.range).toLowerCase()}. Open and ARR: now.</span>
        {may(user, "settings.manage") && <Link href="/settings/product-lines" className={s.linkBtn} style={{ marginLeft: "auto" }}>Edit products</Link>}
      </div>
      <Card>
        {lines.length === 0 ? (
          <div className="card-body">
            <p className="text-sm muted" style={{ margin: 0 }}>
              {may(user, "settings.manage")
                ? <>No products yet. <Link href="/settings/product-lines">Group your areas by product</Link> to compare them here.</>
                : "No products yet. An admin can group your areas by product."}
            </p>
          </div>
        ) : (
          <div className={`card-body ${s.tableWrap}`}>
            <table className={s.table}>
              <thead>
                <tr>
                  <th scope="col">Product</th><th scope="col">New</th><th scope="col">Open</th><th scope="col">No reply yet</th>
                  <th scope="col">First reply</th><th scope="col">Shipped</th>{!hideArr && <th scope="col">ARR with open requests</th>}<th scope="col">Customers</th><th scope="col">Top open request</th>
                </tr>
              </thead>
              <LinkedRows>
                {rows.map(r => (
                  <tr key={r.id ?? "none"}>
                    <th scope="row">
                      <Link href={`/insights?line=${r.id ?? "none"}${q}`} data-row-link>{r.name}</Link>
                      {r.owner && <div className="text-xs muted">{r.owner}</div>}
                    </th>
                    <td>{r.n}</td><td>{r.open}</td><td>{r.awaiting}</td>
                    <td>{r.respN ? dur(r.resp) : "—"}</td><td>{r.shipped}</td>
                    {!hideArr && <td>{formatArr(r.arr, "", "$0")}</td>}
                    <td>{r.accounts}</td>
                    <td>{r.top ? <Link href={`/thread/${r.top.shortId}`} className="text-sm"><span className="mono text-xs muted">{r.top.shortId}</span> {r.top.title}</Link> : "—"}</td>
                  </tr>
                ))}
              </LinkedRows>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
