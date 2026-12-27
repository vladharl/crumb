"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useTransition } from "@/lib/use-save";
import { Btn, Field } from "@crumb/ui";
import { useBadge } from "@/components/badge/BadgeFrame";
import css from "@/components/badge/badge.module.css";
import { requestMagicLink } from "./actions";

// dana.whitfield@acme.com reads "Dana Whitfield" and "acme.com" on the badge.
function whoIs(email: string) {
  const [box = "", company = ""] = email.trim().split("@");
  const name = box.split("+")[0].split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  return { name, company };
}

// `next` is the page to land on after signing in (already sanitized);
// `stdoutHint` is true only on a self-host that has no email provider yet;
// `problem` is what went wrong with the link or sign-in they came from.
export function LoginForm({ next, stdoutHint, problem, children }: { next: string | null; stdoutHint: boolean; problem: string | null; children: ReactNode }) {
  const [typed, setTyped] = useState("");
  const [state, setState] = useState<
    | { kind: "idle" }
    | { kind: "sent"; email: string }
    | { kind: "password"; email: string }
    | { kind: "error"; message: string }
  >({ kind: "idle" });
  const [pending, startTransition] = useTransition();

  // The badge beside the form carries what they type.
  const setBadge = useBadge();
  useEffect(() => setBadge(whoIs(typed)), [setBadge, typed]);

  if (state.kind === "sent") {
    return (
      <div className={css.steps}>
        <div className={css.head}>
          <h1>Check your email.</h1>
          <p>
            If <strong>{state.email}</strong> is on a Crumb workspace, a link is on its way. Open it on the same device to sign in.
          </p>
        </div>
        {stdoutHint && (
          <p>
            This server can't send email yet, so the link is in its logs: <span className="mono">docker compose logs dashboard</span>.
          </p>
        )}
        <div className={css.row}>
          <Btn type="button" onClick={() => setState({ kind: "idle" })}>Use a different email</Btn>
        </div>
      </div>
    );
  }

  if (state.kind === "password") {
    return (
      <form key="password" method="post" action="/login/review" className={css.steps}>
        <h1>Welcome back.</h1>
        <input type="hidden" name="email" value={state.email} />
        {next && <input type="hidden" name="next" value={next} />}
        <Field label="Password" htmlFor="login-password">
          <input id="login-password" name="password" type="password" required autoFocus autoComplete="current-password" className="input" />
        </Field>
        <Btn variant="primary" lg full>Sign in</Btn>
      </form>
    );
  }

  return (
    <form
      className={css.steps}
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const email = String(form.get("email") ?? "");
        setState({ kind: "idle" }); // clears aria-invalid, so a repeat error shakes again
        startTransition(async () => {
          const res = await requestMagicLink(form);
          // A company domain with single sign-on goes to its identity provider.
          if (res.ok && res.sso) window.location.assign(res.sso);
          else if (res.ok && res.password) setState({ kind: "password", email });
          else if (res.ok) setState({ kind: "sent", email });
          else setState({ kind: "error", message: res.error });
        });
      }}
    >
      <div className={css.head}>
        <h1>Welcome back.</h1>
        <p>{children}</p>
      </div>
      {problem && state.kind !== "error" && <div className={css.error} role="alert">{problem}</div>}
      {next && <input type="hidden" name="next" value={next} />}

      <Field label="Work email" htmlFor="login-email">
        <input
          id="login-email"
          name="email"
          type="email"
          required
          autoFocus
          autoComplete="email"
          className="input"
          placeholder="you@acme.com"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          aria-invalid={state.kind === "error" ? true : undefined}
          disabled={pending}
        />
      </Field>

      {state.kind === "error" && (
        <div className={css.error} role="alert">{state.message}</div>
      )}

      <Btn variant="primary" lg full disabled={pending}>
        {pending ? "Sending…" : "Email me a link"}
      </Btn>
    </form>
  );
}

// The button on /login/continue. A plain form POST, so it works without
// JavaScript; with it, the button locks after the first press, because a
// second POST would find the link already used.
export function ContinueForm({ token, next }: { token: string; next: string | null }) {
  const [sent, setSent] = useState(false);
  return (
    <form method="post" action="/login/verify" className={css.steps} onSubmit={() => setSent(true)}>
      <input type="hidden" name="token" value={token} />
      {next && <input type="hidden" name="next" value={next} />}
      <Btn variant="primary" lg full disabled={sent}>
        {sent ? "Signing in…" : "Continue to Crumb"}
      </Btn>
    </form>
  );
}
