import { may } from "@/lib/permissions";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { reviewSample } from "@/lib/signals/accuracy";
import { signalOptions } from "@/lib/signals/query";
import { parseSignalScope } from "@/lib/signals/scope";
import { ReviewQueue } from "./ReviewQueue";
import sig from "../../signals.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Check topics" };

export default async function Review() {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "requests.edit")) redirect("/signals/topics/accuracy");
  const [rows, options] = await Promise.all([
    reviewSample(workspace.id, 20),
    signalOptions(workspace.id, parseSignalScope({ t: "1y", channel: "all" })),
  ]);
  return (
    <div className={sig.page}>
      <PageHead title="Check topics" crumb={<Link href="/signals/topics/accuracy">Accuracy</Link>}
        lede="Feedback picked at random from what Crumb AI sorted. Keep its answer or fix it. Your checks set the accuracy numbers, and fixes teach the topic." />
      <Card>
        {rows.length === 0
          ? <div style={{ padding: 16 }} className="text-sm muted">Nothing to check. Crumb AI has not sorted new feedback since the last check.</div>
          : <ReviewQueue rows={rows} topics={options.topics} />}
      </Card>
    </div>
  );
}
