import Link from "next/link";
import { PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { loadAreas } from "@/lib/areas";
import { AreaDetail, GapsView, MatrixView, PulseView, TilesView, TreeView, VIEWS, type ViewKey } from "./views";
import s from "./areas.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Product areas" };

export default async function AreasPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { workspace } = await getActiveSession();
  const areas = await loadAreas(workspace.id);
  const view: ViewKey = VIEWS.some((v) => v.key === sp.v) ? (sp.v as ViewKey) : "tree";
  const picked = areas.find((a) => a.name === sp.area) ?? null;
  const href = (area: string) => `/areas?v=${view}&area=${encodeURIComponent(area)}`;

  const body = (() => {
    switch (view) {
      case "matrix": return <MatrixView areas={areas} href={href} picked={picked?.name} />;
      case "gaps":   return <GapsView areas={areas} href={href} picked={picked?.name} />;
      case "tiles":  return <TilesView areas={areas} href={href} picked={picked?.name} />;
      case "pulse":  return <PulseView areas={areas} href={href} picked={picked?.name} />;
      default:       return <TreeView areas={areas} href={href} picked={picked?.name} root={workspace.name} />;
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
