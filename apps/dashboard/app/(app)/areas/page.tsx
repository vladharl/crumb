import Link from "next/link";
import { PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { loadAreaTree } from "@/lib/areas";
import { productMapAiConfigured } from "@/lib/ai/product-map";
import { AreaDetail, VIEWS, type ViewKey } from "./views";
import { NestedView, OrgView, RadialView, type SizeBy } from "./trees";
import { MapSetup } from "./MapSetup";
import { PlaceButton } from "./PlaceButton";
import s from "./areas.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Product map" };

export default async function AreasPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { workspace, user } = await getActiveSession();
  const canEdit = user.role === "admin" || user.role === "pm";
  const tree = await loadAreaTree(workspace.id);
  const by: SizeBy = sp.by === "count" ? "count" : "arr";
  // "Planned" follows the chosen measure: share of ARR, or share of requests.
  const pick = <T extends { coverage: number; coverageCount: number }>(a: T): T => (by === "count" ? { ...a, coverage: a.coverageCount } : a);
  const themes = tree.themes.map((t) => ({ ...pick(t), areas: t.areas.map(pick) }));
  const unplaced = tree.unplaced;
  const areas = themes.flatMap((t) => t.areas);
  const ai = productMapAiConfigured();
  const view: ViewKey = VIEWS.some((v) => v.key === sp.v) ? (sp.v as ViewKey) : "nested";
  const picked = areas.find((a) => a.name === sp.area) ?? themes.find((t) => t.name === sp.area) ?? null;
  const qs = (o: { v?: string; by?: string; area?: string | null }) => {
    const p = new URLSearchParams();
    const v = o.v ?? view, b = o.by ?? by, a = o.area === undefined ? picked?.name : o.area;
    if (v !== "nested") p.set("v", v);
    if (b !== "arr") p.set("by", b);
    if (a) p.set("area", a);
    const q = p.toString();
    return q ? `/areas?${q}` : "/areas";
  };
  const href = (id: string) => qs({ area: id });
  const props = { themes, root: workspace.name, href, picked: picked?.name, by };
  const importing = sp.import === "agent" || sp.import === "scan" ? sp.import : null;

  if (!themes.length || importing) {
    return (
      <>
        <PageHead crumb="Product map" title={themes.length ? "Import a map" : "Map your product"}
          actions={themes.length ? <Link href="/areas" className="btn sm" style={{ textDecoration: "none" }}>Cancel</Link> : null} />
        {canEdit
          ? <MapSetup productName={workspace.name} hasMap={themes.length > 0} canScan={ai} start={importing ?? undefined} />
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
      {unplaced > 0 && (
        <div className={s.unplaced}>
          <span className="text-sm">{unplaced} open request{unplaced === 1 ? " isn't" : "s aren't"} on the map.</span>
          {canEdit && ai && <PlaceButton />}
          <Link href="/inbox" className="text-sm">Place by hand</Link>
        </div>
      )}
      <div className={picked ? s.withDetail : undefined}>
        <div className={s.stage}>{body}</div>
        {picked && <AreaDetail area={picked} close={qs({ area: null })} />}
      </div>
    </>
  );
}
