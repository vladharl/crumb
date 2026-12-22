import { redirect } from "next/navigation";
import { db, workspaces } from "@crumb/db";
import { getSession, safeNextPath } from "@/lib/auth";
import { isDemo } from "@/lib/demo";
import { emailConfigured } from "@/lib/email";
import { isCloud } from "@/lib/tier";
import { LoginForm } from "./LoginForm";
import { BrandMark, BrandName } from "@crumb/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };

type SearchParams = {
  e?: string;
  sso_error?: string;
  next?: string;
};

const ERROR_COPY: Record<string, string> = {
  expired: "That link has expired. Request a fresh one below.",
  consumed: "That link was already used. Request a new one if you need it.",
  not_found: "We couldn't find that link. Request a new one below.",
  password: "That password didn't work. Enter your email to try again.",
};

// Single sign-on refusals (from the ee SSO routes).
const SSO_ERROR_COPY: Record<string, string> = {
  not_configured: "Single sign-on isn't set up for this workspace.",
  idp_unreachable: "We couldn't reach your identity provider. Try again in a minute.",
  invalid_response: "Your identity provider's answer didn't check out. Ask your admin to check the SSO settings.",
  email_missing: "Your identity provider didn't send an email address.",
  domain_not_verified: "Your email domain isn't verified for this workspace.",
  not_provisioned: "You don't have access to this workspace yet. Ask your admin.",
  deactivated: "Your access to this workspace was turned off.",
};

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const next = safeNextPath(searchParams.next);
  const session = await getSession();
  // A demo visitor can still sign in to a workspace of their own.
  if (session && !isDemo(session.workspace)) redirect(next ?? "/home");

  const cloud = isCloud();
  // Self-host: the setup link is for an instance with no workspace yet. Once
  // there is one, /onboard sends people straight back here.
  const fresh = !cloud && (await db.select({ id: workspaces.id }).from(workspaces).limit(1)).length === 0;
  const errorCode = searchParams.e;
  const error = (errorCode ? ERROR_COPY[errorCode] : undefined)
    ?? (searchParams.sso_error ? (SSO_ERROR_COPY[searchParams.sso_error] ?? "Single sign-on didn't work. Try again.") : null);

  return (
    <main style={{
      background: "var(--cream)",
      minHeight: "100dvh",
      display: "grid",
      placeItems: "center",
      padding: 16,
    }}>
      <div className="card" style={{ width: 380, maxWidth: "calc(100vw - 32px)", padding: 28 }}>
        <div className="col gap-4">
          <div className="row gap-3 center">
            <BrandMark width={36} height={36} />
            <div className="col">
              <BrandName height={19} />
            </div>
          </div>

          <hr className="divider" />

          <h1 className="display" style={{ fontSize: 20, lineHeight: 1.2, margin: 0 }}>Sign in</h1>

          {error && (
            <div className="text-sm" style={{
              background: "var(--err-bg)",
              border: "1px solid var(--err-border)",
              color: "var(--err-text)",
              borderRadius: "var(--r-sm)",
              padding: "10px 12px",
            }}>{error}</div>
          )}

          <LoginForm next={next} stdoutHint={!cloud && !emailConfigured()} />

          {cloud ? (
            <p className="text-sm muted" style={{ margin: 0, lineHeight: 1.55 }}>
              New to Crumb? <a href="/signup" style={{ color: "var(--ink)" }}>Start free</a>.
            </p>
          ) : fresh ? (
            <p className="text-xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
              Setting up a new server? Create the first admin with a <a href="/onboard" style={{ color: "var(--ink)" }}>setup link</a>.
            </p>
          ) : (
            <p className="text-xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
              No account yet? Ask an admin to invite you.
            </p>
          )}

          <div className="text-xs muted" style={{ display: "flex", gap: 10, justifyContent: "center", borderTop: "var(--border)", paddingTop: 12 }}>
            <a href="https://crumb.localhostlabs.net/terms" target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }}>Terms</a>
            <a href="https://crumb.localhostlabs.net/privacy" target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }}>Privacy</a>
          </div>
        </div>
      </div>
    </main>
  );
}
