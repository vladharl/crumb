"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTransition } from "@/lib/use-save";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Dropdown } from "@crumb/ui";
import { similarPosts } from "@/lib/portal/moderation";
import { PORTAL_SORTS } from "@/lib/portal/config";
import { usePublicForm } from "../usePublicForm";
import { comment, postIdea, requestSignIn, signOut, vote, type FormResult } from "./actions";
import type { Locale } from "@/lib/i18n/locales";
import { publicStrings } from "@/lib/i18n/public";

function Submit({ label, pendingLabel, pending }: { label: string; pendingLabel?: string; pending: boolean }) {
  return <button className="btn primary" disabled={pending}>{pending ? pendingLabel ?? label : label}</button>;
}

function Status({ id, state }: { id: string; state: FormResult }) {
  return (
    <p id={id} role="status" className="text-xs" style={{ margin: 0, color: state && !state.ok ? "var(--err-text)" : "var(--text)" }}>
      {state?.message}
    </p>
  );
}

// Board and sort, each one dropdown, plus a search box. Changes go to the URL,
// so a filtered list can be shared.
export function IdeasControls({ boards, locale }: { boards: Array<{ id: string; name: string }>; locale: Locale }) {
  const t = publicStrings(locale);
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [, start] = useTransition();
  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value); else next.delete(key);
    start(() => router.replace(`${path}${next.size ? `?${next}` : ""}`, { scroll: false }));
  };
  useEffect(() => {
    const t = setTimeout(() => { if ((params.get("q") ?? "") !== q.trim()) set("q", q.trim() || null); }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  return (
    <div className="row gap-2 portal-controls" style={{ flexWrap: "wrap" }}>
      <input
        className="input"
        type="search"
        placeholder={t.searchIdeas}
        aria-label={t.searchIdeas}
        value={q}
        onChange={e => setQ(e.target.value)}
        style={{ flex: "1 1 200px", minWidth: 0 }}
      />
      {boards.length > 0 && (
        <Dropdown
          ariaLabel={t.board}
          value={params.get("board") ?? ""}
          onChange={v => set("board", v || null)}
          options={[{ value: "", label: t.allBoards }, ...boards.map(b => ({ value: b.id, label: b.name }))]}
        />
      )}
      <Dropdown
        ariaLabel={t.sort}
        value={params.get("sort") ?? "top"}
        onChange={v => set("sort", v === "top" ? null : v)}
        options={PORTAL_SORTS.map(s => ({ value: s.value, label: t.sorts[s.value] }))}
      />
    </div>
  );
}

// The vote box. Signed out, it opens the sign-in form instead.
export function VoteButton({ slug, itemId, votes, voted, signedIn, locale }: {
  slug: string; itemId: string; votes: number; voted: boolean; signedIn: boolean; locale: Locale;
}) {
  const t = publicStrings(locale);
  const [state, setState] = useState({ votes, voted });
  const [busy, setBusy] = useState(false);
  useEffect(() => setState({ votes, voted }), [votes, voted]);
  const onClick = async () => {
    if (!signedIn) { document.getElementById("portal-signin")?.setAttribute("open", ""); document.getElementById("portal-signin-email")?.focus(); return; }
    if (busy) return;
    setBusy(true);
    // Shown at once; the server's count replaces it.
    setState(s => ({ voted: !s.voted, votes: s.votes + (s.voted ? -1 : 1) }));
    const r = await vote(slug, itemId).catch(() => ({ error: "failed" }));
    if ("error" in r) setState({ votes, voted });
    else setState(r);
    setBusy(false);
  };
  return (
    <button
      type="button"
      className={`portal-vote${state.voted ? " on" : ""}`}
      aria-pressed={state.voted}
      aria-label={t.voteLabel(state.voted, state.votes)}
      onClick={onClick}
    >
      <svg aria-hidden width="12" height="8" viewBox="0 0 12 8"><path d="M1 7l5-5 5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      <span>{state.votes}</span>
    </button>
  );
}

// Email sign-in, in a disclosure the vote buttons open.
export function SignIn({ slug, base, next, expired, github, locale }: { slug: string; base: string; next: string; expired: boolean; github?: boolean; locale: Locale }) {
  const t = publicStrings(locale);
  const { state, pending, form: post } = usePublicForm(requestSignIn, expired ? { ok: false, message: t.linkExpired } : null, locale);
  const id = useId();
  return (
    <details id="portal-signin" className="card portal-signin" open={expired || undefined}>
      <summary className="btn">{t.signInSummary}</summary>
      <form {...post} className="col gap-3" style={{ marginTop: 12 }}>
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="next" value={next} />
        <input type="hidden" name="locale" value={locale} />
        <div className="row gap-2 portal-signin-fields" style={{ flexWrap: "wrap" }}>
          <input className="input" name="name" placeholder={t.yourName} aria-label={t.yourName} maxLength={80} autoComplete="name" style={{ flex: "1 1 160px", minWidth: 0 }} />
          <input id="portal-signin-email" className="input" name="email" type="email" required placeholder={t.emailPlaceholder} aria-label={t.email} maxLength={254} autoComplete="email" aria-describedby={`${id}-s`} style={{ flex: "2 1 220px", minWidth: 0 }} />
          <Submit pending={pending} label={t.emailMeLink} pendingLabel={t.sending} />
        </div>
        <Status id={`${id}-s`} state={state} />
        {github && (
          <a className="btn" href={`${base}/ideas/auth/github?next=${encodeURIComponent(next)}`} style={{ alignSelf: "flex-start", textDecoration: "none", gap: 8 }}>
            <svg aria-hidden width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>
            {t.signInGithub}
          </a>
        )}
      </form>
    </details>
  );
}

export function SignedInAs({ slug, name, locale }: { slug: string; name: string; locale: Locale }) {
  const [pending, start] = useTransition();
  const t = publicStrings(locale);
  return (
    <p className="text-sm muted" style={{ margin: 0 }}>
      {t.signedInAs(name)}{" "}
      <button type="button" className="link-btn" disabled={pending} onClick={() => start(() => signOut(slug))}>{t.signOut}</button>
    </p>
  );
}

// "Post an idea": a disclosure with the form. While the title is typed, ideas
// that look the same show above the button, so people vote before posting a
// duplicate.
export function PostIdea({ slug, base, boards, posts, held, locale }: {
  locale: Locale;
  slug: string;
  base: string;
  boards: Array<{ id: string; name: string }>;
  posts: Array<{ shortId: string; title: string; body: string; votes: number }>;
  held: boolean;
}) {
  const { state, pending, form: post } = usePublicForm(postIdea, null, locale);
  const t = publicStrings(locale);
  const [title, setTitle] = useState("");
  const [board, setBoard] = useState<string>("");
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  const matches = useMemo(() => similarPosts(title, posts), [title, posts]);
  useEffect(() => {
    if (state?.ok) { form.current?.reset(); setTitle(""); }
  }, [state]);
  return (
    <details className="card portal-post" open={state?.ok === false || undefined}>
      <summary className="btn primary">{t.postIdea}</summary>
      <form ref={form} {...post} className="col gap-3" style={{ marginTop: 12 }}>
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="locale" value={locale} />
        <input type="hidden" name="board" value={board} />
        <input
          className="input"
          name="title"
          required
          maxLength={160}
          placeholder={t.titlePlaceholder}
          aria-label={t.titleLabel}
          value={title}
          onChange={e => setTitle(e.target.value)}
        />
        {matches.length > 0 && (
          <div className="col gap-2" aria-live="polite">
            <p className="eyebrow" style={{ margin: 0 }}>{t.alreadyPosted}</p>
            {matches.map(m => (
              <Link key={m.shortId} href={`${base}/ideas/${m.shortId}`} className="portal-match">
                <span className="portal-match-votes">{m.votes}</span>
                <span>{m.title}</span>
              </Link>
            ))}
          </div>
        )}
        <textarea className="input" name="body" rows={4} maxLength={5000} placeholder={t.detailsPlaceholder} aria-label={t.detailsLabel} />
        <div className="row gap-2" style={{ flexWrap: "wrap", justifyContent: "space-between" }}>
          {boards.length > 0 ? (
            <Dropdown
              ariaLabel={t.board}
              value={board}
              onChange={setBoard}
              placeholder={t.pickBoard}
              options={[{ value: "", label: t.noBoard }, ...boards.map(b => ({ value: b.id, label: b.name }))]}
            />
          ) : <span />}
          <Submit pending={pending} label={t.post} pendingLabel={t.posting} />
        </div>
        {held && !state && <p className="text-xs muted" style={{ margin: 0 }}>{t.heldNote}</p>}
        <Status id={`${id}-s`} state={state} />
      </form>
    </details>
  );
}

export function CommentForm({ slug, itemId, shortId, locale }: { slug: string; itemId: string; shortId: string; locale: Locale }) {
  const { state, pending, form: post } = usePublicForm(comment, null, locale);
  const t = publicStrings(locale);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  useEffect(() => { if (state?.ok) form.current?.reset(); }, [state]);
  return (
    <form ref={form} {...post} className="col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="item" value={itemId} />
      <input type="hidden" name="shortId" value={shortId} />
      <input type="hidden" name="locale" value={locale} />
      <textarea className="input" name="body" rows={3} required maxLength={3000} placeholder={t.addComment} aria-label={t.commentLabel} aria-describedby={`${id}-s`} />
      <div className="row" style={{ justifyContent: "flex-end" }}><Submit pending={pending} label={t.commentButton} pendingLabel={t.sending} /></div>
      <Status id={`${id}-s`} state={state} />
    </form>
  );
}
