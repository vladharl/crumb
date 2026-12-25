import { may } from "@/lib/permissions";
import { getActiveSession } from "@/lib/server";
import { SetupChecklist } from "@/components/SetupChecklist";
import { EmailDeliveryCard } from "./EmailDeliveryCard";
import { EmailOthersCard } from "./EmailOthersCard";
import { AccountDigestCard } from "./AccountDigestCard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings" };

/**
 * Settings landing: setup state at a glance instead of a redirect to Team. The
 * checklist (components/SetupChecklist, also on a new workspace's inbox), then
 * the email card its email step links to.
 */
export default async function SettingsOverview() {
  const { workspace, user } = await getActiveSession();
  const isAdmin = may(user, "settings.manage");

  return (
    <>
      <SetupChecklist workspace={workspace} isAdmin={isAdmin} hideWhenDone keepForSamples />
      {/* Anchor for the checklist's email step; the margin clears the sticky topbar. */}
      <div id="email-delivery" style={{ scrollMarginTop: 72 }}>
        <EmailDeliveryCard workspace={workspace} isAdmin={isAdmin} />
      </div>
      <EmailOthersCard initial={workspace.emailOtherSources} isAdmin={isAdmin} />
      <AccountDigestCard initial={workspace.accountDigest} initialNewsOnly={workspace.accountDigestNewsOnly} isAdmin={isAdmin} />
    </>
  );
}
