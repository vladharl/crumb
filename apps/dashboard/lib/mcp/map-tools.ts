import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db, items, productAreas } from "@crumb/db";
import { importProductMap, listScanRepos, placeRequestsWithAi, saveProductMap, scanRepoForMap, setAreaOwner } from "@/app/(app)/areas/actions";
import { loadAreaTree, type Area } from "@/lib/areas";
import { MAP_STATUSES } from "@/lib/areas-url";
import type { Session } from "@/lib/auth";
import { flatten, subtreeEnd, type EditorRow } from "@/lib/map-outline";
import { can, may } from "@/lib/permissions";
import { cleanName, parseMapText } from "@/lib/product-map-parse";
import { appTool, bad, CODE, codeOf, findTeammate, inTurn, needCode, ok, text, usd } from "./app-session";

// The product map: themes, their areas and sub-areas, by name. The page's
// editor saves the whole map at once; these tools read it, change what was
// asked and save it back, so an area nobody named stays as it is.

const AREA = "A name, or its path when several share it: \"Billing / Invoices\".";
const NAMES = "Theme / Area / Sub-area";
const SPLIT = /\s+\/\s+/;

const editor = ({ user }: Session) => { if (!may(user, "roadmap.edit")) bad("Your role can't change the product map."); };

type Outline = Array<Pick<EditorRow, "id" | "name" | "depth">>;

/** The map in reading order. */
async function loadOutline(workspaceId: string): Promise<Outline> {
  const nodes = await db.select({ id: productAreas.id, parentId: productAreas.parentId, name: productAreas.name }).from(productAreas)
    .where(eq(productAreas.workspaceId, workspaceId)).orderBy(asc(productAreas.position), asc(productAreas.createdAt));
  const under = (parent: string | null, depth: number): Outline =>
    nodes.filter(n => n.parentId === parent).flatMap(n => [{ id: n.id, name: n.name, depth }, ...under(n.id, depth + 1)]);
  return under(null, 0);
}

function pathAt(rows: Outline, i: number): string {
  const parts = [rows[i]!.name];
  for (let j = i - 1, d = rows[i]!.depth; j >= 0 && d > 0; j--) if (rows[j]!.depth < d) { parts.unshift(rows[j]!.name); d = rows[j]!.depth; }
  return parts.join(" / ");
}

/** Where the named area is: by id, by full path, or by name when only one has it. */
function indexOf(rows: Outline, who: unknown): number {
  const q = text(who) ?? bad("Name an area.");
  const key = (v: string) => v.split(SPLIT).join(" / ").toLowerCase();
  const paths = rows.map((_, i) => pathAt(rows, i));
  const hits = rows.flatMap((r, i) => (r.id === q || key(paths[i]!) === key(q) ? [i] : []));
  const found = hits.length ? hits : rows.flatMap((r, i) => (r.name.toLowerCase() === q.toLowerCase() ? [i] : []));
  if (found.length > 1) bad(`Several areas are called "${q}": ${found.map(i => paths[i]).join(", ")}. Pass the whole path. Nothing was changed.`);
  return found[0] ?? bad(`No area "${q}" on the map. list_product_map has them. Nothing was changed.`);
}

export async function findArea(workspaceId: string, who: string): Promise<{ id: string; path: string }> {
  const rows = await loadOutline(workspaceId);
  const i = indexOf(rows, who);
  return { id: rows[i]!.id, path: pathAt(rows, i) };
}

const endOf = (rows: Outline, i: number) => subtreeEnd(rows as EditorRow[], i);

