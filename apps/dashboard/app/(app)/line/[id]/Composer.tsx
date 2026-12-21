"use client";

import { useState, useTransition } from "react";
import { errorMessage } from "@/lib/action-error";
import { changeConversation, replyInConversation } from "../actions";
import s from "../line.module.css";

// The teammate's side: reply to the customer (it goes out on the channel they
// used), take the conversation from the assistant, give it back, or close it.
export function Composer({ id, status, canAct, channel }: { id: string; status: string; canAct: boolean; channel: string }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!canAct) return null;

  const send = () => start(async () => {
    setError(null);
    const r = await replyInConversation(id, text);
    if (r.ok) setText("");
    else setError(errorMessage(r.error));
  });
  const move = (to: "open" | "human" | "closed") => start(async () => {
    setError(null);
    const r = await changeConversation(id, to);
    if (!r.ok) setError(errorMessage(r.error));
  });

  return (
    <div className={s.composer}>
      <textarea className={s.textarea} aria-label="Reply to the customer" placeholder={channel === "web" ? "Reply. They see it in their chat." : "Reply to the customer"}
        value={text} onChange={e => setText(e.target.value)} disabled={pending} maxLength={2000} />
      <div className="row gap-2" style={{ flexWrap: "wrap", alignItems: "center" }}>
        <button className="btn primary sm" onClick={send} disabled={pending || !text.trim()}>Send</button>
        {status === "open" && <button className="btn sm" onClick={() => move("human")} disabled={pending}>Take over from the assistant</button>}
        {status === "human" && <button className="btn sm" onClick={() => move("open")} disabled={pending}>Give back to the assistant</button>}
        {status !== "closed" && <button className="btn sm ghost" onClick={() => move("closed")} disabled={pending}>Close</button>}
        {error && <span role="alert" className="text-sm" style={{ color: "var(--err-text)" }}>{error}</span>}
      </div>
    </div>
  );
}
