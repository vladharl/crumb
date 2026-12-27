import Link from "next/link";
import { Card, PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { taxonomyHistory } from "@/lib/signals/topic-query";
import { LocalDate } from "@/components/LocalDate";
import s from "../topics.module.css";
import sig from "../../signals.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Topic changes" };

// Every change to the topic tree is a numbered version, so a report can say
// which tree it was counted against.
export default async function TopicHistory() {
  const { workspace } = await getActiveSession();
  const rows = await taxonomyHistory(workspace.id);
  return (
    <div className={sig.page}>
      <PageHead title="Topic changes" crumb={<Link href="/signals/topics">Topics</Link>}
        lede={rows.length ? `The tree is at version ${rows[0]!.version}.` : undefined} />
      <Card>
        {rows.length === 0 ? <div className={s.note} style={{ borderTop: 0 }}>No changes yet.</div> : (
          <ol className={s.hist}>
            {rows.map(r => (
              <li key={r.version}>
                <span className="muted">v{r.version}</span>
                <span>{r.note}</span>
                <span className="text-xs muted">{r.by ?? "Crumb AI"} · <LocalDate at={r.created_at} time="today" /></span>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}
