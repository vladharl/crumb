import Link from "next/link";
import { PageHead, STATUS_LABELS, StatusDot, type Status } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { DEFAULT_MAP_STATUSES, loadAreaTree } from "@/lib/areas";
import { RANGES, rangeText, resolveRange, type Range } from "@/lib/areas-range";
import { productMapAiConfigured } from "@/lib/ai/product-map";
import { AreaDetail, VIEWS, type ViewKey } from "./views";
import { NestedView, OrgView, RadialView, type SizeBy } from "./trees";
import { MapSetup } from "./MapSetup";
import { PlaceButton } from "./PlaceButton";
import s from "./areas.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Product map" };

// The status chips, in pipeline order. Duplicates are merged away and
// "resolved" is the customer's own close, so neither gets a chip.
const STATUS_CHIPS: Status[] = ["open", "review", "planned", "progress", "deferred", "shipped", "declined"];
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x));

export default async function AreasPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { workspace, user } = await getActiveSession();
  const canEdit = user.role === "admin" || user.role === "pm";
  // ?s=shipped,planned picks the statuses to count; none means open ones.
  const asked = new Set((sp.s ?? "").split(",").filter((x) => (STATUS_CHIPS as string[]).includes(x)));
  const statuses = asked.size && !sameSet(asked, DEFAULT_MAP_STATUSES) ? asked : null;
  const shown: ReadonlySet<string> = statuses ?? DEFAULT_MAP_STATUSES;
  // Date range on when each request's status last changed.
  const range = resolveRange(sp);
  const tree = await loadAreaTree(workspace.id, { ...(statuses ? { statuses } : {}), since: range.since, until: range.until });
  const by: SizeBy = sp.by === "count" ? "count" : "arr";
  // "Planned" follows the chosen measure: share of ARR, or share of requests.
  const pick = <T extends { coverage: number; coverageCount: number }>(a: T): T => (by === "count" ? { ...a, coverage: a.coverageCount } : a);
  const all = tree.themes.map((t) => ({ ...pick(t), areas: t.areas.map(pick) }));
  // Under a status filter, show only the parts of the map that have matches.
  const themes = statuses || range.key !== "all"
    ? all.filter((t) => t.open > 0).map((t) => ({ ...t, areas: t.areas.filter((a) => a.open > 0) }))
    : all;
  const unplaced = tree.unplaced;
  const areas = themes.flatMap((t) => t.areas);
  const ai = productMapAiConfigured();
  const view: ViewKey = VIEWS.some((v) => v.key === sp.v) ? (sp.v as ViewKey) : "nested";
  const picked = areas.find((a) => a.name === sp.area) ?? themes.find((t) => t.name === sp.area) ?? null;
  const qs = (o: { v?: string; by?: string; area?: string | null; s?: ReadonlySet<string>; r?: Range }) => {
    const p = new URLSearchParams();
    const v = o.v ?? view, b = o.by ?? by, a = o.area === undefined ? picked?.name : o.area;
    const st = o.s ?? shown, r = o.r ?? range;
    if (v !== "nested") p.set("v", v);
    if (b !== "arr") p.set("by", b);
    if (!sameSet(st, DEFAULT_MAP_STATUSES)) p.set("s", STATUS_CHIPS.filter((x) => st.has(x)).join(","));
    if (r.key === "custom") { if (r.from) p.set("from", r.from); if (r.to) p.set("to", r.to); }
    else if (r.key !== "all") p.set("t", r.key);
    if (a) p.set("area", a);
    const q = p.toString().replace(/%2C/g, ",");
    return q ? `/areas?${q}` : "/areas";
  };
  const href = (id: string) => qs({ area: id });
  const narrowed = !!statuses || range.key !== "all";
  const props = { themes, root: workspace.name, href, picked: picked?.name, by, filtered: narrowed };
  const toggle = (x: string) => {
    const next = new Set(shown);
    if (next.has(x)) next.delete(x); else next.add(x);
    return next.size ? qs({ s: next }) : null;
  };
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
        actions={
          <>
            <nav className="seg" aria-label="View">
              {VIEWS.map((v) => (
                <Link key={v.key} href={qs({ v: v.key })} aria-current={v.key === view ? "page" : undefined}>{v.label}</Link>
              ))}
            </nav>
            <nav className="seg" aria-label="Size by">
              <Link href={qs({ by: "arr" })} aria-current={by === "arr" ? "page" : undefined}>ARR</Link>
              <Link href={qs({ by: "count" })} aria-current={by === "count" ? "page" : undefined}>Requests</Link>
            </nav>
            {canEdit && <Link href="/areas/edit" className="btn sm" style={{ textDecoration: "none" }}>Edit</Link>}
            {canEdit && <Link href="/areas?import=agent" className="btn sm ghost" style={{ textDecoration: "none" }}>Import</Link>}
          </>
        }
      />
      <nav className={s.statusChips} aria-label="Status">
        {STATUS_CHIPS.map((x) => {
          const to = toggle(x);
          const on = shown.has(x);
          const label = <><StatusDot status={x} />{STATUS_LABELS[x]}<span className="muted">{tree.statusCounts[x] ?? 0}</span></>;
          return to
            ? <Link key={x} href={to} className={s.statusChip} aria-pressed={on}>{label}</Link>
            : <span key={x} className={s.statusChip} aria-pressed={on} aria-disabled="true">{label}</span>;
        })}
        {statuses && <Link href={qs({ s: DEFAULT_MAP_STATUSES })} className="text-xs muted">Reset</Link>}
        <span className={s.rangeBox} title={rangeText(range) ? `Status changed ${rangeText(range)}` : "Any time"}>
          <span className="text-xs muted">Status changed</span>
          <span className="seg" role="group" aria-label="Status changed">
            {RANGES.map((r) => (
              <Link key={r.key} href={qs({ r: { key: r.key } })} aria-current={range.key === r.key ? "page" : undefined}>{r.label}</Link>
            ))}
          </span>
          <details className={s.custom} open={range.key === "custom" || undefined}>
            <summary aria-current={range.key === "custom" ? "page" : undefined}>Custom</summary>
            <form action="/areas" method="get" className={s.customForm}>
              {view !== "nested" && <input type="hidden" name="v" value={view} />}
              {by !== "arr" && <input type="hidden" name="by" value={by} />}
              {statuses && <input type="hidden" name="s" value={STATUS_CHIPS.filter((x) => shown.has(x)).join(",")} />}
              <input type="date" name="from" defaultValue={range.from} aria-label="From" className="input sm" />
              <span className="text-xs muted">to</span>
              <input type="date" name="to" defaultValue={range.to} aria-label="To" className="input sm" />
              <button type="submit" className="btn sm">Apply</button>
            </form>
          </details>
        </span>
      </nav>
      {unplaced > 0 && (
        <div className={s.unplaced}>
          <span className="text-sm">{unplaced} open request{unplaced === 1 ? " isn't" : "s aren't"} on the map.</span>
          {canEdit && ai && <PlaceButton />}
          <Link href="/inbox" className="text-sm">Place by hand</Link>
        </div>
      )}
      <div className={picked ? s.withDetail : undefined}>
        <div className={s.stage}>{themes.length ? body : <p className="muted">No requests on the map match these filters.</p>}</div>
        {picked && <AreaDetail area={picked} close={qs({ area: null })} filtered={narrowed} />}
      </div>
    </>
  );
}
