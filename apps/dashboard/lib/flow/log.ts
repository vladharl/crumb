import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { agentProposals, db, fixRuns, flowDecisions, initiatives, items, signalAlerts, workspaceUsers } from "@crumb/db";
import { LANE_LABEL, type Lane } from "./decide";
import { stopText } from "./words";

// Automation > What Crumb did: everything Crumb did on its own or after a
// teammate's yes, newest first, from the records each part already keeps.

export type LogKind = "sent" | "fix" | "yes" | "alert";
export type LogRow = { key: string; kind: LogKind; at: Date; title: string; why: string; href: string };

const EACH = 60;
const target = alias(items, "log_target");

export async function crumbLog(workspaceId: string, only: LogKind | null): Promise<LogRow[]> {
  const want = (k: LogKind) => !only || only === k;
  const [sent, fixes, yes, alerts] = await Promise.all([
    want("sent") ? db.select({ id: flowDecisions.id, at: flowDecisions.createdAt, lane: flowDecisions.lane, rule: flowDecisions.ruleName, stopped: flowDecisions.stopped, moved: flowDecisions.correctedLane, by: workspaceUsers.name, shortId: items.shortId, title: items.title })
      .from(flowDecisions).innerJoin(items, eq(items.id, flowDecisions.itemId)).leftJoin(workspaceUsers, eq(workspaceUsers.id, flowDecisions.correctedById))
      .where(eq(flowDecisions.workspaceId, workspaceId)).orderBy(desc(flowDecisions.createdAt)).limit(EACH) : [],
    want("fix") ? db.select({ id: fixRuns.id, at: fixRuns.createdAt, status: fixRuns.status, verdict: fixRuns.verdict, lines: fixRuns.changedLines, by: workspaceUsers.name, auto: fixRuns.auto, shortId: items.shortId, title: items.title })
      .from(fixRuns).innerJoin(items, eq(items.id, fixRuns.itemId)).leftJoin(workspaceUsers, eq(workspaceUsers.id, fixRuns.requestedById))
      .where(eq(fixRuns.workspaceId, workspaceId)).orderBy(desc(fixRuns.createdAt)).limit(EACH) : [],
    want("yes") ? db.select({ id: agentProposals.id, at: agentProposals.decidedAt, kind: agentProposals.kind, by: workspaceUsers.name, shortId: items.shortId, title: items.title, into: target.shortId, entry: initiatives.name })
      .from(agentProposals).innerJoin(items, eq(items.id, agentProposals.itemId)).leftJoin(target, eq(target.id, agentProposals.targetItemId))
      .leftJoin(initiatives, eq(initiatives.id, agentProposals.initiativeId)).leftJoin(workspaceUsers, eq(workspaceUsers.id, agentProposals.decidedByWorkspaceUserId))
      .where(and(eq(agentProposals.workspaceId, workspaceId), inArray(agentProposals.status, ["accepted"]))).orderBy(desc(agentProposals.decidedAt)).limit(EACH) : [],
    want("alert") ? db.select().from(signalAlerts).where(eq(signalAlerts.workspaceId, workspaceId)).orderBy(desc(signalAlerts.createdAt)).limit(EACH) : [],
  ]);
  const rows: LogRow[] = [
    ...sent.map((d): LogRow => ({
      key: `s${d.id}`, kind: "sent", at: d.at, href: `/thread/${d.shortId}`,
      title: `Sent ${d.shortId} to ${place(d.lane as Lane)}: ${d.title}`,
      why: [d.rule ? `Rule: ${d.rule}` : "No rule fits", stopText(d.stopped), d.moved && `${d.by ?? "A teammate"} moved it to ${place(d.moved as Lane)}`].filter(Boolean).join(". "),
    })),
    ...fixes.map((f): LogRow => ({
      key: `f${f.id}`, kind: "fix", at: f.at, href: `/thread/${f.shortId}`,
      title: `${f.status === "people" ? "Tried to fix" : f.status === "writing" ? "Is writing a fix for" : "Wrote a fix for"} ${f.shortId}: ${f.title}`,
      why: [f.auto ? "A rule asked for it" : `${f.by ?? "A teammate"} asked for it`, f.lines ? `${f.lines} ${f.lines === 1 ? "line" : "lines"}` : null, fixState(f.status, f.verdict)].filter(Boolean).join(". "),
    })),
    ...yes.flatMap((p): LogRow[] => p.at ? [{
      key: `y${p.id}`, kind: "yes", at: p.at, href: `/thread/${p.into ?? p.shortId}`,
      title: p.kind === "merge" ? `Merged ${p.shortId} into ${p.into ?? "another request"}: ${p.title}`
        : p.kind === "vote" ? `Added ${p.shortId} to ${p.entry ?? "a roadmap item"}: ${p.title}`
        : p.kind === "handoff" ? `Handed ${p.shortId} to a person: ${p.title}`
        : `Put ${p.shortId} in its area: ${p.title}`,
      why: `${p.by ?? "A teammate"} said yes`,
    }] : []),
    ...alerts.map((a): LogRow => ({
      key: `a${a.id}`, kind: "alert", at: a.createdAt, href: "/automation/alerts",
      title: `Sent an alert: ${a.ruleName}`,
      why: `${a.observed}${a.topicName ? ` about ${a.topicName}` : ""}, usually ${a.expected < 1 ? "0 or 1" : `about ${Math.round(a.expected)}`}`,
    })),
  ];
  return rows.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 100);
}

const place = (l: Lane) => (l === "fix" ? "auto-fix" : LANE_LABEL[l].toLowerCase());

function fixState(status: string, verdict: string | null): string {
  if (verdict === "merged") return "Merged";
  if (verdict === "rejected") return "Turned down";
  switch (status) {
    case "ready": return "Waiting for review";
    case "held": return "Waiting for someone to read it";
    case "testing": return "Tests are running";
    case "shipping": case "shipped": return "Shipped";
    case "people": return "A person has it now";
    default: return "";
  }
}
