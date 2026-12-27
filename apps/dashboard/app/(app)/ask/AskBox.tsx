"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTransition } from "@/lib/use-save";
import Link from "next/link";
import { Btn, Card, Ic, Pill } from "@crumb/ui";
import { ASK_EXAMPLES, DEMO_EXAMPLES } from "@/lib/ask-questions";
import { cut } from "@/lib/cut";

function errText(code: string | undefined, status: number): string {
  switch (code) {
    case "no_data":        return "There's no feedback to search yet.";
    case "not_entitled":   return "AI features aren't enabled on this workspace.";
    case "unclear":        return "Couldn't map that to a usage metric. Try naming a tracked event, e.g. \"how many accounts used export last week?\"";
    case "demo_question":  return "The demo only answers the suggested questions above. In your own workspace you can ask anything about your feedback.";
    case "embed_failed":
    case "answer_failed":  return "Couldn't generate an answer. Try rephrasing.";
    default:               return status === 404 ? "Ask isn't available on this deployment." : "Something went wrong. Try again.";
  }
}

// notice: this month's AI-budget banner (null under 80%). capNotice: the
// "paused until" notice, swapped in when a question hits the cap. Both are
// rendered by the page (they read the plan + role on the server).
export function AskBox({ usageEnabled = false, notice, capNotice, initialQuestion, demo = false }: {
  usageEnabled?: boolean;
  /** Asked once on arrival: Insights' "Ask about this view" links here with ?q=. */
  initialQuestion?: string;
  /** The public demo: only the questions it can answer are offered. */
  demo?: boolean;
  notice?: ReactNode;
  capNotice?: ReactNode;
}) {
  // usageEnabled retained for API compatibility; routing is now server-side.
  void usageEnabled;
  const [capped, setCapped] = useState(false);
  const [q, setQ] = useState("");
  const [pending, start] = useTransition();
  const [answer, setAnswer] = useState<string | null>(null);
  const [citations, setCitations] = useState<{ shortId: string; title: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);

  const askedInitial = useRef(false);
  useEffect(() => {
    if (askedInitial.current || !initialQuestion?.trim()) return;
    askedInitial.current = true;
    ask(initialQuestion);
  }, [initialQuestion]); // eslint-disable-line react-hooks/exhaustive-deps

  function ask(question: string) {
    const trimmed = question.trim();
    if (!trimmed) return;
    setQ(trimmed);
    start(async () => {
      setError(null);
      setAnswer(null);
      setCitations([]);
      setAsked(trimmed);
      try {
        const res = await fetch("/api/v1/ask", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ question: trimmed }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (data?.error === "ai_cap_reached") setCapped(true);
          else setError(errText(data?.error, res.status));
          return;
        }
        setAnswer(typeof data.answer === "string" ? data.answer : "");
        setCitations(Array.isArray(data.citations) ? data.citations : []);
      } catch {
        setError("Something went wrong. Try again.");
      }
    });
  }

  return (
    <div className="col gap-4">
      {capped ? capNotice : notice}
      <Card>
        <div className="card-body col gap-3">
          <div className="ask-field">
            <Ic.sparkle className="ask-field-icon" />
            {/* Grows with the question: .ask-field-text::after holds the same text and sets the height. */}
            <div className="ask-field-text" data-value={q}>
              <textarea
                className="input"
                aria-label="Ask about your feedback or usage"
                placeholder="Ask a question"
                rows={1}
                enterKeyHint="send"
                value={q}
                onChange={e => setQ(e.target.value)}
                onKeyDown={e => {
                  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  ask(q);
                }}
                disabled={pending}
              />
            </div>
            <Btn sm variant="primary" onClick={() => ask(q)} disabled={pending || !q.trim()}>
              {pending ? "Thinking…" : "Ask"}
            </Btn>
          </div>
          <div className="row gap-2" style={{ flexWrap: "wrap" }}>
            {(demo ? DEMO_EXAMPLES : ASK_EXAMPLES).map(ex => (
              <button
                key={ex}
                type="button"
                className="text-xs"
                onClick={() => ask(ex)}
                disabled={pending}
                style={{
                  border: "var(--border)", borderRadius: 999, padding: "4px 10px",
                  background: "var(--surface)", color: "var(--mute)", cursor: "pointer",
                }}
              >
                {ex}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {error && (
        <Card><div className="card-body"><span className="text-sm" style={{ color: "var(--err-text)" }}>{error}</span></div></Card>
      )}

      {answer !== null && (
        <Card>
          <div className="card-body col gap-3">
            {asked && <span className="eyebrow">{asked}</span>}
            <p className="text-md" style={{ margin: 0, lineHeight: 1.65, whiteSpace: "pre-wrap" }}>{answer}</p>
            {citations.length > 0 && (
              <div className="col gap-2" style={{ borderTop: "var(--border)", paddingTop: 12 }}>
                <span className="eyebrow">Sources</span>
                <div className="row gap-2" style={{ flexWrap: "wrap" }}>
                  {citations.map(c => (
                    <Link key={c.shortId} href={`/thread/${c.shortId}`} style={{ textDecoration: "none" }}>
                      <Pill ring><span className="mono">{c.shortId}</span> · {c.title.length > 40 ? cut(c.title, 39) + "…" : c.title}</Pill>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
