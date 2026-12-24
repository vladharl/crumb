import { Card, CardHead, Ic, Pill } from "@crumb/ui";
import { activeEmailProvider, emailConfigured } from "@/lib/email";
import { emailDown, unsentEmails } from "@/lib/email-health";
import { log } from "@/lib/log";
import { isCloud } from "@/lib/tier";

/**
 * Email delivery status + operator guidance. Lives on the settings Overview
 * (it's setup state, not an audit record — it used to hide on the Audit page
 * where the name gave no hint it existed). Detail is admin-only; the checklist
 * row above it carries the everyone-visible status. Env var names show only to
 * self-host admins, who run the server. A Cloud workspace can't set them, so
 * on Cloud they go to the server log instead.
 */
export async function EmailDeliveryCard({ workspace, isAdmin }: { workspace: { id: string; slug: string }; isAdmin: boolean }) {
  const email = activeEmailProvider();
  const configured = emailConfigured();
  const cloud = isCloud();
  // The service refuses everything right now (lib/email-health). How many it
  // refused, and why, is for the people who run this server.
  const down = configured && emailDown();
  const unsent = configured && isAdmin ? await unsentEmails(workspace) : null;
  if (cloud && !configured) {
    log.warn("email delivery isn't configured on Cloud: set CRUMB_EMAIL_PROVIDER=resend, RESEND_API_KEY and CRUMB_EMAIL_FROM", { scope: "crumb/email" });
  }

  return (
    <Card>
      <CardHead title="Email delivery" after={
        down
          ? <Pill>Not sending</Pill>
          : configured
          ? <Pill ring ringFill>On</Pill>
          : <Pill>Off</Pill>
      } />
      <div className="card-body col gap-3">
        {!isAdmin ? (
          <p className="text-sm muted" style={{ margin: 0 }}>
            {configured && !down ? "Crumb can email your customers." : "Crumb can't email your customers right now."}
          </p>
        ) : configured ? (<>
          {down ? <p className="text-sm muted" style={{ margin: 0 }}>Crumb can't email your customers right now.</p> : (
          <div className="row gap-3 center" style={{ flexWrap: "wrap" }}>
            <Ic.check style={{ width: 14, height: 14, color: "var(--accent-deep)" }} />
            <span className="text-sm">
              Customers get email from <span className="mono">{email.from}</span>{cloud ? "" : `, sent through ${email.name}`}.
            </span>
          </div>
          )}
          {unsent && (
            <p className="text-sm" style={{ margin: 0 }}>
              {unsent.n} {unsent.n === 1 ? "email wasn't" : "emails weren't"} sent in the last 3 days: {unsent.why === "limit" ? "Crumb reached the sending limit of your email service" : "your email service refused them"}.
            </p>
          )}
        </>) : cloud ? (
          <p className="text-sm muted note">
            Crumb can't email your customers right now. Contact support.
          </p>
        ) : (
          <>
            <p className="text-sm note">
              Sign-in and notification emails aren't being sent: Crumb writes them to the dashboard's logs instead. Bring your own relay with <span className="mono">CRUMB_EMAIL_PROVIDER=smtp</span> plus <span className="mono">SMTP_HOST</span>, <span className="mono">SMTP_PORT</span>, <span className="mono">SMTP_USER</span>, <span className="mono">SMTP_PASS</span>, and <span className="mono">CRUMB_EMAIL_FROM</span>.
            </p>
            <p className="text-xs muted" style={{ margin: 0, lineHeight: 1.55 }}>
              Until then, read sign-in links from <span className="mono">docker compose logs dashboard</span>. Prefer managed delivery? <a href="https://crumb.localhostlabs.net" style={{ color: "var(--ink)" }}>Crumb Cloud</a> includes it.
            </p>
          </>
        )}
      </div>
    </Card>
  );
}
