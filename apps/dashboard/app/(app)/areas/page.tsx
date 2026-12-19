import Link from "next/link";
import { PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { loadAreaTree } from "@/lib/areas";
import { AreaDetail, TreeView, VIEWS, type ViewKey } from "./views";
import { IcicleView, NestedView, OrgView, OutlineView, RadialView } from "./trees";
import s from "./areas.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Product areas" };

export default async function AreasPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { workspace } = await getActiveSession();
  const themes = await loadAreaTree(workspace.id);
  const areas = themes.flatMap((t) => t.areas).sort((x, y) => y.arrCents - x.arrCents || y.open - x.open);
  const view: ViewKey = VIEWS.some((v) => v.key === sp.v) ? (sp.v as ViewKey) : "nested";
  const picked = areas.find((a) => a.name === sp.area) ?? themes.find((t) => t.name === sp.area) ?? null;
  const href = (area: string) => `/areas?v=${view}&area=${encodeURIComponent(area)}`;
  const props = { themes, root: workspace.name, href, picked: picked?.name };

  const body = (() => {
    switch (view) {
      case "tree":    return <TreeView areas={areas} href={href} picked={picked?.name} root={workspace.name} />;
      case "org":     return <OrgView {...props} />;
      case "outline": return <OutlineView {...props} />;
      case "radial":  return <RadialView {...props} />;
      case "icicle":  return <IcicleView {...props} />;
      default:        return <NestedView {...props} />;
    }
  })();

  return (
    <>
      <PageHead
        crumb="Product areas"
        title="Product areas"
        actions={
          <nav className="seg" aria-label="View">
            {VIEWS.map((v) => (
              <Link key={v.key} href={`/areas?v=${v.key}${picked ? `&area=${encodeURIComponent(picked.name)}` : ""}`}
                aria-current={v.key === view ? "page" : undefined}>{v.label}</Link>
            ))}
          </nav>
        }
      />
      {areas.length === 0 ? (
        <p className="muted">Tag requests with an area to see them here.</p>
      ) : (
        <div className={picked ? s.withDetail : undefined}>
          <div className={s.stage}>{body}</div>
          {picked && <AreaDetail area={picked} close={`/areas?v=${view}`} />}
        </div>
      )}
    </>
  );
}
