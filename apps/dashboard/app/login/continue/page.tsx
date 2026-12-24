import { BadgeFrame } from "@/components/badge/BadgeFrame";
import css from "@/components/badge/badge.module.css";
import { safeNextPath } from "@/lib/auth";
import { isCloud } from "@/lib/tier";
import { ContinueForm } from "../LoginForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };

// Where an emailed sign-in or invite link lands (GET /login/verify forwards
// here). Opening it signs no one in, so a mail scanner fetching the link can't
// burn it; the button POSTs the token back to /login/verify, which does.
export default async function ContinuePage(props: { searchParams: Promise<{ token?: string; next?: string }> }) {
  const searchParams = await props.searchParams;
  return (
    <BadgeFrame site={isCloud()} role="On the team">
      <div className={css.head}>
        <h1>You're almost in.</h1>
        <p>Continue to finish signing in on this device.</p>
      </div>
      <ContinueForm token={searchParams.token ?? ""} next={safeNextPath(searchParams.next)} />
    </BadgeFrame>
  );
}
