import { headers } from "next/headers";
import { originFromHeaders } from "@/lib/origin";
import { outlookManifest } from "@/lib/outlook-manifest";

// Crumb for Outlook: the add-in manifest an admin uploads in the Microsoft 365
// admin center (Integrated apps > Upload custom apps), or a person adds from
// Outlook > Get add-ins > My add-ins > Add a custom add-in > Add from file.
// It is filled with this server's origin, so Cloud and every self-host server
// get their own add-in, each with its own stable id.
// Works where the classic XML manifest works: Outlook on the web, new Outlook
// for Windows, classic Outlook for Windows and Outlook for Mac.

export const dynamic = "force-dynamic";

export async function GET() {
  const origin = originFromHeaders(await headers());
  if (!origin?.startsWith("https://") && !origin?.startsWith("http://localhost")) return new Response("Not found", { status: 404 });
  return new Response(outlookManifest(origin), {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": 'inline; filename="crumb-outlook.xml"' },
  });
}
