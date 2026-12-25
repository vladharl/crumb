import "server-only";
import { and, desc, eq, or } from "drizzle-orm";
import { db, insightViews } from "@crumb/db";
import { GET as decisionsCsv } from "@/app/(app)/insights/decisions/export/route";
import { GET as reportCsv } from "@/app/(app)/insights/export/route";
import { notifyUntoldAll, setReplyTarget } from "@/app/(app)/insights/actions";
import { deleteDashboard, saveDashboard } from "@/app/(app)/insights/dashboards/actions";
import { runSummary } from "@/app/(app)/summary-actions";
import { ARR_KEY } from "@/lib/arr-mask";
import type { Session } from "@/lib/auth";
import { CARDS, scheduleText, type CardKey } from "@/lib/dashboards";
import { listDashboards, slackChannelsFor } from "@/lib/dashboards-db";
import { loadDecisions } from "@/lib/decisions";
import { hasFeature } from "@/lib/entitlements";
import { accountRiskSignals, atRiskAccounts } from "@/lib/insights/churn";
import * as D from "@/lib/insights/data";
import { compareScope, parseScope, rangeLabel, scopeQuery, SECTIONS, TIERS, TYPES, type Scope } from "@/lib/insights/scope";
import { rankMovers } from "@/lib/insights/trends";
import { tellList } from "@/lib/items/mutations";
import { can, may } from "@/lib/permissions";
import { getSummary, summaryDue, summaryRequests, summaryState, type SummaryKind } from "@/lib/summaries";
import { appTool, bad, checkArgs, findTeammate, ok, text, usd, type Args } from "./app-session";
import { findCustomer } from "./customer-tools";
import { findArea } from "./map-tools";
import { findRoadmapItem } from "./roadmap-tools";
import { named } from "./views";

// Reports: the numbers behind each card, the CSV files, dashboards and AI
// summaries. The numbers come from the loaders the cards use, so an answer
// here and the page never disagree.

const RANGES = { last_quarter: "lq", "3_months": "3m", "6_months": "6m", "12_months": "12m", all_time: "all" } as const;
const SOME = "A name, as the app shows it.";
/** The filters of the Reports page, one property each. */
export const REPORT_FILTERS = {
  range: { type: "string", enum: Object.keys(RANGES), description: "Default 3_months. Or pass from and to." },
  from: { type: "string", description: "A day, like 2026-01-31." }, to: { type: "string", description: "A day, included." },
  customer: { type: "string", description: SOME }, customer_size: { type: "string", enum: TIERS.map(t => t.key), description: "By ARR." },
  type: { type: "string", enum: TYPES.map(t => t.key) }, source: { type: "string", description: "Like widget, email, slack or intercom." },
  tag: { type: "string", description: SOME }, owner: { type: "string", description: "A teammate's email, \"me\" or \"nobody\"." },
  roadmap_item: { type: "string", description: "IN-3, a name, or \"none\"." }, area: { type: "string", description: "A product area's name or path." },
  product: { type: "string", description: "A product line's name, or \"none\"." }, cohort: { type: "string", description: SOME },
  fields: { type: "object", description: "Your pick-one and pick-several fields, like {\"Plan\": \"Pro\"}." },
};

const seesArr = ({ user }: Session) => can(user.perms!, "arr.view");
const today = () => new Date().toISOString().slice(0, 10);

