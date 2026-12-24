import { may } from "@/lib/permissions";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHead } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { perMinute } from "@/lib/notices/core";
import { NoticeSettings } from "./NoticeSettings";
import s from "../notices.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Message many customers · Set up" };

// Secrets never leave the server: the form only learns whether one is saved.
export default async function NoticeSetup() {
  const { workspace, user } = await getActiveSession();
  if (!may(user, "settings.manage")) redirect("/notices");
  const c = workspace.notices ?? {};
  return (
    <div className={s.page}>
      <PageHead crumb={<Link href="/notices">Message many customers</Link>} title="Set up" />
      <NoticeSettings
        perMinute={perMinute(c)}
        braze={c.braze ? { restUrl: c.braze.restUrl, eventName: c.braze.eventName } : null}
        sfmc={c.sfmc ? { subdomain: c.sfmc.subdomain, clientId: c.sfmc.clientId, eventKey: c.sfmc.eventKey, accountId: c.sfmc.accountId ?? "" } : null}
      />
    </div>
  );
}
