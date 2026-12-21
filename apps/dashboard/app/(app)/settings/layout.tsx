"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { PageHead } from "@crumb/ui";
import { NeedsStrip } from "@/components/NeedsYou";
import { SettingsNav, SettingsPartPick, settingsEntry } from "./SettingsNav";

// Each settings page's heading comes from its entry in SettingsNav, and lives
// here in the layout so it switches the moment a page is picked (the page's
// loading.tsx skeleton then fills in below an already-right head). The pages'
// own `metadata` titles name the browser tab. On a wide screen the sections
// are in the app sidebar; on a narrow one, in a dropdown under the heading.
export default function SettingsLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const head = settingsEntry(pathname);
  return (
    <>
      <PageHead crumb="Settings" title={head?.label ?? "Settings"} />
      <div className="settings-picks">
        <SettingsNav />
        <SettingsPartPick />
      </div>
      {(pathname === "/settings" || pathname === "/settings/integrations" || pathname === "/settings/sources") && <NeedsStrip section="settings" />}
      <div className="col gap-5">{children}</div>
    </>
  );
}