/** The Reports filter in a call's arguments, on top of `base`, as the page's own URL. */
export async function reportQuery(session: Session, args: Args, base = ""): Promise<URLSearchParams> {
  const p = new URLSearchParams(base), given = (k: string) => text(args[k]);
  if (given("range") || given("from") || given("to")) for (const k of ["t", "from", "to"]) p.delete(k);
  if (given("range")) p.set("t", RANGES[args.range as keyof typeof RANGES]);
  for (const k of ["from", "to"]) {
    const d = given(k);
    if (d) p.set(k, /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : bad(`${k} must be a day like ${today()}.`));
  }
  if (given("customer_size") && !seesArr(session)) bad("Your role can't see ARR, so reports can't be filtered by customer size.");
  if (given("customer_size")) p.set("tier", given("customer_size")!);
  if (given("type")) p.set("type", given("type")!);
  if (given("customer")) p.set("account", (await findCustomer(session, args.customer)).id);
  if (given("area")) p.set("area", (await findArea(session.workspace.id, given("area")!)).id);
  const none = (k: string) => /^none$/i.test(given(k)!);
  if (given("roadmap_item")) p.set("initiative", none("roadmap_item") ? "none" : (await findRoadmapItem(session, args.roadmap_item)).id);
  if (given("owner")) p.set("assignee", /^nobody$/i.test(given("owner")!) ? "none" : /^me$/i.test(given("owner")!) ? "me" : (await findTeammate(session, given("owner")!)).id);
  if (["tag", "product", "cohort", "source", "fields"].some(k => args[k] !== undefined)) {
    const o = await D.loadFilterOptions(session.workspace.id);
    if (given("tag")) p.set("tag", named(o.tags, args.tag, "tag").id);
    if (given("product")) p.set("line", none("product") ? "none" : named(o.lines, args.product, "product").id);
    if (given("cohort")) p.set("cohort", named(o.cohorts, args.cohort, "cohort").id);
    if (given("source")) {
      const s = given("source")!.toLowerCase().replace(/^widget$/, "native");
      p.set("source", o.sources.includes(s) ? s : bad(`No requests came from "${String(args.source)}". Sources here: ${o.sources.map(x => x === "native" ? "widget" : x).join(", ")}.`));
    }
    for (const [k, v] of Object.entries((args.fields ?? {}) as Args)) {
      const f = named(o.fields.map(x => ({ ...x, name: x.label })), k, "field");
      p.set(`cf.${f.id}`, f.options.find(x => x.toLowerCase() === String(v).toLowerCase()) ?? bad(`${f.label} has no "${String(v)}". Use one of: ${f.options.join(", ")}.`));
    }
  }
  return p;
}

export const reportViews = ({ workspace, user }: Session) => db.select().from(insightViews)
  .where(and(eq(insightViews.workspaceId, workspace.id), or(eq(insightViews.workspaceUserId, user.id), eq(insightViews.shared, true))))
  .orderBy(desc(insightViews.shared), insightViews.name);

