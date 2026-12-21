import { Suspense } from "react";
import { AiSummary } from "@/components/AiSummary";
import Link from "next/link";
import { PageHead } from "@crumb/ui";
import { asc, eq } from "drizzle-orm";
import { db, workspaceUsers } from "@crumb/db";
import { getActiveSession } from "@/lib/server";
import { loadAreaTree } from "@/lib/areas";
import { resolveRange } from "@/lib/areas-range";
import { MAP_STATUSES, isDefaultStatuses, mapHref, type MapState, type MapView, type SizeBy } from "@/lib/areas-url";
import { productMapAiConfigured } from "@/lib/ai/product-map";
import { AreaDetail, VIEWS } from "./views";
import { NestedView, OrgView, RadialView } from "./trees";
import { MapControls } from "./MapControls";
import { MapSetup } from "./MapSetup";
import { UnplacedBar } from "./UnplacedBar";
import { DetailReveal } from "./DetailReveal";
import { FlipStage } from "./MapMotion";
import s from "./areas.module.css";

import { filterable, hasAccountFilters, readAccountFilters } from "@/lib/account-filters";
import { filterCohorts } from "@/lib/integrations/analytics/cohorts";
import { listFields } from "@/lib/custom-fields-db";
import { getPerms } from "@/lib/permissions-server";
import { can } from "@/lib/permissions";
import { maskArrDeep } from "@/lib/arr-mask";

export const dynamic = "force-dynamic";
export const metadata = { title: "Product map" };

export default async function AreasPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { workspace, user } = await getActiveSession();
  const canEdit = user.role === "admin" || user.role === "pm";
  // ?s=shipped,planned picks the statuses to count; none means open ones.
  const asked = (sp.s ?? "").split(",").filter((x) => (MAP_STATUSES as string[]).includes(x));
  const statusList = asked.length && !isDefaultStatuses(asked) ? asked : null;
  const statuses = statusList ? new Set(statusList) : null;
  // Date range on when each request's status last changed.
  const range = resolveRange(sp);
  // ARR band and custom-field filters (lib/account-filters).
  const arrHidden = !can(await getPerms(), "arr.view");
  const acctRead = readAccountFilters(new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === "string")));
  // A role that can't see ARR can't filter by it either (it would reveal it).
  const acct = arrHidden ? { ...acctRead, arr: null } : acctRead;
  const acctOn = hasAccountFilters(acct);
  const [treeRaw, fieldDefs, members, cohorts] = await Promise.all([
    loadAreaTree(workspace.id, { ...(statuses ? { statuses } : {}), since: range.since, until: range.until, ...(acctOn ? { acct } : {}) }),
    Promise.all([listFields(workspace.id, "account"), listFields(workspace.id, "item")]),
    db.select({ id: workspaceUsers.id, name: workspaceUsers.name }).from(workspaceUsers).where(eq(workspaceUsers.workspaceId, workspace.id)).orderBy(asc(workspaceUsers.name)),
    filterCohorts(workspace.id),
  ]);
  const tree = arrHidden ? maskArrDeep(treeRaw) : treeRaw;
  const filterFields = fieldDefs.flat().filter(filterable).map(({ id, label, options }) => ({ id, label, options }));
  const by: SizeBy = sp.by === "count" || arrHidden ? "count" : "arr";
  // "Planned" follows the chosen measure: share of ARR, or share of requests.
  // A role without ARR gets the open asks oldest first, not biggest ARR first.
  const byAge = <T extends { unplanned: Array<{ ageDays: number }> }>(a: T): T => (arrHidden ? { ...a, unplanned: [...a.unplanned].sort((x, y) => y.ageDays - x.ageDays) } : a);
  const pick = <T extends { coverage: number; coverageCount: number; unplanned: Array<{ ageDays: number }> }>(a: T): T => byAge(by === "count" ? { ...a, coverage: a.coverageCount } : a);
  const all = tree.themes.map((t) => ({ ...pick(t), areas: t.areas.map((a) => ({ ...pick(a), subs: a.subs.map(pick) })) }));
  // Under a status filter, show only the parts of the map that have matches.
  const live = <T extends { open: number }>(x: T) => x.open > 0;
  const themes = statuses || range.key !== "all" || acctOn
    ? all.filter(live).map((t) => ({ ...t, areas: t.areas.filter(live).map((a) => ({ ...a, subs: a.subs.filter(live) })) }))
    : all;
  const unplaced = tree.unplaced;
  // Areas and sub-areas, for the picked node and the count.
  const areas = themes.flatMap((t) => t.areas.flatMap((a) => [a, ...a.subs]));
  const ai = productMapAiConfigured();
  const view: MapView = VIEWS.some((v) => v.key === sp.v) ? (sp.v as MapView) : "nested";
  const picked = areas.find((a) => a.name === sp.area) ?? themes.find((t) => t.name === sp.area) ?? null;
  const state: MapState = { v: view, by, s: statusList, t: range.key, from: range.from, to: range.to, area: picked?.name ?? null, acct };
  const href = (id: string) => mapHref({ ...state, area: id });
  const narrowed = !!statuses || range.key !== "all" || acctOn;
  const props = { themes, root: workspace.name, href, picked: picked?.name, by, filtered: narrowed };
  const importing = sp.import === "agent" || sp.import === "scan" ? sp.import : null;

  if (!all.length || importing) {
    return (
      <>
        <PageHead crumb="Product map" title={all.length ? "Import a map" : "Map your product"}
          actions={all.length ? <Link href="/areas" className="btn sm" style={{ textDecoration: "none" }}>Cancel</Link> : null} />
        {canEdit
          ? <MapSetup productName={workspace.name} hasMap={all.length > 0} canScan={ai} start={importing ?? undefined} />
          : <p className="muted">An admin or PM can draw the map.</p>}
      </>
    );
  }

  const body = view === "org" ? <OrgView {...props} /> : view === "radial" ? <RadialView {...props} /> : <NestedView {...props} />;
  return (
    <>
      <PageHead
        crumb="Product map"
        title="Product map"
        actions={canEdit ? (
          <>
            <Link href="/areas/edit" className="btn sm" style={{ textDecoration: "none" }}>Edit</Link>
            <Link href="/areas?import=agent" className="btn sm ghost" style={{ textDecoration: "none" }}>Import</Link>
          </>
        ) : null}
      />
      <MapControls state={state} statusCounts={tree.statusCounts} areaCount={areas.length} fields={filterFields} arrHidden={arrHidden} cohorts={cohorts} />
      {unplaced > 0 && <UnplacedBar count={unplaced} requests={tree.unplacedItems} ai={canEdit && ai} />}
      <div className={picked ? s.withDetail : undefined}>
        <div className={s.stage} key={view} data-view={view}>{themes.length ? <FlipStage>{body}</FlipStage> : <p className="muted">No requests on the map match these filters.</p>}</div>
        {picked && <DetailReveal id={picked.name}><AreaDetail area={picked} close={mapHref({ ...state, area: null })} filtered={narrowed} owners={canEdit ? members : undefined} summary={/^[0-9a-f-]{36}$/i.test(picked.name) ? <Suspense fallback={null}><AiSummary kind="area" id={picked.name} path="/areas" bare /></Suspense> : null} /></DetailReveal>}
      </div>
    </>
  );
}
