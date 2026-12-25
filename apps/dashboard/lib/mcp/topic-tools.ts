import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, signalEvals, signals } from "@crumb/db";
import { uploadOutcomes } from "@/app/(app)/signals/impact/actions";
import { addTopic, changeTopic, placeSignal, reviewSample, uploadGoldSet } from "@/app/(app)/signals/topics/actions";
import type { Session } from "@/lib/auth";
import { can, may } from "@/lib/permissions";
import { accuracyReport, reviewSample as toCheck } from "@/lib/signals/accuracy";
import { impactReport, isSignificant, parseOutcomes, type Outcome } from "@/lib/signals/impact";
import { listSignals, releaseDetail, releaseList, signalOptions, signalSummary } from "@/lib/signals/query";
import { parseSignalScope, RANGES, type SignalScope } from "@/lib/signals/scope";
import { accountIdsByName } from "@/lib/signals/store";
import { releaseTopics, taxonomyHistory, topicDetail, topicTable, type TopicRow } from "@/lib/signals/topic-query";
import { appTool, bad, CODE, codeOf, needCode, ok, text, usd, type Args } from "./app-session";
import { named } from "./views";

// Reviews, comments and surveys that aren't requests ("feedback"), and the
// topics Crumb sorts them into. These are the pages under Reports.

const FILTERS = {
  range: { type: "string", enum: RANGES.map(r => r.key), description: "Default 30d." },
  source: { type: "string", description: "Like appstore, googleplay or reddit." }, channel: { type: "string", enum: ["production", "beta", "all"], description: "Released apps (the default), beta builds or both." },
  platform: { type: "string", enum: ["ios", "android", "web", "other"] }, version: { type: "string" },
  rating: { type: "string", enum: ["low", "1", "2", "3", "4", "5"], description: "Stars. low is 1 or 2." }, language: { type: "string", description: "A code like en or de." },
};
const TOPIC = { type: "string", description: "A topic's name or id." };

const scopeOf = (args: Args, more: Record<string, string | undefined> = {}): SignalScope => {
  const s = (k: string) => text(args[k]) ?? undefined;
  return parseSignalScope({ t: s("range"), kind: s("source"), channel: s("channel"), platform: s("platform"), version: s("version"), rating: s("rating"), lang: s("language"), q: s("query"), ...more });
};
const editor = ({ user }: Session) => { if (!may(user, "requests.edit")) bad("Your role can't change topics."); };
const round = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);

async function topics(s: Session, scope = parseSignalScope({ channel: "all" })) {
  const table = await topicTable(s.workspace.id, scope);
  return { ...table, all: table.rows.flatMap(r => [r, ...r.children]) };
}
const findTopic = async (s: Session, who: unknown): Promise<TopicRow> => named((await topics(s)).all, who, "topic");
/** A topic's id, or null for "none". */
const topicOrNone = async (rows: TopicRow[], who: unknown) => (/^none$/i.test(String(who).trim()) ? null : named(rows, who, "topic").id);

const row = (t: TopicRow): Record<string, unknown> => ({
  topic_id: t.id, name: t.name, description: t.description, new_from_ai: t.status === "emerging", feedback: t.cur, before: t.prev, clear_change: t.significant,
  sentiment: round(t.sentiment), negative: t.negative, ...(t.children.length ? { sub_topics: t.children.map(row) } : {}),
});
type Listed = Awaited<ReturnType<typeof listSignals>>[number];
const feedback = (r: Listed) => ({
  feedback_id: r.id, text: r.body.slice(0, 1000), title: r.title, gist: r.gist, source: r.kind, rating: r.rating, at: r.occurred_at, author: r.author, customer: r.account,
  topic: r.topic, sentiment: round(r.sentiment), platform: r.platform, version: r.app_version, language: r.lang, on_request: r.short_id, url: r.url,
});

/** Rows as the file the page's upload takes. */
const upload = (rows: unknown, name?: string) => {
  const form = new FormData();
  form.set("file", new File([JSON.stringify(rows)], "rows.json", { type: "application/json" }));
  if (name) form.set("name", name);
  return form;
};