/** A loader's answer as a tool gives it: snake_case, dollars for cents, and null for an amount this person can't see. */
function out(v: unknown, show: boolean): unknown {
  if (Array.isArray(v)) return v.map(x => out(x, show));
  if (v instanceof Date) return v.toISOString();
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => {
    const key = k.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`);
    return typeof x === "number" && ARR_KEY.test(k) ? [`${key.replace(/_cents$/, "")}_usd`, usd(x, show)] : [key, out(x, show)];
  }));
}
const hours = (seconds: number, n: number) => (n ? Math.round(seconds / 360) / 10 : null);

async function numbers(ctx: D.Ctx, target: number, show: boolean) {
  const k = await D.loadKpis(ctx, target);
  const before = <T>(v: T) => (k.hasPrev ? v : null);
  return {
    new_requests: k.vol.cur, new_requests_before: before(k.vol.prev), open_now: k.open, open_without_a_reply: k.awaiting, arr_with_open_requests_usd: usd(k.openArr, show),
    median_first_reply_hours: hours(k.resp.cur, k.resp.curN), median_first_reply_hours_before: before(hours(k.resp.prev, k.resp.prevN)),
    median_time_to_outcome_hours: hours(k.loop.cur, k.loop.curN), median_time_to_outcome_hours_before: before(hours(k.loop.prev, k.loop.prevN)), slowest_tenth_hours: hours(k.loop.p90, k.loop.curN),
    decided: k.decided, reply_target: { hours: k.target.hours, answered_in_time: k.target.within, of: k.target.of },
  };
}

type Part = { about: string; arr?: true; ai?: true; card?: CardKey; run: (c: D.Ctx, s: Session) => Promise<unknown> };
const PARTS = {
  numbers: { about: "new, open and decided requests, reply and outcome times", card: "kpis", run: (c, s) => numbers(c, s.workspace.firstReplyTargetHours ?? 24, !c.hideArr) },
  funnel: { about: "how far requests got, from received to told", card: "funnel", run: D.loadFunnel },
  what_to_build: { about: "ideas and bugs nobody decided on, by customers who ask", card: "top", run: c => D.loadNeeds(c) },
  not_told: { about: "shipped, and the customer hasn't heard", card: "untold", run: c => D.loadUntold(c, 25) },
  trend: { about: "requests per week or month", card: "trend", run: D.loadTrend },
  open_by_age: { about: "open requests by age", card: "aging", run: async c => (await D.loadAging(c)).map(({ label, n, arr }) => ({ label, n, arr })) },
  waiting_longest: { about: "no first reply yet, oldest first", card: "oldest", run: c => D.loadOldestWaiting(c, 25) },
  time_to_outcome: { about: "how long requests took to ship or be declined", card: "spread", run: async c => { const n = await D.loadSpread(c); return D.SPREAD_BINS.map((b, i) => ({ label: b.label, n: n[i] })); } },
  by_status: { about: "requests and ARR by status", card: "status", run: c => D.loadStatusArr(c) },
  by_teammate: { about: "open, answered and closed per teammate", card: "team", run: async c => (await D.loadTeam(c)).map(t => ({ name: t.name, open: t.open, median_first_reply_hours: hours(t.resp, t.respN), closed: t.closed })) },
  by_team: { about: "reply and decision speed per team queue", card: "segment", run: c => segment(c, "queue") },
  by_customer_size: { about: "requests and speed by ARR tier", arr: true, card: "tier", run: c => segment(c, "tier") },
  top_customers: { about: "customers by ARR and what they ask", arr: true, card: "topAccounts", run: c => D.loadTopAccounts(c, 25) },
  shipped_by_month: { about: "shipped ARR by month", arr: true, card: "shippedMonth", run: D.loadShippedByMonth },
  shipped: { about: "what shipped, and for how many customers", card: "shippedList", run: D.loadShipped },
  quiet_customers: { about: "customers who stopped writing in", arr: true, run: c => D.loadQuiet(c, 25) },
  customers_at_risk: { about: "customers with serious problems open, unhappier messages or less use", arr: true, ai: true, run: async c => atRiskAccounts(await accountRiskSignals(c.ws)).slice(0, 25).map(a => ({
    name: a.name, arr: a.arrCents, risk: a.riskLevel, open: a.openCount, open_severe: a.openSevereCount, avgSentiment: a.avgSentiment, sentimentTrend: a.sentimentTrend, wentQuiet: a.wentQuiet })) },
  areas: { about: "busiest product areas", card: "themes", run: D.loadThemes },
  changes: { about: "what grew or shrank most, and whether that could be chance", card: "movers", run: async c => rankMovers((await D.loadMoverCounts(c)).rows, 8).map(m => ({ name: m.name, requests: m.cur, before: m.prev, clear: m.significant })) },
  type_and_source: { about: "requests by type and source", card: "mix", run: D.loadMix },
  areas_over_time: { about: "requests per area per week", card: "heatmap", run: D.loadHeatmap },
  emerging_topics: { about: "groups of similar new requests that no roadmap item holds. create_roadmap_item takes their short ids", ai: true, run: c => D.loadEmerging(c, 10) },
  sentiment: { about: "how happy messages sound over time, from -1 to 1", ai: true, run: D.loadSentiment },
  severity: { about: "bugs by severity per month", run: D.loadSeverity },
  after_shipping: { about: "requests per month before and after a roadmap item shipped", run: c => D.loadImpact(c, 10) },
  products: { about: "product lines side by side", run: async c => (await D.loadPortfolio(c)).map(({ resp, respN, ...r }) => ({ ...r, median_first_reply_hours: hours(resp, respN) })) },
  decisions: { about: "the decision log: accepted, set aside and declined, who and why. Ignores the filters but owner", run: (c, s) => loadDecisions(s.workspace.id, null, c.s.assignee === "me" ? s.user.id : c.s.assignee === "none" ? null : c.s.assignee, 100) },
  customer: { about: "one customer's numbers. Needs customer", run: async c => { const h = await D.loadAccountHead(need(c)); return h && { ...h, loop: undefined, loopN: undefined, wsLoop: undefined, median_time_to_outcome_hours: hours(h.loop, h.loopN) }; } },
  customer_timeline: { about: "one customer's requests, replies and outcomes. Needs customer", run: c => D.loadTimeline(need(c), 50) },
} satisfies Record<string, Part>;
type PartKey = keyof typeof PARTS;
const ALL_PARTS = Object.keys(PARTS) as PartKey[];
const partOf = (k: PartKey): Part => PARTS[k];

const need = (c: D.Ctx) => (c.s.account ? c : bad("customer and customer_timeline need the customer argument."));
const segment = async (c: D.Ctx, by: D.SegmentSplit) => (await D.loadLoopBySegment(c, by)).map(r => ({
  name: r.key || "None", requests: r.n, median_first_reply_hours: hours(r.resp, r.respN), median_decision_hours: hours(r.decide, r.decideN), closed: r.closed, told: r.told }));

const DEFAULTS: Record<Scope["section"], PartKey[]> = {
  overview: ["numbers", "funnel", "what_to_build", "not_told", "changes"],
  loop: ["numbers", "funnel", "not_told", "open_by_age", "waiting_longest", "by_teammate"],
  revenue: ["by_status", "what_to_build", "top_customers", "shipped", "quiet_customers"],
  themes: ["trend", "areas", "changes", "type_and_source"],
};
const COMPARE = ["everything", ...TIERS.map(t => `size:${t.key}`), ...TYPES.map(t => `type:${t.key}`)];
const cardName = (k: string) => ALL_PARTS.find(p => partOf(p).card === k) ?? (k === "statusArr" ? "by_status" : null);

const KINDS = { customer: "account", roadmap_item: "initiative", area: "area" } as const satisfies Record<string, SummaryKind>;
const ABOUT = { about: { type: "string", enum: Object.keys(KINDS) }, name: { type: "string", description: "The customer's name, the roadmap item (IN-3 or its name) or the area." } };
async function target(session: Session, args: Args): Promise<{ kind: SummaryKind; id: string }> {
  const kind = KINDS[args.about as keyof typeof KINDS];
  const { id } = kind === "account" ? await findCustomer(session, args.name) : kind === "initiative" ? await findRoadmapItem(session, args.name) : await findArea(session.workspace.id, String(args.name));
  return { kind, id };
}

/** Rows `offset` to `offset + limit` of a CSV, with its head. A quoted cell may hold line breaks. */
function cut(csv: string, offset: number, limit: number) {
  const rows: string[] = [];
  let from = 0, quoted = false;
  for (let i = 0; i < csv.length; i++) {
    if (csv[i] === '"') quoted = !quoted;
    else if (csv[i] === "\n" && !quoted) { rows.push(csv.slice(from, i)); from = i + 1; }
  }
  const [head, ...body] = rows, next = offset + limit;
  return { rows: body.length, next_offset: next < body.length ? next : null, csv: [head, ...body.slice(offset, next)].join("\n") };
}

export const REPORT_READ_TOOLS = [
  appTool({
    name: "get_report",
    description:
      `The Reports pages as numbers. Pick parts, a date range and filters, or open a saved report view or dashboard. Parts: ${ALL_PARTS.map(k => `${k} (${partOf(k).about})`).join(", ")}. Amounts are US dollars, and null when your role hides ARR.`,
    input: {
      properties: {
        parts: { type: "array", items: { type: "string" }, maxItems: 12, description: "Default: the view's or dashboard's own, else numbers, funnel, what_to_build, not_told and changes." },
        view: { type: "string", description: "A saved report view's name or id, from list_saved_views. The filters below change it for this call." },
        dashboard: { type: "string", description: "A dashboard's name or id, from list_dashboards." },
        ...REPORT_FILTERS,
        rank_by: { type: "string", enum: ["customers", "arr", "locations"], description: "The order of what_to_build. Default customers." },
        split_trend_by: { type: "string", enum: ["type", "status"] },
        compare_with: { type: "string", enum: COMPARE, description: "Adds the same numbers for everything, a customer size or a type." },
      },
    },
    async run({ session, args, link }) {
      const show = seesArr(session), { workspace, user } = session;
      if (args.view !== undefined && args.dashboard !== undefined) bad("Pass a view or a dashboard, not both.");
      const view = args.view === undefined ? null : named(await reportViews(session), args.view, "report view");
      const board = args.dashboard === undefined ? null : named(await listDashboards(workspace.id, user.id), args.dashboard, "dashboard");
      const p = await reportQuery(session, args, view?.query ?? board?.query);
      const rank = args.rank_by, cmp = args.compare_with as string | undefined;
      if (!show && (rank === "arr" || cmp?.startsWith("size:"))) bad("Your role can't see ARR, so reports can't be ranked or compared by it.");
      if (rank) p.set("rank", rank === "customers" ? "accounts" : String(rank));
      if (args.split_trend_by) p.set("split", String(args.split_trend_by));
      if (cmp) p.set("cmp", cmp === "everything" ? "all" : cmp.replace(/^size:/, "tier:"));
      const s = parseScope(Object.fromEntries(p));
      // As on the page: without ARR there are no sizes, no ranking by ARR and no Revenue section.
      if (!show) { s.tier = null; if (s.cmp?.startsWith("tier:")) s.cmp = null; s.rank = "accounts"; if (s.section === "revenue") s.section = "overview"; }
      const ctx: D.Ctx = { ws: workspace.id, s, me: board?.workspaceUserId ?? user.id, now: new Date(), hideArr: !show };

      const asked = args.parts as string[] | undefined;
      const wrong = asked?.filter(k => !(k in PARTS));
      if (wrong?.length) bad(`No part ${wrong.join(", ")}. Use some of: ${ALL_PARTS.join(", ")}.`);
      const keys = [...new Set(asked?.length ? asked as PartKey[] : board ? board.cards.flatMap(c => cardName(c) ?? []) : DEFAULTS[s.section])];
      const hidden = keys.filter(k => partOf(k).arr && !show), off = keys.filter(k => partOf(k).ai && !hasFeature(workspace, "ai"));
      const run = keys.filter(k => !hidden.includes(k) && !off.includes(k));
      const results = await Promise.all(run.map(async k => [k, out(await partOf(k).run(ctx, session), show)] as const));
      const other = compareScope(s);
      return {
        range: rangeLabel(s.range), from: s.range.since?.toISOString().slice(0, 10) ?? null,
        ...(board ? { dashboard: board.name } : view ? { view: view.name } : {}),
        ...Object.fromEntries(results),
        ...(other ? { compared_with: { name: other.label, numbers: await numbers(D.withScope(ctx, other.patch), workspace.firstReplyTargetHours ?? 24, show) } } : {}),
        ...(hidden.length ? { hidden_from_your_role: hidden } : {}), ...(off.length ? { needs_crumb_ai: off } : {}),
        link: link(board ? `/insights/dashboards/${board.id}` : `/insights?${scopeQuery(s)}`),
      };
    },
  }),
  appTool({
    name: "export_report",
    description:
      "The CSV files behind Reports: customers (one row per customer with requests, ARR, sentiment and risk), requests (one row per request in the filters and range) or decisions (the decision log). Needs the right to export data, and the security log records it. Returns up to 1,000 rows a call. download is the whole file, for someone signed in to Crumb.",
    input: {
      properties: {
        what: { type: "string", enum: ["customers", "requests", "decisions"] }, view: { type: "string", description: "requests only: a saved report view's name or id." }, ...REPORT_FILTERS,
        decision: { type: "string", enum: ["planned", "deferred", "declined"], description: "decisions only." },
        limit: { type: "integer", description: "Max rows (default 200, max 1000)." }, offset: { type: "integer", description: "Rows to skip: next_offset from the previous call." },
      },
      required: ["what"],
    },
    async run({ session, args, link }) {
      if (!can(session.user.perms!, "data.export")) bad("Your role can't export data.");
      const extra = Object.keys(args).filter(k => !["what", "limit", "offset"].includes(k)
        && !(args.what === "requests" ? k !== "decision" : args.what === "decisions" && (k === "decision" || k === "owner")));
      if (extra.length) bad(`${String(args.what)} doesn't take ${extra.join(", ")}.`);
      let path = "/insights/export", get: (r: Request) => Promise<Response> = reportCsv;
      if (args.what === "requests") {
        const p = await reportQuery(session, args, args.view === undefined ? "" : named(await reportViews(session), args.view, "report view").query);
        p.set("what", "items");
        path += `?${p}`;
      } else if (args.what === "decisions") {
        const p = new URLSearchParams();
        if (args.decision) p.set("status", String(args.decision));
        if (args.owner) p.set("owner", (await findTeammate(session, String(args.owner))).id);
        [path, get] = [`/insights/decisions/export?${p}`, decisionsCsv];
      }
      const res = await get(new Request(new URL(path, "http://crumb.local")));
      if (!res.ok) bad(await res.text());
      const limit = Math.min(Math.max(1, Number(args.limit ?? 200)), 1000);
      return { ...cut(await res.text(), Math.max(0, Number(args.offset ?? 0)), limit), download: link(path) };
    },
  }),
  appTool({
    name: "list_dashboards",
    description: "The dashboards you can open: yours and the shared ones, with their cards, filters and who gets them by email or in Slack. get_report with dashboard has the numbers. Also the cards a dashboard can hold, and the Slack channels it can post to.",
    async run({ session, link }) {
      const { workspace, user } = session, show = seesArr(session);
      const [rows, people, channels] = await Promise.all([
        listDashboards(workspace.id, user.id), D.loadFilterOptions(workspace.id).then(o => new Map(o.members.map(m => [m.id, m.name]))),
        may(user, "requests.edit") ? slackChannelsFor(workspace) : null,
      ]);
      return {
        dashboards: rows.map(d => ({
          id: d.id, name: d.name, mine: d.workspaceUserId === user.id, made_by: people.get(d.workspaceUserId) ?? null, shared: d.shared,
          cards: d.cards.filter(k => show || !CARDS.find(c => c.key === k)?.arr), sent: d.schedule.freq === "off" ? null : scheduleText(d.schedule),
          emailed_to: (d.schedule.recipients ?? []).flatMap(id => people.get(id) ?? []), slack_channel: d.schedule.slack?.name ?? null, link: link(`/insights/dashboards/${d.id}`),
        })),
        cards: CARDS.filter(c => show || !c.arr).map(c => ({ card: c.key, shows: c.label })),
        slack_channels: channels?.map(c => c.name) ?? null,
      };
    },
  }),
  appTool({
    name: "get_summary",
    description: "The AI summary of what one customer, roadmap item or product area asks for, with when it was written and whether newer requests make it out of date. refresh_summary writes a new one.",
    input: { properties: ABOUT, required: ["about", "name"] },
    async run({ session, args }) {
      const { kind, id } = await target(session, args), ws = session.workspace;
      const [row, now] = [await getSummary(ws.id, kind, id), summaryState(ws.id, kind, id)];
      return {
        summary: row?.body.summary ?? null, points: row?.body.points ?? [], requests_read: row?.itemCount ?? 0, written_at: row?.createdAt.toISOString() ?? null,
        out_of_date: summaryDue(row, await summaryRequests(ws, kind, id)), being_written: now.running, error: now.error,
      };
    },
  }),
];

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const SCHEDULE = {
  every: { type: "string", enum: ["day", "week", "never"] }, weekday: { type: "string", enum: WEEKDAYS }, hour: { type: "integer" }, time_zone: { type: "string" },
  email: { type: "array", items: { type: "string" }, maxItems: 50 }, slack_channel: { type: "string" },
};

