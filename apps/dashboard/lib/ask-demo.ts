import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@crumb/db";
import { CLOSED_STATUSES } from "@crumb/ui";
import { formatArr } from "@/lib/priority";
import { demoTopic, type DemoTopic } from "@/lib/ask-questions";

// Ask in the public demo. Anyone can open the demo, so a question there never
// reaches the model. The suggested questions are answered from the demo's own
// rows, which keeps the numbers and the links to requests true.

/** One request, with the customer behind it (a location counts as its parent account). */
export type DemoAsk = {
  shortId: string; title: string; type: string; status: string;
  /** The request it was merged into, or its own id. */
  group: string; days: number; area: string | null;
  account: string; submittedBy: string; arr: number; renewal: string | null;
};
export type DemoAnswer = { answer: string; citations: { shortId: string; title: string }[] };

const ENTERPRISE_CENTS = 10_000_000; // $100k, the "enterprise" band in lib/ai/ask-usage.ts
const list = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export function answerFrom(topic: Exclude<DemoTopic, "active">, all: DemoAsk[], account: string | null): DemoAnswer {
  const heads = all.filter((r) => r.group === r.shortId && !CLOSED_STATUSES.has(r.status) && r.status !== "deferred");
  const groups = heads.map((head) => {
    const members = all.filter((r) => r.group === head.shortId);
    return { head, members, askers: new Map(members.map((m) => [m.account, m.arr])) };
  }).filter((g) => !account || g.members.some((m) => [m.account, m.submittedBy].some((n) => n.toLowerCase() === account)));
  const cited: DemoAsk[] = [];
  const cite = (r: DemoAsk) => { cited.push(r); return `"${r.title}" [${r.shortId}]`; };
  const done = (answer: string): DemoAnswer => ({ answer, citations: cited.map(({ shortId, title }) => ({ shortId, title })) });
  const none = done("Nothing open matches that right now.");
  const oldest = [...groups].sort((a, b) => b.head.days - a.head.days);

  if (topic === "bugs") {
    const top = groups.filter((g) => g.head.type === "bug")
      .sort((a, b) => b.askers.size - a.askers.size || sum(b.askers) - sum(a.askers)).slice(0, 3);
    if (!top.length) return none;
    return done(`These open bugs affect the most customers: ${list(top.map((g) => `${cite(g.head)} (${count(g.askers.size, "customer")}, ${formatArr(sum(g.askers), " ARR")})`))}.`);
  }

  if (topic === "most") {
    const areas = new Map<string, typeof groups>();
    for (const g of groups) if (g.head.area && g.head.type !== "bug") areas.set(g.head.area, [...(areas.get(g.head.area) ?? []), g]);
    const top = [...areas].map(([name, gs]) => ({ name, gs, askers: new Map(gs.flatMap((g) => [...g.askers])) }))
      .sort((a, b) => b.askers.size - a.askers.size || b.gs.length - a.gs.length || sum(b.askers) - sum(a.askers)).slice(0, 3);
    if (!top.length) return none;
    return done(top.map(({ name, gs, askers }, i) => {
      const what = `${count(gs.length, "open request")} from ${count(askers.size, "customer")}, such as ${cite([...gs].sort((a, b) => b.askers.size - a.askers.size || sum(b.askers) - sum(a.askers))[0]!.head)}`;
      return i === 0 ? `Customers ask most about ${name}: ${what}.` : `${name} has ${what}.`;
    }).join(" "));
  }

  // One line per customer: its oldest open request.
  const seen = new Set<string>();
  const customers = oldest.flatMap(({ head }) => {
    if (seen.has(head.account) || (!account && head.arr < ENTERPRISE_CENTS)) return [];
    seen.add(head.account);
    return [head];
  });
  if (topic === "renewal") {
    const top = customers.filter((r) => r.renewal).sort((a, b) => a.renewal!.localeCompare(b.renewal!)).slice(0, 3);
    if (!top.length) return none;
    const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
    return done(`The next enterprise renewals, each with its oldest open request: ${list(top.map((r) => `${r.account} (${formatArr(r.arr, " ARR")}, renews ${day(r.renewal!)}) waits for ${cite(r)}`))}.`);
  }
  const [first, ...rest] = customers.slice(0, 3);
  if (!first) return none;
  const line = (r: DemoAsk) => `${r.account} (${formatArr(r.arr, " ARR")}), ${count(r.days, "day")} for ${cite(r)}`;
  return done(`The longest wait is ${line(first)}.${rest.length ? ` Next: ${rest.map(line).join("; ")}.` : ""}`);
}

function sum(askers: Map<string, number>): number {
  return [...askers.values()].reduce((a, b) => a + b, 0);
}

/** The answer to a suggested question. Null when the demo has none for this question. */
export async function askDemo(workspaceId: string, question: string): Promise<DemoAnswer | null> {
  const t = demoTopic(question);
  if (!t) return null;
  if (t.topic === "active") {
    const [r] = (await db.execute(sql`
      SELECT COUNT(DISTINCT account_id)::int AS n FROM usage_events
      WHERE workspace_id = ${workspaceId} AND ts > now() - interval '30 days'`)) as unknown as Array<{ n: number }>;
    return { answer: `${count(Number(r?.n ?? 0), "account")} used the product in the last 30 days.`, citations: [] };
  }
  const rows = (await db.execute(sql`
    SELECT i.short_id, COALESCE(i.title_translated, i.title) AS title, i.type, i.status,
      COALESCE(m.short_id, i.short_id) AS grp, floor(extract(epoch FROM now() - i.created_at) / 86400)::int AS days,
      pa.name AS area, a.name AS submitted_by, COALESCE(p.name, a.name) AS account,
      COALESCE(p.arr_cents, a.arr_cents)::bigint AS arr, to_char(COALESCE(p.renewal_date, a.renewal_date), 'YYYY-MM-DD') AS renewal
    FROM items i
    JOIN accounts a ON a.id = i.account_id
    LEFT JOIN accounts p ON p.id = a.parent_account_id AND a.level = 'location'
    LEFT JOIN items m ON m.id = i.merged_into_id
    LEFT JOIN product_areas pa ON pa.id = i.product_area_id
    WHERE i.workspace_id = ${workspaceId}
    ORDER BY i.created_at`)) as unknown as Array<Record<string, unknown>>;
  return answerFrom(t.topic, rows.map((r) => ({
    shortId: String(r.short_id), title: String(r.title), type: String(r.type), status: String(r.status),
    group: String(r.grp), days: Number(r.days), area: r.area ? String(r.area) : null,
    account: String(r.account), submittedBy: String(r.submitted_by), arr: Number(r.arr), renewal: r.renewal ? String(r.renewal) : null,
  })), t.account);
}
