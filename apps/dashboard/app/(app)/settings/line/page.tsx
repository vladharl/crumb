import { headers } from "next/headers";
import { getActiveSession } from "@/lib/server";
import { originFromHeaders } from "@/lib/origin";
import { readLine } from "@/lib/line/config";
import { hasFeature } from "@/lib/entitlements";
import { isCloud } from "@/lib/tier";
import { lineAgentConfigured } from "@/lib/ai/line";
import { LineSettings } from "./LineSettings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Crumb Line · Settings" };

export default async function LineSettingsPage() {
  const { workspace: ws, user } = await getActiveSession();
  return (
    <LineSettings
      initial={readLine(ws.line)}
      isAdmin={user.role === "admin"}
      cloud={isCloud()}
      entitled={hasFeature(ws, "ai")}
      modelReady={lineAgentConfigured()}
      url={`${originFromHeaders(headers()) ?? ""}/${ws.slug}/talk`}
    />
  );
}
