import { may } from "@/lib/permissions";
import Link from "next/link";
import { getActiveSession } from "@/lib/server";
import { hasFeature } from "@/lib/entitlements";
import { isDemo } from "@/lib/demo";
import { formatDate } from "@/lib/timefmt";
import { getSummary, summaryDue, summaryRequests, summaryState, type SummaryKind } from "@/lib/summaries";
import { SummaryLive } from "./SummaryLive";

// "What customers asked" for an account, initiative or product area: an AI
// summary whose every point links the requests it rests on. It is written on
// the first visit and again when the requests change. Hidden when there are no
// requests, or when AI is off and nothing was summarized before.
export async function AiSummary({ kind, id, bare }: {
  kind: SummaryKind; id: string;
  /** Inside another card (the map's area panel): no card of its own. */
  bare?: boolean;
}) {
  const { workspace: ws, user } = await getActiveSession();
  const ai = hasFeature(ws, "ai") && !isDemo(ws);
  const [row, requests] = await Promise.all([getSummary(ws.id, kind, id), summaryRequests(ws, kind, id)]);
  if (requests.length === 0 || (!row && !ai)) return null;
  const { running, error } = summaryState(ws.id, kind, id);
  return (
    <SummaryLive
      key={`${kind}:${id}`} kind={kind} id={id} bare={bare} error={error}
      due={ai && (running || (!error && summaryDue(row, requests)))}
      canRun={ai && may(user, "requests.edit")}
    >
      {row && (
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
      )}
    </SummaryLive>
  );
}
