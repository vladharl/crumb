import "server-only";
import { createView, deleteView, shareView, updateView } from "@/lib/views/actions";
import { deleteInsightView, saveInsightView } from "@/app/(app)/insights/actions";
import { loadBoard } from "@/app/(app)/initiatives/load";
import { DEFAULT_COLUMNS, GROUP_OPTIONS, readFilters, viewQuery } from "@/app/(app)/inbox/view-query";
import { shownColumns, type Column } from "@/app/(app)/inbox/columns";
import { loadSetup } from "@/app/(app)/inbox/load";
import type { Session } from "@/lib/auth";
import { describeQuery } from "@/lib/dashboards";
import { can, may } from "@/lib/permissions";
import { loadViews, mayShare, shareWith } from "@/lib/views/db";
import { active, describe, type Field } from "@/lib/views/query";
import { GROUPS as BOARD_GROUPS, readRoadmap, roadmapFields, roadmapQuery, SORTS as BOARD_SORTS, writeRoadmap } from "@/lib/views/roadmap";
import type { Audience, Page } from "@/lib/views/url";
import { appTool, bad, checkArgs, findTeammate, ok, text, type Args } from "./app-session";
import { REPORT_FILTERS, reportQuery, reportViews, SECTION_KEYS } from "./report-tools";
import { COLUMNS, readInbox, REVERSE, SORT, sortName, TABS } from "./request-read-tools";
import { readBoard } from "./roadmap-tools";
import { fieldsOut, findView, named } from "./views";

// Saved views: a filter, a sort and a grouping of the Inbox, the roadmap or
// Reports under a name, for one person, some teammates or everyone.

const PAGES = ["inbox", "roadmap", "reports"] as const;
const PAGE = { type: "string", enum: PAGES };
const PATHS = { inbox: "/inbox", roadmap: "/initiatives" } as const;

const STATE = {
  inbox: { tab: { type: "string", enum: Object.keys(TABS) }, sort: SORT, reverse: REVERSE, columns: COLUMNS, group: { type: "string", enum: GROUP_OPTIONS.map(g => g.value) }, assignee: { type: "string" }, query: { type: "string" }, filters: { type: "array", maxItems: 20, items: { type: "object" } }, match: { type: "string", enum: ["all", "any"] } },
  roadmap: { layout: { type: "string", enum: ["board", "list"] }, sort: { type: "string", enum: BOARD_SORTS.map(o => o.value) }, group: { type: "string", enum: BOARD_GROUPS.map(g => g.value) }, filters: { type: "array", maxItems: 20, items: { type: "object" } }, match: { type: "string", enum: ["all", "any"] } },
  reports: { section: { type: "string", enum: SECTION_KEYS }, ...REPORT_FILTERS },
};

async function fieldsOf(s: Session, page: Page): Promise<{ fields: Field[]; arrHidden: boolean; columns?: Column[] }> {
  if (page === "inbox") return loadSetup(s);
  return { fields: roadmapFields((await loadBoard(s)).lists), arrHidden: !can(s.user.perms!, "arr.view") };
}

/** "me", "everyone" or teammates' emails. */
async function readAudience(s: Session, list: string[]): Promise<{ audience: Audience; people: string[] }> {
  const all = list.map(x => x.trim().toLowerCase());
  if (all.includes("everyone")) return { audience: "everyone", people: [] };
  const people: string[] = [];
  for (const e of all) if (e !== "me") people.push((await findTeammate(s, e)).id);
  return { audience: people.length ? "some" : "me", people };
}

export const VIEW_READ_TOOLS = [
  appTool({
    name: "list_saved_views",
    description:
      "The saved views you can open on the Inbox, the roadmap and Reports, with what each one filters and who has it. Open one with view in list_inbox, list_roadmap_items or get_report. With page inbox or roadmap it also lists the fields a filter there can use, their ops and values.",
    input: { properties: { page: PAGE } },
    async run({ session, args, link }) {
      const out: Record<string, unknown> = {};
      for (const page of ["inbox", "roadmap"] as const) {
        if (args.page && args.page !== page) continue;
        const [views, { fields, arrHidden, columns = [] }, team] = await Promise.all([loadViews(session, page), fieldsOf(session, page), shareWith(session)]);
        const name = new Map(team.map(t => [t.id, t.name]));
        out[page] = views.map(v => {
          const p = new URLSearchParams(v.query), r = page === "roadmap" ? readRoadmap(p) : null, i = page === "inbox" ? readFilters(p) : null;
          return {
            id: v.id, name: v.name, mine: v.mine, shared_with: v.audience === "some" ? (v.mine ? v.people.flatMap(id => name.get(id) ?? []) : "you and others") : v.audience,
            filters: describe(active((r ?? i)!.q, fields, arrHidden).q, fields) || null, sort: i ? sortName(i.sort, { columns }) : r!.sort, group: (r ?? i)!.group,
            ...(i ? { tab: Object.entries(TABS).find(([, t]) => t === i.tab)![0], search: p.get("q"), reverse: i.reverse, columns: shownColumns(columns, i.cols ?? DEFAULT_COLUMNS).map(c => c.label) } : { layout: r!.as }), link: link(`${PATHS[page]}?view=${v.id}`),
          };
        });
        if (args.page) out.filter_fields = fieldsOut(fields, arrHidden);
      }
      if (!args.page || args.page === "reports") {
        out.reports = (await reportViews(session)).map(v => ({
          id: v.id, name: v.name, mine: v.workspaceUserId === session.user.id, shared_with: v.shared ? "everyone" : "me", filters: describeQuery(v.query) ?? "Several filters", link: link(`/insights?${v.query}`),
        }));
      }
      return out;
    },
  }),
];

