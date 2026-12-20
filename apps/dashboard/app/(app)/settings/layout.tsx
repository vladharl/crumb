"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { PageHead } from "@crumb/ui";
import { SettingsNav } from "./SettingsNav";

// Each settings page's heading. They live in the layout,
// above the nav, so the heading switches the moment a page is picked (its
// loading.tsx skeleton then fills in below an already-right head). The pages'
// own `metadata` titles name the browser tab. Keep the titles in step with
// SettingsNav's labels.
const HEADS: Record<string, { title: string }> = {
  "/settings":                 { title: "Overview" },
  "/settings/install":         { title: "Install widget" },
  "/settings/branding":        { title: "Branding" },
  "/settings/integrations":    { title: "Integrations" },
  "/settings/webhooks":        { title: "Webhooks" },
  "/settings/api-keys":        { title: "API keys" },
  "/settings/team":            { title: "Team & roles" },
  "/settings/account-mapping": { title: "Account mapping" },
  "/settings/privacy":         { title: "Privacy and AI" },
  "/settings/sso":             { title: "SSO and SCIM" },
  "/settings/audit":           { title: "Audit log" },
  "/settings/billing":         { title: "Billing" },
  "/settings/notifications":   { title: "Notifications" },
};

export default function SettingsLayout({ children }: { children: ReactNode }) {
  const head = HEADS[usePathname()];
  return (
    <>
      <PageHead crumb="Settings" title={head?.title ?? "Settings"} />
      <div className="cols-aside">
        <SettingsNav />
        <div className="col gap-5">{children}</div>
      </div>
    </>
  );
}
