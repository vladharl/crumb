import { may } from "@/lib/permissions";
import { headers } from "next/headers";
import { Card, CardHead, Pill } from "@crumb/ui";
import { getActiveSession } from "@/lib/server";
import { isCloud } from "@/lib/tier";
import { buildInboxAddress, inboundSecret } from "@/lib/inbound-address";
import { SecretReveal } from "./SecretReveal";
import { Snippet } from "./CopySnippetButton";
import { SigningExamples } from "./SigningExamples";
import { MobileSdks } from "./MobileSdks";
import { PushKey } from "./PushKey";
import { connectedFirebase } from "@/lib/push";
import { TryWidget } from "./TryWidget";
import { WidgetStatus } from "./WidgetStatus";
import { installSnippets } from "./snippets";
import { TEST_CUSTOMER_ACCOUNT } from "./test-customer";

export const dynamic = "force-dynamic";
export const metadata = { title: "Widget · Settings" };

export default async function InstallPage() {
  const { workspace, user } = await getActiveSession();
  const cloud = isCloud();
  const push = await connectedFirebase(workspace.id);
  const s = installSnippets(await headers(), workspace.slug);
  const inboundDomain = process.env.CRUMB_INBOUND_DOMAIN?.trim() || null;
  // The capture address only verifies when CRUMB_INBOUND_SECRET signs it.
  const captureAddress = inboundDomain && inboundSecret() ? buildInboxAddress(workspace.slug, inboundDomain) : null;

  return (
    <>
      <Card>
        <CardHead title="Try it" />
        <div className="card-body col gap-4">
          <p className="text-md muted note">
            You sign in as a test customer. What you send lands in your Inbox under {TEST_CUSTOMER_ACCOUNT}.
          </p>
          <TryWidget origin={s.origin} slug={workspace.slug} canTry={may(user, "customers.edit")} />
        </div>
      </Card>

      <Card>
        <CardHead title="Install the widget" after={!cloud && <Pill ring ringFill>Recommended</Pill>} />
        <div className="card-body col gap-4">
          <p className="text-md muted note">
            Add this tag to pages where customers are signed in. Your server signs a short-lived token for each customer.
          </p>

          <Snippet title="Install snippet" code={s.install} />
          <WidgetStatus initial={workspace.widgetFirstPingAt?.toISOString() ?? null} />

          <p className="text-sm muted note">
            Sign the token with HS256: <span className="mono">iss</span> is your workspace slug (<span className="mono">{workspace.slug}</span>), <span className="mono">sub</span> the customer&apos;s email, <span className="mono">account_name</span> their company, and <span className="mono">exp</span> about an hour out. Add <span className="mono">arr</span>, what that company pays you a year in dollars, to fill its ARR.
          </p>
          <SigningExamples examples={s.signing} />

          <p className="text-sm muted note">
            Sign-in or sign-out without a page load:
          </p>
          <Snippet title="Sign in, refresh, sign out" code={s.session} />
          <p className="text-sm muted note">
            Optional on the tag: <span className="mono">data-app-version</span> sends your build with each new request (it shows in the request&apos;s Details), and <span className="mono">data-locale</span> sets the widget&apos;s language, ahead of the page&apos;s and the browser&apos;s.
          </p>

          <SecretReveal isAdmin={may(user, "connections.manage")} />
        </div>
      </Card>

      {!cloud && (
        <Card>
          <CardHead title="Development snippet" after={<Pill ring>Self-host only</Pill>} />
          <div className="card-body col gap-4">
            <p className="text-md muted note">
              Takes identity from <span className="mono">data-*</span> attributes, so anyone can impersonate a customer. Do not use it in production.
            </p>

            <Snippet title="Unsigned snippet" code={s.dev} />

            <a
              href={`/widget-demo.html?ws=${encodeURIComponent(workspace.slug)}&email=customer@example.com&account=${encodeURIComponent(TEST_CUSTOMER_ACCOUNT)}&name=Customer`}
              target="_blank"
              rel="noreferrer"
              className="text-sm"
              style={{ color: "var(--ink)", alignSelf: "flex-start" }}
            >
              Open the demo embed →
            </a>
          </div>
        </Card>
      )}

      <Card id="mobile-sdks">
        <CardHead title="Mobile apps" after={<Pill ring>iOS · Android · React Native · Flutter</Pill>} />
        <div className="card-body col gap-4">
          <p className="text-md muted note">
            Reports wait on the phone until there is a network. Each one carries the device, OS and app version.
          </p>
          <MobileSdks sdks={s.mobile} />
          <PushKey projectId={push?.projectId ?? null} broken={!!push?.brokenAt} canEdit={may(user, "connections.manage")} />
        </div>
      </Card>

      <Card>
        <CardHead title="Coexisting with another chat widget" after={<Pill ring>Intercom · Zendesk · …</Pill>} />
        <div className="card-body col gap-4">
          <p className="text-md muted note">
            Hide the tab in <a href="/settings/branding" style={{ color: "var(--ink)" }}>Look and feel</a>, or per page:
          </p>

          <Snippet title="Hidden launcher snippet" code={s.hidden} />


          <Snippet title="Your own button" code={s.api} />
          <Snippet title="From Intercom" code={s.intercom} />
          <Snippet title="From Zendesk" code={s.zendesk} />

        </div>
      </Card>

      {(inboundDomain || !cloud) && (
        <Card>
          <CardHead
            title="Email"
            after={inboundDomain ? <Pill ring ringFill>Configured</Pill> : <Pill ring>Not configured</Pill>}
          />
          <div className="card-body col gap-4">
            {captureAddress && (
              <div className="col gap-2">
                <Snippet title="Forwarding address" code={captureAddress} />
                <p className="text-sm muted note">
                  Forwarded emails wait in the Inbox, under Not a request yet.
                </p>
              </div>
            )}

            <p className="text-md muted note">
              {inboundDomain
                ? "Customers can reply to notification emails."
                : "Not set up. Notification emails go out from a noreply address."}
            </p>

            {/* Env var names and webhook steps are for whoever runs the
                server: admins only, like Settings, Connections. */}
            {!cloud && may(user, "connections.manage") && (
              <div className="col gap-3">
                <span className="eyebrow">Server setup (self-host)</span>
                {inboundDomain ? (
                  <>
                    <p className="text-sm note">
                      Point your mail provider&apos;s inbound webhook at <span className="mono">{s.origin}/api/v1/inbound/reply</span> for replies and <span className="mono">{s.origin}/api/v1/inbound/email</span> for forwarded mail. The Reply-To header on every notification is{" "}
                      <span className="mono">reply+&lt;shortId&gt;.&lt;token&gt;@{inboundDomain}</span>.
                      {!captureAddress && <> Set <span className="mono">CRUMB_INBOUND_SECRET</span> to get a forwarding address.</>}
                    </p>
                    <Snippet
                      title="Test the reply webhook"
                      code={`curl -X POST ${s.origin}/api/v1/inbound/reply \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer $CRUMB_INBOUND_SECRET" \\
  -d '{
    "to": "reply+FB-1.<token>@${inboundDomain}",
    "from": "customer@acme.com",
    "text": "Looking forward to it. Any ETA?"
  }'`}
                    />
                  </>
                ) : (
                  <p className="text-sm note">
                    Set <span className="mono">CRUMB_INBOUND_DOMAIN</span> (e.g. <span className="mono">reply.yourdomain.com</span>) and <span className="mono">CRUMB_INBOUND_SECRET</span> in the dashboard&apos;s env, then have your mail provider POST inbound messages as JSON to <span className="mono">{s.origin}/api/v1/inbound/reply</span> (replies) and <span className="mono">{s.origin}/api/v1/inbound/email</span> (forwarded mail). The secret signs your capture address and protects both endpoints via <span className="mono">Authorization: Bearer …</span>.
                  </p>
                )}
              </div>
            )}
          </div>
        </Card>
      )}
    </>
  );
}
