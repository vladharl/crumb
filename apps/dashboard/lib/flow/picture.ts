import "server-only";
import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import { db, items, queues, routingRules, workspaceUsers, type RoutingMatch } from "@crumb/db";
import { firstMatch, type RoutableItem } from "@/lib/routing";
import { areaPath } from "@/lib/routing-db";
import { readLane } from "./decide";
import { LANE_NAME, placeNames } from "./place";
import { SOURCE_OPTIONS, labelOf } from "./sentence";

// Automation > Who gets what: today's rules on the requests that already came
// in. Reads only. The same matching as a new request gets (lib/routing.ts).

const DAY = 24 * 60 * 60_000;
export const PAST_DAYS = 90;
const PAST_MAX = 500;
const TOP_SOURCES = 4;

type Past = RoutableItem & { shortId: string };

async function loadPast(workspaceId: string): Promise<Past[]> {
  const rows = await db.select({
    shortId: items.shortId, title: items.title, body: items.body, type: items.type, source: items.source, areaId: items.productAreaId,
  }).from(items)
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.mergedIntoId), gt(items.createdAt, new Date(Date.now() - PAST_DAYS * DAY))))
    .orderBy(desc(items.createdAt)).limit(PAST_MAX);
  const paths = new Map<string, string[]>();
  for (const id of new Set(rows.map(r => r.areaId).filter((v): v is string => !!v))) paths.set(id, await areaPath(workspaceId, id));
  return rows.map(({ areaId, ...r }) => ({ ...r, areaPath: areaId ? paths.get(areaId) ?? [] : [] }));
}

const loadRules = (workspaceId: string) => db.select().from(routingRules)
  .where(eq(routingRules.workspaceId, workspaceId)).orderBy(asc(routingRules.position));

export type Box = { key: string; label: string; n: number };
export type FlowPicture = { total: number; capped: boolean; byRule: Record<string, number>; left: number; from: Box[]; to: Box[] };

export async function flowPicture(workspaceId: string): Promise<FlowPicture> {
  const [past, rules, teams, people] = await Promise.all([
    loadPast(workspaceId), loadRules(workspaceId),
    db.select({ id: queues.id, name: queues.name }).from(queues).where(eq(queues.workspaceId, workspaceId)),
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, workspaceId)),
  ]);
  const byRule: Record<string, number> = {};
  const from = new Map<string, number>();
  const to = new Map<string, Box>();
  let left = 0;
  for (const it of past) {
    const source = it.source ?? "widget";
    from.set(source, (from.get(source) ?? 0) + 1);
    const rule = firstMatch(rules, it);
    if (!rule) { left++; continue; }
    byRule[rule.id] = (byRule[rule.id] ?? 0) + 1;
    const team = teams.find(t => t.id === rule.queueId);
    const lane = readLane(rule.outcome);
    const person = people.find(p => p.id === rule.assigneeId);
    // The same main place as the rule's own tile shows in bold.
    const label = placeNames({ team: team?.name, lane, person: person?.name })[0] ?? LANE_NAME.person;
    const box = to.get(label) ?? { key: label, label, n: 0 };
    box.n++;
    to.set(label, box);
  }
  const ranked = [...from].sort((a, b) => b[1] - a[1]);
  const shown = ranked.length > TOP_SOURCES + 1 ? ranked.slice(0, TOP_SOURCES) : ranked;
  const rest = ranked.slice(shown.length).reduce((n, [, c]) => n + c, 0);
  return {
    total: past.length, capped: past.length === PAST_MAX, byRule, left,
    from: [
      ...shown.map(([s, n]) => ({ key: s, label: labelOf(SOURCE_OPTIONS, s) ?? s, n })),
      ...(rest ? [{ key: "rest", label: "Everything else", n: rest }] : []),
    ],
    to: [...to.values()].sort((a, b) => b.n - a.n),
  };
}

export type Caught = { total: number; n: number; rows: Array<{ shortId: string; title: string; from: string }> };

/** What one rule, as it stands in the editor, would have taken in its place in the list. */
export async function wouldCatch(workspaceId: string, match: RoutingMatch, id: string | null): Promise<Caught> {
  const [past, saved] = await Promise.all([loadPast(workspaceId), loadRules(workspaceId)]);
  const at = saved.find(r => r.id === id)?.position ?? Number.MAX_SAFE_INTEGER;
  const rules = [
    ...saved.filter(r => r.id !== id).map(r => ({ id: r.id, match: r.match, enabled: r.enabled, position: r.position })),
    { id: "draft", match, enabled: true, position: at },
  ];
  const hits = past.filter(it => firstMatch(rules, it)?.id === "draft");
  return {
    total: past.length, n: hits.length,
    rows: hits.slice(0, 4).map(h => ({ shortId: h.shortId, title: h.title, from: labelOf(SOURCE_OPTIONS, h.source ?? "widget") ?? h.source ?? "" })),
  };
}