export const MAP_READ_TOOLS = [
  appTool({
    name: "list_product_map",
    description:
      "The product map: themes, areas and sub-areas, each with its open requests, customers, revenue, owner, how much of it is planned and what it still lacks an answer to. Also how many open requests aren't on the map. Pass area for one part in detail: its roadmap items and the requests with no plan. Amounts are US dollars, and null when your role hides ARR.",
    input: {
      properties: {
        area: { type: "string", description: AREA },
        statuses: { type: "array", items: { type: "string", enum: MAP_STATUSES }, description: "Count requests in these statuses. Leave it out for the open ones." },
        since: { type: "string", description: "Only requests whose status last changed on or after this day (YYYY-MM-DD)." },
        until: { type: "string", description: "Only requests whose status last changed before this day (YYYY-MM-DD)." },
      },
    },
    async run({ session, args, link }) {
      const day = (k: "since" | "until") => {
        const v = text(args[k]);
        if (!v) return undefined;
        const d = new Date(`${v}T00:00:00Z`);
        return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(d.getTime()) ? d : bad(`${k} must be a day like 2026-01-31.`);
      };
      const statuses = (args.statuses ?? []) as string[];
      const wrong = statuses.filter(s => !(MAP_STATUSES as string[]).includes(s));
      if (wrong.length) bad(`Unknown status ${wrong.join(", ")}. Use: ${MAP_STATUSES.join(", ")}.`);
      const tree = await loadAreaTree(session.workspace.id, { ...(statuses.length ? { statuses: new Set(statuses) } : {}), since: day("since"), until: day("until") });
      const show = can(session.user.perms!, "arr.view");
      const pct = (n: number) => Math.round(n * 100);
      const brief = (a: Area) => ({
        name: a.label, path: a.path, owner: a.owner, open_requests: a.open, customers: a.accounts, arr_usd: usd(a.arrCents, show),
        planned_percent: pct(a.coverageCount), unplanned_arr_usd: usd(a.unplannedArrCents, show), unanswered: a.unanswered, new_last_14_days: a.newRecent, shipped_last_90_days: a.shipped90,
      });
      const base = { on_no_area: tree.unplaced, link: link("/areas") };
      if (args.area) {
        const { id } = await findArea(session.workspace.id, String(args.area));
        const all = tree.themes.flatMap(t => [t, ...t.areas.flatMap(a => [a, ...a.subs])]);
        const a = all.find(x => x.name === id) ?? bad("not_found");
        // A role without ARR gets the oldest first, so the order shows no revenue rank.
        const asks = show ? a.unplanned : [...a.unplanned].sort((x, y) => y.ageDays - x.ageDays);
        const theme = tree.themes.find(t => t.name === id);
        return {
          ...base, ...brief(a), by_type: a.byType, requests_per_week_oldest_first: a.trend,
          stages: Object.fromEntries(Object.entries(a.stages).map(([k, v]) => [k, { requests: v.n, arr_usd: usd(v.arrCents, show) }])),
          areas: (theme ? theme.areas : a.subs).map(brief),
          roadmap_items: a.initiatives.map(i => ({ short_id: i.shortId, name: i.name, status: i.status, column: i.column, open_requests: i.open, arr_usd: usd(i.arrCents, show) })),
          requests_without_a_plan: asks.slice(0, 100).map(r => ({ short_id: r.shortId, title: r.title, type: r.type, status: r.status, customer: r.account, arr_usd: usd(r.arrCents, show), age_days: r.ageDays, answered: r.answered })),
          link: link(`/areas?area=${id}`),
        };
      }
      return {
        ...base,
        newest_on_no_area: tree.unplacedItems.map(i => ({ short_id: i.shortId, title: i.title })),
        themes: tree.themes.map(t => ({ ...brief(t), areas: t.areas.map(a => ({ ...brief(a), sub_areas: a.subs.map(brief) })) })),
      };
    },
  }),
];

const pair = (props: Record<string, string>, required: string[]) =>
  ({ type: "object", properties: Object.fromEntries(Object.entries(props).map(([k, description]) => [k, { type: "string", description }])), required });

