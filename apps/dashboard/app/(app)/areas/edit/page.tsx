import { may } from "@/lib/permissions";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { loadAreaTree } from "@/lib/areas";
import { MapEditor, type EditorRow } from "../MapEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Edit product map" };

export default async function EditMapPage() {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "roadmap.edit")) redirect("/areas");
  const { themes } = await loadAreaTree(workspace.id);
  // Each row counts the requests placed on that node itself, not those under it.
  const own = (a: { open: number }, kids: Array<{ open: number }>) => a.open - kids.reduce((n, k) => n + k.open, 0);
  const initial: EditorRow[] = themes.flatMap((t) => [
    { id: t.name, name: t.label, count: own(t, t.areas), depth: 0 },
    ...t.areas.flatMap((a) => [
      { id: a.name, name: a.label, count: own(a, a.subs), depth: 1 },
      ...a.subs.map((x) => ({ id: x.name, name: x.label, count: x.open, depth: 2 })),
    ]),
  ]);
  return (
    <>
      <PageHead crumb="Areas" title="Edit map" actions={<Link href="/areas" className="btn primary sm" style={{ textDecoration: "none" }}>Done</Link>} />
      <MapEditor initial={initial} />
    </>
  );
}
