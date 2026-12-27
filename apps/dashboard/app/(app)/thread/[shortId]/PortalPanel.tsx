"use client";

import { useTransition } from "@/lib/use-save";
import { useRouter } from "next/navigation";
import { Card, CardHead } from "@crumb/ui";
import { useToast } from "@/components/toast";
import { moderate } from "./portal-actions";

export type PortalPanelData = {
  itemId: string;
  state: "public" | "pending" | "rejected";
  locked: boolean;
  flags: string[];
  votes: number;
  voterAccounts: number;
  url: string;
};

const STATE = {
  public: "On the ideas portal",
  pending: "Waiting for approval",
  rejected: "Hidden from the portal",
} as const;

// A request posted on the public ideas portal: its votes, and the moderation
// a teammate needs without leaving the thread. Public replies here show on the
// portal.
export function PortalPanel({ data, canModerate }: { itemShortId: string; data: PortalPanelData; canModerate: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, start] = useTransition();
  const run = (action: "approve" | "reject" | "lock" | "unlock" | "ban") => start(async () => {
    const r = await moderate(data.itemId, action);
    if (!r.ok) { toast.show({ message: r.error, tone: "error" }); return; }
    router.refresh();
  });
  return (
    <Card>
      <CardHead title="Ideas portal" after={data.state === "public" ? <a href={data.url} target="_blank" rel="noreferrer" className="text-xs">Open</a> : null} />
      <div className="card-body col gap-3">
        <div className="col gap-1">
          <span className="text-sm fw-med">{STATE[data.state]}{data.locked ? ", comments closed" : ""}</span>
          <span className="text-sm note">
            {data.votes} {data.votes === 1 ? "vote" : "votes"} from {data.voterAccounts} {data.voterAccounts === 1 ? "customer" : "customers"}
          </span>
          {data.flags.length > 0 && <span className="text-xs" style={{ color: "var(--err-text)" }}>Flagged: {data.flags.join(", ")}</span>}
          {data.state === "public" && <span className="text-xs muted">Replies that aren't internal notes show on the portal.</span>}
        </div>
        {canModerate && (
          <div className="row gap-2" style={{ flexWrap: "wrap" }}>
            {data.state !== "public" && <button className="btn sm primary" disabled={busy} onClick={() => run("approve")}>{data.state === "pending" ? "Approve" : "Show again"}</button>}
            {data.state !== "rejected" && <button className="btn sm" disabled={busy} onClick={() => run("reject")}>{data.state === "pending" ? "Reject" : "Hide"}</button>}
            {data.state === "public" && <button className="btn sm" disabled={busy} onClick={() => run(data.locked ? "unlock" : "lock")}>{data.locked ? "Open comments" : "Close comments"}</button>}
            <button className="btn sm ghost" disabled={busy} onClick={() => run("ban")}>Ban author</button>
          </div>
        )}
      </div>
    </Card>
  );
}
