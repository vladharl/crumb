import "server-only";
import type { Workspace } from "@crumb/db";
import { emailConfigured } from "./email";
import { disconnectNotice, PROVIDER_NAMES } from "./integrations/revoke";
import { isDemo } from "./demo";
import { isCloud } from "./tier";

export type OffNotice = { key: string; text: string; href?: string; action?: string };

type Tool = keyof typeof PROVIDER_NAMES;

/**
 * What a team relies on that isn't working now: customer email, or a tool that
 * stopped accepting Crumb's access. The shell shows it above the pages where
 * people answer customers. A tool that was never connected isn't "off".
 */
export function offNotices(ws: Workspace, admin: boolean): OffNotice[] {
  if (isDemo(ws)) return [];
  const out: OffNotice[] = [];
  if (!emailConfigured()) {
    out.push({
      key: "email",
      text: `Customer email is off. Replies are saved, but nobody is emailed.${admin ? "" : isCloud() ? " Contact support." : " Ask an admin to turn it on."}`,
      ...(admin ? { href: "/settings", action: isCloud() ? "Email settings" : "Fix it" } : {}),
    });
  }
  const tools = (Object.keys(PROVIDER_NAMES) as Tool[]).filter((p) => disconnectNotice(ws, p));
  if (tools.length > 0) {
    const names = tools.map((p) => PROVIDER_NAMES[p]);
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
    out.push({
      key: "tools",
      text: `${list} stopped working, so updates don't go through.${admin ? "" : " Ask an admin to reconnect."}`,
      ...(admin ? { href: `/settings/integrations#${tools[0]}`, action: "Reconnect" } : {}),
    });
  }
  return out;
}
