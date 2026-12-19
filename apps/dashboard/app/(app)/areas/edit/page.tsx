import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { loadAreaTree } from "@/lib/areas";
import { MapEditor, type EditorTheme } from "../MapEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Edit product map" };

export default async function EditMapPage() {
  const { workspace, user } = await getActiveSession();
  if (user.role !== "admin" && user.role !== "pm") redirect("/areas");
  const { themes } = await loadAreaTree(workspace.id);
  const initial: EditorTheme[] = themes.map((t) => ({
    id: t.name, name: t.label, count: t.open - t.areas.reduce((n, a) => n + a.open, 0),
    areas: t.areas.map((a) => ({ id: a.name, name: a.label, count: a.open })),
  }));
  return (
    <>
      <PageHead crumb="Product map" title="Edit map" actions={<Link href="/areas" className="btn primary sm" style={{ textDecoration: "none" }}>Done</Link>} />
      <MapEditor initial={initial} />
    </>
  );
}
