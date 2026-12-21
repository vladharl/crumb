import { redirect } from "next/navigation";
import { IntegrationsView, type IntegrationsSearch } from "./IntegrationsView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Integrations · Settings" };

export default async function IntegrationsPage({ searchParams }: { searchParams: IntegrationsSearch }) {
  // Slack and Discord live in Sources now. Old links and install callbacks
  // that carry their result go there, with the result.
  if (searchParams.slack || searchParams.discord) {
    const q = new URLSearchParams();
    if (searchParams.slack) q.set("slack", searchParams.slack);
    if (searchParams.discord) q.set("discord", searchParams.discord);
    redirect(`/settings/sources?${q}`);
  }
  return <IntegrationsView searchParams={searchParams} view="tools" />;
}