export const TOPIC_READ_TOOLS = [
  appTool({
    name: "list_topics",
    description:
      "The topics Crumb sorts reviews, comments and other feedback into, with how much each one has, the period before and how it sounds (-1 to 1). Pass topic for one in detail: weeks, versions, languages, sources and examples. Pass history: true for the changes to the topic tree.",
    input: { properties: { topic: TOPIC, ...FILTERS, history: { type: "boolean" } } },
    async run({ session, args, link }) {
      const ws = session.workspace.id, scope = scopeOf(args), t = await topics(session, scope);
      const log = args.history === true ? { changes: (await taxonomyHistory(ws, 50)).map(v => ({ version: v.version, change: v.note, by: v.by, at: v.created_at })) } : {};
      if (args.topic === undefined) return { feedback: t.total, before: t.prevTotal, in_no_topic: t.unsorted, topics: t.rows.map(row), ...log, link: link("/signals/topics") };
      const one = named(t.all, args.topic, "topic");
      const [d, examples] = await Promise.all([topicDetail(ws, scope, [one.id, ...one.children.map(c => c.id)]), listSignals(ws, { ...scope, topic: one.id }, 15)]);
      const split = (rows: typeof d.kinds) => rows.map(r => ({ name: r.v === "—" ? "not recorded" : r.v, feedback: r.n, sentiment: round(r.sent) }));
      return {
        ...row(one), parent: t.all.find(x => x.id === one.parentId)?.name ?? null, link: link(`/signals/topics/${one.id}`),
        weeks: d.weeks.map(w => ({ week: w.wk, feedback: w.n, sentiment: round(w.sent) })), versions: split(d.versions), languages: split(d.langs), sources: split(d.kinds),
        examples: examples.map(feedback), ...log,
      };
    },
  }),
  appTool({
    name: "list_feedback",
    description:
      "Search and read reviews, comments and other feedback that isn't a request, newest first or lowest rated first, with totals. topic \"none\" lists what sits in no topic. to_check: true returns a sample the AI sorted that nobody checked yet: answer it with place_feedback and checked: true.",
    input: {
      properties: {
        query: { type: "string", description: "Words to search for." }, topic: { type: "string", description: "A topic's name or id, or \"none\"." }, ...FILTERS,
        sort: { type: "string", enum: ["new", "low"], description: "low puts the lowest rated first." }, to_check: { type: "boolean" },
        limit: { type: "integer", description: "Max rows (default 25, max 100)." }, offset: { type: "integer" },
      },
    },
    async run({ session, args, link }) {
      const ws = session.workspace.id, limit = Math.min(Math.max(1, Number(args.limit ?? 25)), 100), offset = Math.max(0, Number(args.offset ?? 0));
      if (args.to_check === true) {
        const rows = await toCheck(ws, limit);
        return { to_check: rows.map(r => ({ feedback_id: r.id, text: r.body.slice(0, 1000), title: r.title, gist: r.gist, source: r.kind, rating: r.rating, ai_topic: r.topic, ai_sentiment: round(r.sentiment), at: r.occurred_at })), link: link("/signals/topics/review") };
      }
      const topic = args.topic === undefined ? undefined : /^none$/i.test(String(args.topic)) ? "none" : (await findTopic(session, args.topic)).id;
      const scope = scopeOf(args, { topic, sort: text(args.sort) ?? undefined });
      const [sum, rows, options] = await Promise.all([signalSummary(ws, scope), listSignals(ws, scope, limit, offset), signalOptions(ws, scope)]);
      return {
        total: sum.total, before: sum.prev, average_rating: round(sum.avgRating), rated: sum.rated, one_or_two_stars: sum.low, by_source: sum.byKind.map(k => ({ source: k.kind, feedback: k.n })),
        next_offset: offset + rows.length < sum.total ? offset + rows.length : null, feedback: rows.map(feedback),
        can_filter_by: { source: options.kinds, platform: options.platforms, version: options.versions.slice(0, 20), language: options.langs }, link: link("/signals"),
      };
    },
  }),
  appTool({
    name: "compare_releases",
    description: "One app version next to the one before it: feedback, ratings, low ratings, devices, and which topics people wrote about more or less. Without version, the newest.",
    input: { properties: { platform: FILTERS.platform, version: FILTERS.version, range: { ...FILTERS.range, description: "Default 90d." }, source: FILTERS.source, language: FILTERS.language } },
    async run({ session, args, link }) {
      const ws = session.workspace.id, scope = { ...scopeOf({ range: "90d", ...args }), channel: "all" as const, version: null };
      const platform = scope.platform ?? (await signalOptions(ws, scope)).platforms.sort((a, b) => Number(a === "web") - Number(b === "web"))[0];
      const all = platform ? await releaseList(ws, scope, platform) : [];
      if (!platform || !all.length) return { versions: [], note: "No feedback names an app version in this range." };
      const at = args.version === undefined ? 0 : all.findIndex(r => r.version === args.version);
      if (at < 0) bad(`No feedback on version ${String(args.version)} for ${platform}. There is some on: ${all.slice(0, 20).map(r => r.version).join(", ")}.`);
      const side = async (r: (typeof all)[number] | undefined) => {
        if (!r) return null;
        const d = await releaseDetail(ws, { ...scope, platform }, r);
        return { version: d.version, feedback: d.n, average_rating: round(d.avg), rated: d.rated, one_or_two_stars: d.low, beta_feedback: d.beta, first_seen: d.first, devices: d.devices.map(x => ({ name: x.v, feedback: x.n })), os_versions: d.os.map(x => ({ name: x.v, feedback: x.n })) };
      };
      const [cur, before, shifts] = await Promise.all([side(all[at]), side(all[at + 1]), releaseTopics(ws, scope, platform, all[at]!.version, all[at + 1]?.version ?? null)]);
      return {
        platform, release: cur, before, topics: shifts.map(t => ({ name: t.name, feedback: t.cur, before: t.prev, share: round(t.curShare), share_before: round(t.prevShare) })),
        versions: all.slice(0, 30).map(r => r.version), link: link(`/signals/releases?${new URLSearchParams({ platform, version: all[at]!.version })}`),
      };
    },
  }),
  appTool({
    name: "get_topic_impact",
    description:
      "Whether customers who raised a topic left (churn) or bought (convert) more often than the others, from uploaded outcomes and CRM deals. reading says when there are too few to tell or it could be chance. It shows a link, not a cause. Amounts are US dollars, and null when your role hides ARR.",
    input: { properties: { outcome: { type: "string", enum: ["churn", "convert"], description: "Default churn." }, days: { type: "integer", description: "How long after the feedback an outcome counts, up to 365. Default 90." }, topic: TOPIC } },
    async run({ session, args, link }) {
      const outcome = (args.outcome ?? "churn") as Outcome, show = can(session.user.perms!, "arr.view");
      const r = await impactReport(session.workspace.id, outcome, Math.min(Math.max(1, Number(args.days ?? 90)), 365), 365, args.topic === undefined ? undefined : (await findTopic(session, args.topic)).id);
      return {
        outcome, days: r.days, customers_who_wrote_in: r.customers, with_outcome: r.withOutcome, outcomes_uploaded: r.outcomes.uploaded, outcomes_from_crm: r.outcomes.crm,
        topics: r.rows.map(t => ({
          name: t.name, raised_it: t.n, of_them_with_outcome: t.x, others: t.baseN, others_with_outcome: t.baseX, rate: round(t.rate), rate_of_others: round(t.baseRate),
          reading: !t.enough ? "too few to tell" : !isSignificant(t) ? "could be chance" : t.rate > t.baseRate ? "higher" : "lower", value_usd: usd(t.valueCents, show), arr_usd: usd(t.arrCents, show),
        })),
        link: link("/signals/impact"),
      };
    },
  }),
  appTool({
    name: "get_topic_accuracy",
    description: "How often the AI puts feedback in the right topic and reads its sentiment right, from the team's checks in the last 90 days, plus the results of test_topics.",
    async run({ session, link }) {
      const ws = session.workspace.id;
      const [r, tests] = await Promise.all([
        accuracyReport(ws),
        db.select({ id: signalEvals.id, name: signalEvals.name, status: signalEvals.status, error: signalEvals.error, result: signalEvals.result, at: signalEvals.createdAt }).from(signalEvals)
          .where(eq(signalEvals.workspaceId, ws)).orderBy(desc(signalEvals.createdAt)).limit(10),
      ]);
      const share = (ci: typeof r.sample.ci) => ci && { share: round(ci.p), at_least: round(ci.lo), at_most: round(ci.hi) };
      return {
        days: r.days, topic: { checked: r.sample.checked, right: r.sample.right, ...share(r.sample.ci) }, sentiment: { checked: r.sentiment.checked, right: r.sentiment.agree, ...share(r.sentiment.ci) },
        corrections: r.corrections, by_topic: r.topics.map(t => ({ name: t.name, checked: t.checked, right: t.right, moved_out: t.movedOut, missed: t.missed })),
        tests: tests.map(t => ({
          name: t.name, status: t.status, error: t.error, at: t.at.toISOString(),
          ...(t.result ? { rows: t.result.n, topic_right: t.result.topic.correct, topic_labeled: t.result.topic.labeled, in_no_topic: t.result.topic.abstained, sentiment_right: t.result.sentiment.correct, sentiment_labeled: t.result.sentiment.labeled, mix_ups: t.result.topic.confusion.slice(0, 10) } : {}),
          link: t.status === "done" ? link(`/signals/topics/accuracy/${t.id}`) : null,
        })),
        link: link("/signals/topics/accuracy"),
      };
    },
  }),
];

