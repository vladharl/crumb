import { redirect } from "next/navigation";

// App stores and public posts moved to Settings > Connections.
export default function SignalSourcesPage() {
  redirect("/settings/integrations#reviews");
}
