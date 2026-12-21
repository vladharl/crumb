import { redirect } from "next/navigation";

// App stores and public posts moved to Settings > Sources.
export default function SignalSourcesPage() {
  redirect("/settings/sources#reviews");
}
