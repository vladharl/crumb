import { may } from "@/lib/permissions";
import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { Card, PageHead } from "@crumb/ui";
import { db, queues, routingRules, workspaceUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { isDemo } from "@/lib/demo";
import { areaOptions } from "@/lib/flow/areas";
import { LANE_LABEL, readLane } from "@/lib/flow/decide";
import { flowPicture, PAST_DAYS, type Box } from "@/lib/flow/picture";
import { ruleWhen } from "@/lib/flow/sentence";
import { Info } from "../insights/charts";
import { RuleList } from "./RuleList";
import { TryRules } from "./TryRules";
import s from "./automation.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Who gets what · Automation" };

export default async function WhoGetsWhat() {
  const { workspace, user } = await getActiveSession();
  const canEdit = may(user, "rules.manage") && !isDemo(workspace);
  const [rules, teams, people, areas, pic] = await Promise.all([
    db.select().from(routingRules).where(eq(routingRules.workspaceId, workspace.id)).orderBy(asc(routingRules.position)),
    db.select({ id: queues.id, name: queues.name }).from(queues).where(eq(queues.workspaceId, workspace.id)),
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, workspace.id)),
    areaOptions(workspace.id),
    flowPicture(workspace.id),
  ]);
  const team = new Map(teams.map(t => [t.id, t.name]));
  const person = new Map(people.map(p => [p.id, p.name]));
  const on = rules.filter(r => r.enabled).length;
  const rows = rules.map(r => {
    const lane = readLane(r.outcome);
    // Team first, then the lane, then the person: the main place in bold.
    // A team named like its lane ("Product") is said once.
    const inTeam = team.get(r.queueId ?? "");
    const laneName = lane ? LANE_LABEL[lane] : undefined;
    const to = [inTeam, laneName === inTeam ? undefined : laneName, person.get(r.assigneeId ?? "")].filter((x): x is string => !!x);
    return { id: r.id, when: ruleWhen(r.match, areas), to: to[0] ?? "Its type changes", sub: to.slice(1).join(", "), n: pic.byRule[r.id] ?? 0, enabled: r.enabled };
  });
  return (
    <>
      <PageHead
        title={<>Who gets what <Info label="How rules work">Crumb reads the list from the top. The first line that fits a new request decides where it goes.</Info></>}
        actions={canEdit ? <Link href="/automation/rules/new" className="btn primary sm" style={{ textDecoration: "none" }}>Add rule</Link> : null}
      />
      {pic.total > 0 && (
        <Card>
          <div className={s.pic}>
            <div className={s.side}>{pic.from.map(b => <PicBox key={b.key} box={b} tone={s.from!} />)}</div>
            <Lines n={pic.from.length} other={pic.to.length + (pic.left ? 1 : 0)} />
            <span className={s.hub}>{on} {on === 1 ? "rule" : "rules"}</span>
            <Lines n={pic.to.length + (pic.left ? 1 : 0)} other={pic.from.length} flip />
            <div className={s.side}>
              {pic.to.map(b => <PicBox key={b.key} box={b} tone={s.to!} />)}
              {pic.left > 0 && <PicBox box={{ key: "left", label: "No rule matched", n: pic.left }} tone={s.left!} />}
            </div>
          </div>
          <p className={s.when}>{pic.capped ? `Last ${pic.total} requests` : `Last ${PAST_DAYS} days`}</p>
        </Card>
      )}
      <RuleList rows={rows} left={pic.left} counts={pic.total > 0} canEdit={canEdit} demo={isDemo(workspace)} />
      {rules.length > 0 && (may(user, "requests.edit") || isDemo(workspace)) && <TryRules />}
    </>
  );
}

function PicBox({ box, tone }: { box: Box; tone: string }) {
  const inner = <><span>{box.label}</span><span className={s.n}>{box.n}</span></>;
  return <div className={`${s.box} ${tone}`}>{inner}</div>;
}

// Dotted lines between a side's boxes and the middle. Boxes are 34px high with
// a 6px gap (automation.module.css); the shorter side is centered.
const BOX = 34, GAP = 6, W = 72;
const height = (n: number) => n * BOX + Math.max(0, n - 1) * GAP;
function Lines({ n, other, flip = false }: { n: number; other: number; flip?: boolean }) {
  const h = Math.max(height(n), height(other), 60);
  const top = (h - height(n)) / 2;
  return (
    <svg className={s.lines} viewBox={`0 0 ${W} ${h}`} width={W} height={h} fill="none" stroke="var(--ember, #CF470D)" strokeWidth="1.6" strokeLinecap="round" strokeDasharray="1 5" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => {
        const y = top + i * (BOX + GAP) + BOX / 2, mid = h / 2;
        const [a, b] = flip ? [mid, y] : [y, mid];
        return <path key={i} d={`M3 ${a} C${W / 2} ${a} ${W / 2} ${b} ${W - 3} ${b}`} />;
      })}
    </svg>
  );
}