/** The shipped requests in a report whose customers still wait to hear, and how many of those people Crumb may email. */
async function untoldIn(session: Session, query: URLSearchParams) {
  const hideArr = !seesArr(session), { rows } = await D.loadUntold({ ws: session.workspace.id, s: parseScope(Object.fromEntries(query)), me: session.user.id, now: new Date(), hideArr }, 200);
  let emails = 0;
  for (const r of rows) emails += (await tellList(session.workspace.id, r.shortId))?.people.filter(p => !p.told && p.how === "email").length ?? 0;
  return { requests: rows.map(r => ({ short_id: r.shortId, title: r.title })), emails };
}

export const REPORT_WRITE_TOOLS = [
  appTool({
    name: "tell_everyone_waiting",
    writes: true,
    description: "Email every customer who asked for something that shipped and was never told, for up to 200 requests in a report's filter. The first call sends nothing and says who would hear and how many emails that is. Show that to the person, then call again with emails set to that number. tell_customers does one request.",
    input: { properties: { ...REPORT_FILTERS, emails: { type: "integer", description: "The number of emails from the first call." } } },
    async run({ session, args }) {
      if (!may(session.user, "requests.edit")) bad("forbidden");
      const { emails: agreed, ...filter } = args, q = await reportQuery(session, filter), now = await untoldIn(session, q);
      if (!now.emails) return { ok: true, emailed: 0, note: "Nobody Crumb may email is waiting to hear." };
      if (agreed !== now.emails) return { ok: false, sent: false, would_email: now.emails, requests: now.requests, note: `Nothing was sent. Show this to the person, then call again with emails: ${now.emails}.` };
      const r = ok(await notifyUntoldAll(q.toString()));
      return { ok: true, emailed: r.emailed, requests_without_an_email: r.skipped };
    },
  }),
  appTool({
    name: "save_dashboard",
    writes: true,
    description: "Make a dashboard, or change one with dashboard. What you leave out stays as it is. On a schedule it is emailed to teammates or posted to a Slack channel, never to customers. In Slack it shows no ARR.",
    input: {
      properties: {
        dashboard: { type: "string", description: "The name or id of the one to change. Leave it out for a new one." },
        name: { type: "string", description: "Up to 80 characters." }, cards: { type: "array", items: { type: "string" }, maxItems: 12, description: "In order, from list_dashboards." },
        shared: { type: "boolean", description: "Whether the whole team can open it." },
        filters: { type: "object", description: `Replaces its filters. The names get_report takes: ${Object.keys(REPORT_FILTERS).join(", ")}.` },
        schedule: { type: "object", description: "Like {\"every\": \"week\", \"weekday\": \"monday\", \"hour\": 9, \"time_zone\": \"America/New_York\", \"email\": [\"me\"], \"slack_channel\": \"product\"}. Replaces the schedule. {\"every\": \"never\"} stops it." },
      },
    },
    async run({ session, args, link }) {
      const { workspace, user } = session, edits = may(user, "requests.edit"), show = seesArr(session);
      const was = args.dashboard === undefined ? null : named(await listDashboards(workspace.id, user.id), args.dashboard, "dashboard");
      const cards = (args.cards as string[] | undefined) ?? was?.cards ?? ["kpis", "funnel", "top", "trend"];
      const wrong = (args.cards ? cards : []).filter(k => !CARDS.some(c => c.key === k && (show || !c.arr)));
      if (wrong.length) bad(`No card ${wrong.join(", ")} for your role. list_dashboards has the cards.`);
      if (args.shared === true && !edits) bad("Your role can't share a dashboard with the team.");
      if (args.filters) checkArgs({ properties: REPORT_FILTERS }, args.filters as Args);
      let schedule = was?.schedule ?? { freq: "off" as const };
      if (args.schedule) {
        const s = args.schedule as { every?: string; weekday?: string; hour?: number; time_zone?: string; email?: string[]; slack_channel?: string };
        checkArgs({ properties: SCHEDULE, required: ["every"] }, s as Args);
        if (s.every === "never") schedule = { freq: "off" };
        else {
          if (s.hour !== undefined && (s.hour < 0 || s.hour > 23)) bad("hour goes from 0 to 23.");
          try { new Intl.DateTimeFormat("en", { timeZone: s.time_zone }); } catch { bad(`No time zone "${s.time_zone}". Use one like America/New_York.`); }
          const recipients: string[] = [];
          for (const e of s.email ?? []) recipients.push((await findTeammate(session, e)).id);
          if (!edits && (s.slack_channel || recipients.some(id => id !== user.id))) bad("Your role can only send a dashboard to yourself.");
          if (!recipients.length && !s.slack_channel) bad("Name who gets it: email or slack_channel.");
          const name = s.slack_channel?.replace(/^#/, "").toLowerCase();
          const channels = name ? await slackChannelsFor(workspace) ?? bad("Connect Slack to post to a channel.") : [];
          const slack = name ? channels.find(c => c.name.toLowerCase() === name) ?? bad(`Crumb isn't in #${name}. Invite @Crumb to that channel first.`) : null;
          schedule = {
            freq: s.every === "day" ? "daily" : "weekly", hour: s.hour ?? 9, weekday: s.weekday ? WEEKDAYS.indexOf(s.weekday) : 1, tz: s.time_zone ?? was?.schedule.tz ?? "UTC", recipients, slack: slack && { id: slack.id, name: slack.name },
          };
        }
      }
      const { id } = ok(await saveDashboard({
        id: was?.id, name: text(args.name) ?? was?.name ?? bad("name is required for a new dashboard."), cards, schedule, shared: args.shared === undefined ? was?.shared ?? false : args.shared === true,
        query: args.filters ? (await reportQuery(session, args.filters as Args)).toString() : was?.query ?? "",
      }));
      return { ok: true, dashboard_id: id, sent: schedule.freq === "off" ? null : scheduleText(schedule), link: link(`/insights/dashboards/${id}`) };
    },
  }),
  appTool({
    name: "delete_dashboard",
    writes: true,
    description: "Delete a dashboard and its schedule, for everyone who opens it. The requests and numbers behind it stay. You can delete your own, and an admin a shared one.",
    input: { properties: { dashboard: { type: "string", description: "Its name or id." } }, required: ["dashboard"] },
    async run({ session, args }) {
      const d = named(await listDashboards(session.workspace.id, session.user.id), args.dashboard, "dashboard");
      ok(await deleteDashboard(d.id) as { ok: true } | { ok: false; error: string });
      return { ok: true, deleted: d.name };
    },
  }),
  appTool({
    name: "set_reply_target",
    writes: true,
    description: "Set how fast the team wants to send a first reply. It decides when an answer counts as late, for the whole team.",
    input: { properties: { hours: { type: "integer", description: "1, 4, 8, 24, 48 or 72." } }, required: ["hours"] },
    async run({ session, args }) {
      if (!may(session.user, "requests.edit")) bad("Your role can't change the reply target.");
      if (![1, 4, 8, 24, 48, 72].includes(Number(args.hours))) bad("hours must be 1, 4, 8, 24, 48 or 72.");
      ok(await setReplyTarget(Number(args.hours)));
      return { ok: true, hours: args.hours };
    },
  }),
  appTool({
    name: "refresh_summary",
    writes: true,
    description: "Let Crumb's AI write a new summary of what one customer, roadmap item or product area asks for. It takes up to a minute: get_summary has it. Uses one of the workspace's AI actions.",
    input: { properties: ABOUT, required: ["about", "name"] },
    async run({ session, args }) {
      const { kind, id } = await target(session, args);
      const r = await runSummary(kind, id, false);
      if (r.error) bad(r.error);
      return { ok: true, being_written: r.running };
    },
  }),
];

export const SECTION_KEYS = SECTIONS.map(s => s.key);