export const VIEW_WRITE_TOOLS = [
  appTool({
    name: "save_view",
    writes: true,
    description:
      "Save a view of the Inbox, the roadmap or Reports under a name, or change one with view. state is what the page shows: for inbox the arguments of list_inbox (tab, sort, reverse, columns, assignee, query, filters, match) and group, for roadmap layout, sort, group, filters and match, for reports section and the filters of get_report. Report views can't be changed: delete one and save it again. Changing a shared view changes it for everyone who has it.",
    input: {
      properties: {
        page: PAGE, view: { type: "string", description: "The name or id of the one to change. Leave it out for a new one." }, name: { type: "string", description: "For a new one, up to 60 characters." },
        state: { type: "object", description: "Replaces the whole state." },
        share_with: { type: "array", items: { type: "string" }, maxItems: 50, description: "[\"me\"], [\"everyone\"] or teammates' emails. A new view is for you only when you leave it out. Reports take me or everyone." },
      },
      required: ["page"],
    },
    async run({ session, args, link }) {
      const page = args.page as (typeof PAGES)[number], state = args.state as Args | undefined, share = args.share_with as string[] | undefined;
      if (args.view === undefined && !state) bad("state is required for a new view.");
      if (args.view !== undefined && args.name !== undefined) bad("A view keeps its name. Leave name out to change it, or view to save a new one.");
      if (state) checkArgs({ properties: STATE[page] }, state);
      const name = text(args.name);
      if (args.view === undefined && !name) bad("name is required for a new view.");
      const to = share ? await readAudience(session, share) : null;

      if (page === "reports") {
        if (args.view !== undefined) return bad("A report view can't be changed. Delete it with delete_view and save it again.");
        if (to?.audience === "some") bad("A report view is for you or for everyone.");
        if (to?.audience === "everyone" && !may(session.user, "requests.edit")) bad("Your role can't share views.");
        if (state!.section === "revenue" && !can(session.user.perms!, "arr.view")) bad("Your role can't see the Revenue report.");
        const p = await reportQuery(session, state!);
        if (state!.section) p.set("v", String(state!.section));
        const { id } = ok(await saveInsightView({ name: name!, query: p.toString(), shared: to?.audience === "everyone" }));
        return { ok: true, view_id: id, name, link: link(`/insights?${p}`) };
      }

      if (to && to.audience !== "me" && !mayShare(session, page)) bad("Your role can't share views.");
      const was = args.view === undefined ? null : await findView(session, page, args.view);
      if (was && !was.mine) bad(`"${was.name}" is someone else's view. Save your own copy with a new name.`);
      let query: string | null = null;
      if (state && page === "inbox") query = viewQuery((await readInbox(session, state, await loadSetup(session))).params);
      if (state && page === "roadmap") query = roadmapQuery(writeRoadmap(readBoard(state, (await loadBoard(session)).lists, !can(session.user.perms!, "arr.view"))));
      if (state && !query) bad("That is how the page opens anyway. Give state a filter, a sort or a group.");
      if (!was) {
        const { view } = ok(await createView(page, name!, query!, to?.audience ?? "me", to?.people ?? []));
        return { ok: true, view_id: view.id, name: view.name, shared_with: view.audience, link: link(`${PATHS[page]}?view=${view.id}`) };
      }
      if (query) ok(await updateView(was.id, query));
      if (to) ok(await shareView(was.id, to.audience, to.people));
      return { ok: true, view_id: was.id, name: was.name, shared_with: to?.audience ?? was.audience, link: link(`${PATHS[page]}?view=${was.id}`) };
    },
  }),
  appTool({
    name: "delete_view",
    writes: true,
    description: "Delete a saved view, for everyone who has it. The requests and roadmap items in it stay. You can delete your own, and an admin shared report views.",
    input: { properties: { page: PAGE, view: { type: "string", description: "Its name or id." } }, required: ["page", "view"] },
    async run({ session, args }) {
      if (args.page === "reports") {
        const v = named(await reportViews(session), args.view, "report view");
        if (v.workspaceUserId !== session.user.id && !may(session.user, "settings.manage")) bad("Only its owner or an admin can delete it.");
        ok(await deleteInsightView(v.id));
        return { ok: true, deleted: v.name };
      }
      const v = await findView(session, args.page as Page, args.view);
      if (!v.mine) bad(`"${v.name}" is someone else's view.`);
      ok(await deleteView(v.id));
      return { ok: true, deleted: v.name };
    },
  }),
];