export const TOPIC_WRITE_TOOLS = [
  appTool({
    name: "add_topic",
    writes: true,
    description: "Add a topic for feedback. Topics go two levels deep. On Cloud the AI starts to sort feedback into it, which uses one of the workspace's AI actions.",
    input: { properties: { name: { type: "string", description: "Up to 80 characters." }, description: { type: "string", description: "What belongs in it. The AI reads this." }, parent: { type: "string", description: "The topic it goes under." } }, required: ["name"] },
    async run({ session, args, link }) {
      editor(session);
      const parentId = args.parent === undefined ? null : (await findTopic(session, args.parent)).id;
      const { id } = ok(await addTopic({ name: String(args.name), description: text(args.description) ?? "", parentId }));
      return { ok: true, topic_id: id, link: link(`/signals/topics/${id}`) };
    },
  }),
  appTool({
    name: "update_topic",
    writes: true,
    description:
      "Rename or describe a topic, move it under another one, or keep one the AI found (keep: true). merge_into and retire drop how its feedback is sorted and nobody can undo that, so with feedback in it the first call changes nothing and says what would move, with a code. Call again with the code after the person's yes.",
    input: {
      properties: {
        topic: TOPIC, name: { type: "string" }, description: { type: "string", description: "An empty text clears it." }, parent: { type: "string", description: "The topic to move it under, or \"none\" for the top level." },
        keep: { type: "boolean" }, merge_into: { type: "string", description: "The topic that gets its feedback." }, retire: { type: "boolean" }, code: CODE,
      },
      required: ["topic"],
    },
    async run({ session, args, link }) {
      editor(session);
      const { all } = await topics(session), t = named(all, args.topic, "topic");
      const ends = args.merge_into !== undefined || args.retire === true, edits = ["name", "description", "parent", "keep"].filter(k => args[k] !== undefined);
      if (!ends && !edits.length) bad("Nothing to change. Pass name, description, parent, keep, merge_into or retire.");
      if (ends && (edits.length || (args.merge_into !== undefined && args.retire === true))) bad("Do merge_into or retire on its own.");
      if (args.keep === true && t.status !== "emerging") bad(`"${t.name}" is a regular topic already.`);
      const parentId = args.parent === undefined ? undefined : await topicOrNone(all, args.parent);
      if (ends) {
        const into = args.merge_into === undefined ? null : named(all, args.merge_into, "topic");
        const n = await db.$count(signals, and(eq(signals.workspaceId, session.workspace.id), inArray(signals.topicId, [t.id, ...t.children.map(c => c.id)])));
        if (n || t.children.length) {
          const subs = t.children.map(c => c.name), code = codeOf("update_topic", t.id, t.name, into?.id ?? null, n, subs);
          if (!text(args.code)) {
            return { ok: false, changed: false, feedback_in_it: n, sub_topics: subs, then: into ? `All its feedback moves to "${into.name}", and this topic goes away.` : "Its feedback goes back to no topic, and Crumb stops putting new feedback in it.", code, open_to_decide: link(`/signals/topics/${t.id}`) };
          }
          needCode(args.code, code, "update_topic without a code");
        }
        ok(await changeTopic(t.id, into ? { kind: "merge", intoId: into.id } : { kind: "retire" }));
        return { ok: true, [into ? "merged_into" : "retired"]: into?.name ?? t.name };
      }
      if (parentId !== undefined) ok(await changeTopic(t.id, { kind: "move", parentId }));
      if (args.name !== undefined || args.description !== undefined) {
        ok(await changeTopic(t.id, { kind: "rename", name: text(args.name) ?? t.name, description: args.description === undefined ? t.description : text(args.description) }));
      } else if (args.keep === true) ok(await changeTopic(t.id, { kind: "confirm" }));
      return { ok: true, topic_id: t.id, link: link(`/signals/topics/${t.id}`) };
    },
  }),
  appTool({
    name: "place_feedback",
    writes: true,
    description:
      "Put pieces of feedback in the right topic, or in none. The AI learns from it, and the accuracy report counts it. With checked: true it answers the sample of list_feedback to_check: give the topic that is right, also when the AI had it right, and the sentiment.",
    input: {
      properties: {
        placements: {
          type: "array", maxItems: 50, items: { type: "object", properties: { feedback_id: { type: "string" }, topic: { type: "string", description: "A name or id, or \"none\"." }, sentiment: { type: "string", enum: ["negative", "mixed", "positive"] } }, required: ["feedback_id", "topic"] },
        },
        checked: { type: "boolean" },
      },
      required: ["placements"],
    },
    async run({ session, args }) {
      editor(session);
      const list = args.placements as Array<{ feedback_id: string; topic: string; sentiment?: "negative" | "mixed" | "positive" }>, checked = args.checked === true;
      if (!checked && list.some(p => p.sentiment)) bad("sentiment goes with checked: true.");
      const { all } = await topics(session), to: Array<string | null> = [];
      for (const p of list) to.push(await topicOrNone(all, p.topic));
      const uuid = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i, ids = list.map(p => p.feedback_id.toLowerCase());
      const found = new Set(ids.every(i => uuid.test(i)) && ids.length ? (await db.select({ id: signals.id }).from(signals).where(and(eq(signals.workspaceId, session.workspace.id), inArray(signals.id, ids)))).map(r => r.id) : []);
      const missing = ids.filter(i => !found.has(i));
      if (missing.length) bad(`No feedback ${missing.join(", ")} in this workspace. Nothing was changed.`);
      for (const [i, p] of list.entries()) {
        ok(checked ? await reviewSample(ids[i]!, to[i]!, p.sentiment ? ({ negative: -1, mixed: 0, positive: 1 } as const)[p.sentiment] : null) : await placeSignal(ids[i]!, to[i]!));
      }
      return { ok: true, placed: list.length };
    },
  }),
  appTool({
    name: "import_outcomes",
    writes: true,
    description:
      "Load who left or bought and when, for get_topic_impact. Without apply: true it only says what it would add. The same customer, outcome and day is never added twice. Nobody is emailed, and customers aren't changed.",
    input: {
      properties: {
        rows: {
          type: "array", maxItems: 1000, description: "Each row needs customer or email.",
          items: { type: "object", properties: { customer: { type: "string", description: "Its name in Crumb." }, email: { type: "string" }, outcome: { type: "string", enum: ["churned", "converted"] }, date: { type: "string", description: "Like 2026-01-31." }, value_usd: { type: "number" } }, required: ["outcome", "date"] },
        },
        apply: { type: "boolean" },
      },
      required: ["rows"],
    },
    async run({ session, args }) {
      editor(session);
      const rows = (args.rows as Args[]).map(({ value_usd, ...r }) => ({ ...r, value: value_usd ?? 0 }));
      const p = parseOutcomes(JSON.stringify(rows));
      if (p.error) bad(p.error);
      if (args.apply !== true) {
        const known = await accountIdsByName(session.workspace.id, p.rows.flatMap(r => r.account ?? []));
        const lost = p.rows.filter(r => !r.person && !(r.account && known.has(r.account.toLowerCase())));
        return { applied: false, would_add_up_to: p.rows.length - lost.length, skipped: p.skipped, customers_not_in_crumb: [...new Set(lost.map(r => r.account))].slice(0, 50) };
      }
      const r = ok(await uploadOutcomes(upload(rows)));
      return { applied: true, added: r.added, skipped: r.skipped, customers_not_in_crumb: r.unmatched };
    },
  }),
  appTool({
    name: "test_topics",
    writes: true,
    description: "Test the AI on feedback you labeled yourself: a text with the topic it belongs in, its sentiment, or both. Nothing is saved as feedback. It runs in the background and uses the workspace's AI actions: get_topic_accuracy has the result.",
    input: {
      properties: {
        name: { type: "string" },
        rows: { type: "array", maxItems: 1000, items: { type: "object", properties: { text: { type: "string" }, topic: { type: "string", description: "Or \"none\"." }, sentiment: { type: "string", enum: ["negative", "neutral", "positive"] } }, required: ["text"] } },
      },
      required: ["rows"],
    },
    async run({ session, args }) {
      editor(session);
      const r = ok(await uploadGoldSet(upload(args.rows, text(args.name) ?? "Test from an assistant")) as { ok: true; rows: number; skipped: number } | { ok: false; error: string });
      return { ok: true, queued: r.rows, skipped: r.skipped };
    },
  }),
];