export const MAP_WRITE_TOOLS = [
  appTool({
    name: "update_product_map",
    writes: true,
    description:
      "Change the product map: add, rename, move and remove areas, and say who owns them. Everything you don't name stays. The steps run in the order add, rename, move, remove, owners, and nothing is saved when one of them can't be done. Requests in an area you remove lose their place, so then the first call saves nothing and gives their number and a code. Move them first with place_requests, or call again with the same arguments and the code after the person's yes.",
    input: {
      properties: {
        add: { type: "array", maxItems: 100, items: { type: "string" }, description: `Paths like "${NAMES}". Missing levels above are made too, and one that exists is left alone.` },
        rename: { type: "array", maxItems: 100, items: pair({ area: AREA, name: "The new name, up to 80 characters." }, ["area", "name"]) },
        move: { type: "array", maxItems: 100, items: pair({ area: AREA, under: "The theme or area to put it under, or \"top\" to make it a theme.", before: "Put it right above this one instead, at the same level." }, ["area"]) },
        remove: { type: "array", maxItems: 100, items: { type: "string" }, description: "Areas to take off, with what is under them." },
        owners: { type: "array", maxItems: 100, items: pair({ area: AREA, owner: "A teammate's email, \"me\" or \"nobody\"." }, ["area", "owner"]) },
        code: CODE,
      },
    },
    async run({ session, args, link }) {
      editor(session);
      const ws = session.workspace.id;
      const list = <T>(k: string) => (args[k] ?? []) as T[];
      if (!["add", "rename", "move", "remove", "owners"].some(k => list(k).length)) bad("Nothing to change. Pass add, rename, move, remove or owners.");
      return inTurn(ws, async () => {
        let rows = await loadOutline(ws);
        const before = JSON.stringify(rows);
        const named = (v: string) => (v.length > 80 ? bad(`"${v}" is too long: a name takes up to 80 characters. Nothing was changed.`) : cleanName(v)) || bad("An area needs a name. Nothing was changed.");
        const taken = (at: number, name: string, not?: string) => {
          // The siblings: rows one level under the parent at `at` (-1 is the top).
          const depth = at < 0 ? 0 : rows[at]!.depth + 1;
          const end = at < 0 ? rows.length : endOf(rows, at);
          for (let i = at + 1; i < end; i++) if (rows[i]!.depth === depth && rows[i]!.id !== not && rows[i]!.name.toLowerCase() === name.toLowerCase()) return i;
          return -1;
        };
        const parentOf = (i: number) => { let p = i - 1; while (p >= 0 && rows[p]!.depth >= rows[i]!.depth) p--; return rows[i]!.depth === 0 ? -1 : p; };

        for (const path of list<string>("add")) {
          const parts = path.trim().split(SPLIT).map(named);
          if (parts.length > 3) bad(`"${path}" has ${parts.length} levels. The map has three: ${NAMES}. Nothing was changed.`);
          let at = -1;
          for (const [depth, name] of parts.entries()) {
            const there = taken(at, name);
            if (there >= 0) { at = there; continue; }
            const end = at < 0 ? rows.length : endOf(rows, at);
            rows = [...rows.slice(0, end), { id: randomUUID(), name, depth }, ...rows.slice(end)];
            at = end;
          }
        }
        for (const r of list<{ area: string; name: string }>("rename")) {
          const i = indexOf(rows, r.area), name = named(r.name.trim());
          if (taken(parentOf(i), name, rows[i]!.id) >= 0) bad(`There is already a "${name}" next to ${pathAt(rows, i)}. Nothing was changed.`);
          rows = rows.map((x, j) => (j === i ? { ...x, name } : x));
        }
        for (const m of list<{ area: string; under?: string; before?: string }>("move")) {
          const i = indexOf(rows, m.area);
          if (!m.under === !m.before) bad(`Say where ${pathAt(rows, i)} goes: under or before. Nothing was changed.`);
          const block = rows.slice(i, endOf(rows, i)), id = rows[i]!.id;
          const target = m.before ? indexOf(rows, m.before) : /^top$/i.test(m.under!.trim()) ? -1 : indexOf(rows, m.under);
          if (target >= i && target < i + block.length) bad(`${pathAt(rows, i)} can't go inside itself. Nothing was changed.`);
          const parent = m.before ? parentOf(target) : target;
          if (taken(parent, rows[i]!.name, id) >= 0) bad(`There is already a "${rows[i]!.name}" there. Nothing was changed.`);
          const depth = m.before ? rows[target]!.depth : target < 0 ? 0 : rows[target]!.depth + 1;
          const shift = depth - rows[i]!.depth;
          if (block.some(b => b.depth + shift > 2)) bad(`${pathAt(rows, i)} would sit below the third level. Nothing was changed.`);
          const anchor = target < 0 ? null : rows[target]!.id;
          const rest = rows.filter(r => !block.includes(r));
          const at = anchor === null ? rest.length : rest.findIndex(r => r.id === anchor);
          const put = m.before || anchor === null ? at : endOf(rest, at);
          rows = [...rest.slice(0, put), ...block.map(b => ({ ...b, depth: b.depth + shift })), ...rest.slice(put)];
        }
        const lose: Array<{ area: string; requests: number }> = [];
        for (const who of list<string>("remove")) {
          const i = indexOf(rows, who), gone = rows.slice(i, endOf(rows, i));
          const [held] = await db.select({ n: sql<number>`count(*)::int` }).from(items).where(and(eq(items.workspaceId, ws), inArray(items.productAreaId, gone.map(g => g.id))));
          if (held!.n) lose.push({ area: pathAt(rows, i), requests: held!.n });
          rows = rows.filter(r => !gone.includes(r));
        }
        const owners: Array<[string, string | null]> = [];
        for (const o of list<{ area: string; owner: string }>("owners")) {
          owners.push([rows[indexOf(rows, o.area)]!.id, /^nobody$/i.test(o.owner.trim()) ? null : (await findTeammate(session, o.owner)).id]);
        }
        if (rows.length > 400) bad(`The map holds up to 400 areas, and this would make ${rows.length}. Nothing was changed.`);

        if (lose.length) {
          const code = codeOf("update_product_map", ws, lose);
          if (!text(args.code)) return { ok: false, saved: false, requests_that_lose_their_place: lose, code, open: link("/areas/edit") };
          needCode(args.code, code, "update_product_map without a code");
        }

        if (JSON.stringify(rows) !== before) ok(await saveProductMap(flatten(rows.map(r => ({ ...r, count: 0 })))));
        for (const [id, owner] of owners) ok(await setAreaOwner(id, owner));
        return { ok: true, map: rows.map((_, i) => pathAt(rows, i)), link: link("/areas") };
      });
    },
  }),
  appTool({
    name: "import_product_map",
    writes: true,
    description:
      "Add a whole product map at once, from an outline, a Mermaid mindmap or JSON {\"themes\": [{\"name\", \"areas\": [{\"name\", \"children\"}]}]}. Three levels: themes, areas, sub-areas. In an outline or a mindmap, a single top line is taken for the product's name and dropped. It adds what is missing and removes nothing, unless replace is true. Crumb's AI then puts up to 40 open requests on the map, for one of the workspace's AI actions, where the plan has AI. replace: true throws the old map away first, with its owners and where every request sits. The first call then saves nothing and gives the numbers and a code. Call again with the code after the person's yes.",
    input: { properties: { map: { type: "string", description: "The map as text." }, replace: { type: "boolean" }, code: CODE }, required: ["map"] },
    async run({ session, args, link }) {
      editor(session);
      const draft = parseMapText(String(args.map).slice(0, 100_000));
      if (!draft.themes.length) bad(draft.warnings[0] ?? "No areas found in that text.");
      const ws = session.workspace.id;
      return inTurn(ws, async () => {
        const had = (await loadOutline(ws)).length, replace = args.replace === true && had > 0;
        if (replace) {
          const placed = await db.$count(items, and(eq(items.workspaceId, ws), isNotNull(items.productAreaId)));
          const code = codeOf("import_product_map", ws, draft.themes, had, placed);
          if (!text(args.code)) return { ok: false, saved: false, areas_that_go: had, requests_that_lose_their_place: placed, new_themes: draft.themes.map(t => t.name), warnings: draft.warnings, code };
          needCode(args.code, code, "import_product_map without a code");
        }
        const r = await importProductMap(draft.themes, replace ? "replace" : "merge", "import");
        if (!r.ok) return bad(r.error === "too_many" ? "A map holds up to 400 areas. Nothing was added." : r.error);
        const now = await loadOutline(ws);
        return { ok: true, areas_added: replace ? now.length : now.length - had, ...(replace ? { areas_removed: had } : {}), requests_placed_by_ai: r.placed, warnings: draft.warnings, map: now.map((_, i) => pathAt(now, i)), link: link("/areas") };
      });
    },
  }),
  appTool({
    name: "scan_repo_for_map",
    writes: true,
    description:
      "Let Crumb's AI draft a product map from a GitHub repository the workspace connected. Without repo it lists the repositories. The draft isn't saved: show it to the person, then pass it to import_product_map. Uses one AI action.",
    input: { properties: { repo: { type: "string", description: "Like acme/app." } } },
    async run({ session, args, link }) {
      editor(session);
      const repo = text(args.repo);
      if (!repo) {
        const r = ok(await listScanRepos());
        return { repos: r.repos, default_repo: r.defaultRepo, ai_available: r.ai, ...(r.repos.length ? {} : { connect_github: link("/settings/integrations#github") }) };
      }
      const r = await scanRepoForMap(repo);
      if (!r.ok) {
        return bad(({ ai_off: "Crumb's AI isn't available here.", no_github: "GitHub isn't connected. connect_tool has the link.", bad_repo: `Crumb can't see ${repo}. Call this without repo for the list.`,
          repo_unreadable: "GitHub didn't let Crumb read that repository.", no_result: "The scan found no areas." } as Record<string, string>)[r.error] ?? r.error);
      }
      return { saved: false, files_read: r.files, warnings: r.warnings, draft: { themes: r.themes.map(t => ({ name: t.name, areas: t.areas.map(a => ({ name: a.name, evidence: a.evidence, children: a.subs?.map(x => ({ name: x.name, evidence: x.evidence })) })) })) } };
    },
  }),
  appTool({
    name: "place_requests_with_ai",
    writes: true,
    description:
      "Let Crumb's AI put the 40 newest open requests that aren't on the product map in the area that fits. A request that fits nowhere stays off. Uses one of the workspace's AI actions. To place requests yourself, use place_requests.",
    async run({ session }) {
      editor(session);
      const r = await placeRequestsWithAi();
      if (!r.ok) bad(({ ai_off: "Crumb's AI isn't available here.", no_areas: "The map has no areas yet. import_product_map or update_product_map adds them.", ai_failed: "The AI didn't answer. Try again." } as Record<string, string>)[r.error] ?? r.error);
      return { ok: true, placed: ok(r).placed, looked_at: ok(r).tried };
    },
  }),
];
