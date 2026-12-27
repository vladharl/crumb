"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTransition } from "@/lib/use-save";
import { Btn, Field } from "@crumb/ui";
import { resendSignup, startSignup } from "./actions";
import { useBadge } from "@/components/badge/BadgeFrame";
import css from "@/components/badge/badge.module.css";
import { TurnstileWidget } from "./TurnstileWidget";

type Details = { workspaceName: string; adminName: string; adminEmail: string };

export function SignupForm({ turnstileSiteKey, carry, source, problem, expired }: {
  turnstileSiteKey?: string | null;
  // Where the visitor came from (lib/growth signupSource), re-checked on the server.
  source?: string | null;
  // A pricing CTA's ?plan=&interval= or an AI app's ?next= (vetted by the page), carried into the emailed link.
  carry: Record<string, string>;
  // What went wrong with the link the visitor came from, if anything did.
  problem?: string | null;
  // A signup whose link expired: it prefills the form, and one click sends a fresh link.
  expired?: Details;
}) {
  const [workspaceName, setWorkspaceName] = useState(expired?.workspaceName ?? "");
  const [adminName, setAdminName] = useState(expired?.adminName ?? "");
  const [adminEmail, setAdminEmail] = useState(expired?.adminEmail ?? "");
  const [agreed, setAgreed] = useState(false);
  const [view, setView] = useState<"form" | "sent" | "expired">(expired ? "expired" : "form");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Bumped after each submit. Turnstile tokens are single-use, so a retry or a
  // second address needs a fresh one.
  const [attempt, setAttempt] = useState(0);
  const [pending, startTransition] = useTransition();
  const emailInput = useRef<HTMLInputElement>(null);

  // The badge beside the form carries what they type.
  const setBadge = useBadge();
  useEffect(() => setBadge({ name: adminName, company: workspaceName }), [setBadge, adminName, workspaceName]);

  const resend = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await resendSignup({ workspaceName, adminEmail, ...carry });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setView("sent");
      setNotice("Sent it again. It can take a minute to show up.");
    });
  };

  const editEmail = () => {
    setError(null);
    setNotice(null);
    setView("form");
    // The form was only hidden, so the field is there to focus once it shows.
    requestAnimationFrame(() => {
      emailInput.current?.focus();
      emailInput.current?.select();
    });
  };

  return (
    <>
      {view !== "form" && (
        <div className={css.steps}>
          <div className={css.head}>
            <h1>{view === "expired" ? "That link expired." : "Check your email."}</h1>
            <p>
              {view === "expired" ? (
                <>
                  No need to start over. We kept your details for{" "}
                  <strong>{workspaceName}</strong>, so one click sends a fresh link
                  to <strong>{adminEmail}</strong>.
                </>
              ) : (
                <>
                  We sent a link to <strong>{adminEmail.trim()}</strong>. Open it to finish
                  creating your workspace and sign in.
                </>
              )}
            </p>
          </div>

          {notice && <p role="status">{notice}</p>}
          {error && <div className={css.error} role="alert">{error}</div>}

          <div className={css.row}>
            <Btn type="button" lg={view === "expired"} variant={view === "expired" ? "primary" : undefined} onClick={resend} disabled={pending}>
              {pending ? "Sending…" : view === "expired" ? "Send a new link" : "Resend the link"}
            </Btn>
            <Btn type="button" variant="ghost" onClick={editEmail} disabled={pending}>
              Use a different email
            </Btn>
          </div>
        </div>
      )}

      {/* Hidden rather than unmounted while the panel shows: Turnstile renders
          its widget once per page load, and "Use a different email" needs it. */}
      <div className={css.steps} hidden={view !== "form"}>
        <div className={css.head}>
          <h1>Start free.</h1>
          <p>Already have a workspace? <a href={carry.next ? `/login?next=${encodeURIComponent(carry.next)}` : "/login"}>Sign in</a></p>
        </div>
        {problem && <div className={css.error} role="alert">{problem}</div>}
        <form
          className={css.steps}
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            const form = new FormData(e.currentTarget);
            startTransition(async () => {
              const res = await startSignup(form);
              setAttempt((n) => n + 1);
              if (!res.ok) {
                setError(res.error);
                return;
              }
              setView("sent");
            });
          }}
        >
          <Field label="Your name" htmlFor="signup-name">
            <input
              id="signup-name"
              name="adminName"
              required
              autoFocus={!expired}
              autoComplete="name"
              className="input"
              placeholder="Jane Doe"
              value={adminName}
              onChange={e => setAdminName(e.target.value)}
              disabled={pending}
            />
          </Field>

          <Field label="Work email" htmlFor="signup-email">
            <input
              ref={emailInput}
              id="signup-email"
              name="adminEmail"
              type="email"
              required
              autoComplete="email"
              className="input"
              placeholder="you@acme.com"
              value={adminEmail}
              onChange={e => setAdminEmail(e.target.value)}
              disabled={pending}
            />
          </Field>

          <Field label="Workspace name" htmlFor="signup-workspace">
            <input
              id="signup-workspace"
              name="workspaceName"
              required
              autoComplete="organization"
              className="input"
              placeholder="Acme Inc."
              value={workspaceName}
              onChange={e => setWorkspaceName(e.target.value)}
              disabled={pending}
            />
          </Field>

          {Object.entries(carry).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          {source && <input type="hidden" name="source" value={source} />}

          <TurnstileWidget siteKey={turnstileSiteKey} resetKey={attempt} />

          <label className={css.terms}>
            <input
              type="checkbox"
              name="acceptedTerms"
              checked={agreed}
              onChange={e => setAgreed(e.target.checked)}
              disabled={pending}
            />
            <span>
              I agree to the{" "}
              <a href="https://crumb.localhostlabs.net/terms" target="_blank" rel="noopener noreferrer">Terms of Service</a>
              {" "}and{" "}
              <a href="https://crumb.localhostlabs.net/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a>.
            </span>
          </label>

          {error && view === "form" && <div className={css.error} role="alert">{error}</div>}

          <Btn variant="primary" lg full disabled={pending || !agreed}>
            {pending ? "Sending confirmation…" : "Create workspace"}
          </Btn>
        </form>
      </div>
    </>
  );
}

// The confirm step on /signup?token=…. A plain POST form, so it works before
// hydration too; once hydrated, the button locks after the first press so a
// double click doesn't land on "already used".
export function ConfirmSignup({ token, carry, children }: {
  token: string;
  carry: Record<string, string>;
  children: ReactNode;
}) {
  const [sending, setSending] = useState(false);
  return (
    <form method="post" action="/signup/verify" className={css.steps} onSubmit={() => setSending(true)}>
      {children}
      <input type="hidden" name="token" value={token} />
      {Object.entries(carry).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <Btn type="submit" variant="primary" lg full disabled={sending}>
        {sending ? "Creating your workspace…" : "Create workspace"}
      </Btn>
    </form>
  );
}
