import Link from "next/link";
import { Card, CardHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { hasFeature } from "@/lib/entitlements";
import { formatDate } from "@/lib/timefmt";
import { getSummary, type SummaryKind } from "@/lib/summaries";
import { SummarizeButton } from "./SummarizeButton";

// "What customers asked" for an account, initiative or product area: an AI
// summary whose every point links the requests it rests on. Hidden when AI is
// off and nothing was summarized before.
export async function AiSummary({ kind, id, path, bare }: {
  kind: SummaryKind; id: string; path: string;
  /** Inside another card (the map's area panel): no card of its own. */
  bare?: boolean;
}) {
  const { workspace: ws, user } = await getActiveSession();
  const canRun = user.role !== "viewer";
  const ai = hasFeature(ws, "ai");
  const row = await getSummary(ws.id, kind, id);
  if (!row && !ai) return null;
  const button = ai && canRun ? <SummarizeButton kind={kind} id={id} path={path} again={!!row} /> : null;
  const body = row ? (
    <div className="col gap-3">
      <p className="text-sm" style={{ margin: 0 }}>{row.body.summary}</p>
      <ul className="col gap-2" style={{ margin: 0, paddingLeft: 18 }}>
        {row.body.points.map((p, i) => (
          <li key={i} className="text-sm">
            {p.text}{" "}
            {p.cites.map(c => (
              <Link key={c} href={`/thread/${c}`} className="mono text-2xs" style={{ marginLeft: 4, padding: "1px 6px", borderRadius: 999, border: "var(--border)", color: "var(--text)", textDecoration: "none", whiteSpace: "nowrap" }}>{c}</Link>
            ))}
          </li>
        ))}
      </ul>
      <span className="text-2xs muted">AI summary of {row.itemCount} {row.itemCount === 1 ? "request" : "requests"} · {formatDate(row.createdAt)}</span>
    </div>
  ) : (
    <p className="text-sm muted" style={{ margin: 0 }}>Summarize what customers asked here, with links to each request.</p>
  );
  if (bare) {
    return (
      <section className="col gap-2">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <h3 className="eyebrow">What customers asked</h3>{button}
        </div>
        {body}
      </section>
    );
  }
  return (
    <Card>
      <CardHead title="What customers asked" after={button} />
      <div className="card-body">{body}</div>
    </Card>
  );
}
