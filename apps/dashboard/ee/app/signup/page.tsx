import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isCloud } from "@/lib/tier";
import { signupSource } from "@/lib/growth";
import { BadgeFrame } from "@/components/badge/BadgeFrame";
import { ConfirmSignup, SignupForm } from "./SignupForm";
import { carried, findOpenPendingSignup } from "./pending";
import css from "@/components/badge/badge.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign up" };

type SearchParams = {
  e?: string; token?: string; plan?: string; interval?: string; next?: string;
  ref?: string; utm_source?: string; utm_medium?: string; utm_campaign?: string;
};

export default async function SignupPage(props: { searchParams: Promise<SearchParams> }) {
  const searchParams = await props.searchParams;
  // Self-serve signup is a Cloud-only path. Self-host provisions its first
  // workspace via the operator setup link (/onboard).
  if (!isCloud()) redirect("/onboard");

  // A pricing CTA's ?plan=&interval= and an AI app's ?next= ride along (see carried).
  const carry = carried(searchParams);
  // Where this visitor came from, for the growth scoreboard (lib/growth).
  const source = signupSource(searchParams, (await headers()).get("referer"));
  // The emailed link lands here with its token. Looking it up changes nothing
  // (mail scanners open links too); only the Create button's POST spends it.
  const token = typeof searchParams.token === "string" ? searchParams.token : "";
  const signup = token ? await findOpenPendingSignup({ token }) : null;
  const live = signup && signup.expiresAt > new Date() ? signup : null;

  const error = searchParams.e === "failed"
    ? "Something went wrong creating your workspace. Please try again."
    : token && !signup
      ? "That link has already been used, or it isn't valid. If your workspace is ready, sign in. If not, start again below."
      : null;
  // Read at runtime on the server (not a NEXT_PUBLIC build-time inline), so the
  // site key can be set via env without rebuilding the image.
  const turnstileSiteKey = process.env.TURNSTILE_SITE_KEY?.trim() || null;

  return (
    <BadgeFrame site role="The boss" name={signup?.adminName ?? ""} company={signup?.workspaceName ?? ""}>
      {live ? (
        <>
          <h1>Create {live.workspaceName}</h1>
          {error && <div className={css.error} role="alert">{error}</div>}
          <ConfirmSignup token={token} carry={carry}>
            <p>You'll be its admin, signed in as <strong>{live.adminEmail}</strong>.</p>
          </ConfirmSignup>
        </>
      ) : (
        <SignupForm
          turnstileSiteKey={turnstileSiteKey}
          carry={carry}
          source={source}
          problem={error}
          expired={signup ? {
            workspaceName: signup.workspaceName,
            adminName: signup.adminName,
            adminEmail: signup.adminEmail,
          } : undefined}
        />
      )}
    </BadgeFrame>
  );
}
