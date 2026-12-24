import { may } from "@/lib/permissions";
import { headers } from "next/headers";
import QRCode from "qrcode";
import { buildLineAddress, inboundSecret } from "@/lib/inbound-address";
import { getActiveSession } from "@/lib/server";
import { originFromHeaders } from "@/lib/origin";
import { readLine } from "@/lib/line/config";
import { hasFeature } from "@/lib/entitlements";
import { isCloud } from "@/lib/tier";
import { lineAgentConfigured } from "@/lib/ai/line";
import { LineSettings } from "./LineSettings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Chat assistant · Settings" };

export default async function LineSettingsPage() {
  const { workspace: ws, user } = await getActiveSession();
  const origin = originFromHeaders(await headers()) ?? "";
  const url = `${origin}/${ws.slug}/talk`;
  // A QR code of the chat link, for receipts, invoices and printed signs.
  // Medium error correction survives a crease or a smudge.
  const qr = await QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 2, color: { dark: "#000000", light: "#ffffff" } });
  // The address customers email. Needs inbound email set up for the deployment.
  const inboundDomain = process.env.CRUMB_INBOUND_DOMAIN?.trim();
  const emailAddress = inboundDomain && inboundSecret() ? buildLineAddress(ws.slug, inboundDomain) : null;
  return (
    <LineSettings
      initial={readLine(ws.line)}
      isAdmin={may(user, "settings.manage")}
      cloud={isCloud()}
      entitled={hasFeature(ws, "ai_agents")}
      modelReady={lineAgentConfigured()}
      url={url}
      qrSvg={qr}
      emailAddress={emailAddress}
      snippet={`<script src="${origin}/talk.js" data-workspace="${ws.slug}" async></script>`}
    />
  );
}
