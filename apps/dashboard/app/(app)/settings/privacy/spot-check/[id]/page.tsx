import { notFound } from "next/navigation";
import { getActiveSession } from "@/lib/server";
import { loadSpotCheck } from "@/lib/privacy/spot-check";
import { SpotChecker } from "./SpotChecker";

export const dynamic = "force-dynamic";
export const metadata = { title: "PHI spot check · Settings" };

export default async function SpotCheckPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const { workspace, user } = await getActiveSession();
  const r = await loadSpotCheck(workspace.id, user, params.id);
  if (!r.ok) {
    if (r.error === "Spot check not found.") notFound();
    return <p className="text-sm muted">{r.error}</p>;
  }
  return <SpotChecker state={r.state} />;
}
