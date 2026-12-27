"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LineLang } from "@/lib/line/strings";

type Msg = { id: string; from: "you" | "assistant" | "team"; body: string; at: string };
type Status = "assistant" | "person" | "closed";

const UI: Record<LineLang, { placeholder: string; send: string; sending: string; person: (n: string) => string; assistant: string; you: string; team: (n: string) => string; error: string; start: string; title: (n: string) => string }> = {
  en: { placeholder: "Type here, in any language", send: "Send", sending: "Sending", person: n => `A person from ${n} has this conversation.`, assistant: "Assistant", you: "You", team: n => n, error: "That didn't go through. Try again.", start: "New conversation", title: n => `Talk to ${n}` },
  es: { placeholder: "Escriba aquí, en cualquier idioma", send: "Enviar", sending: "Enviando", person: n => `Una persona de ${n} tiene esta conversación.`, assistant: "Asistente", you: "Usted", team: n => n, error: "No se envió. Inténtelo de nuevo.", start: "Nueva conversación", title: n => `Hable con ${n}` },
  pt: { placeholder: "Escreva aqui, em qualquer idioma", send: "Enviar", sending: "Enviando", person: n => `Uma pessoa da ${n} está com esta conversa.`, assistant: "Assistente", you: "Você", team: n => n, error: "Não foi enviado. Tente de novo.", start: "Nova conversa", title: n => `Fale com a ${n}` },
  fr: { placeholder: "Écrivez ici, dans n'importe quelle langue", send: "Envoyer", sending: "Envoi", person: n => `Une personne de ${n} suit cette conversation.`, assistant: "Assistant", you: "Vous", team: n => n, error: "Le message n'est pas parti. Réessayez.", start: "Nouvelle conversation", title: n => `Parlez à ${n}` },
};

// `embed`: inside the talk.js panel on the vendor's own site (a frame), with
// tighter spacing. The conversation is the same one either way.
export function TalkClient({ slug, name, lang, embed = false }: { slug: string; name: string; lang: LineLang; embed?: boolean }) {
  const t = UI[lang];
  const key = `crumb-line:${slug}`;
  const api = `/api/v1/line/${encodeURIComponent(slug)}`;
  const [token, setToken] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [status, setStatus] = useState<Status>("assistant");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const apply = (r: { token?: string; status?: Status; messages?: Msg[] }) => {
    if (r.token) { setToken(r.token); try { localStorage.setItem(key, r.token); } catch { /* private mode */ } }
    if (r.status) setStatus(r.status);
    if (r.messages) setMessages(r.messages);
  };

  const post = useCallback(async (body: Record<string, unknown>) => {
    const res = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lang: navigator.language, ...body }) });
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  }, [api]);

  // Resume the visitor's conversation, or start one (which shows the greeting).
  useEffect(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem(key); } catch { /* private mode */ }
    (async () => {
      if (saved) {
        const res = await fetch(`${api}?token=${encodeURIComponent(saved)}`).catch(() => null);
        if (!res) { setToken(saved); setError(true); return; }
        if (res.ok) { apply({ token: saved, ...(await res.json()) }); return; }
      }
      try { apply(await post({})); } catch { setError(true); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Look for the team's replies (they answer on the request): every few
  // seconds while a person has it, less often otherwise, never in a hidden tab.
  useEffect(() => {
    if (!token) return;
    const id = setInterval(async () => {
      if (document.visibilityState !== "visible" || busy) return;
      const res = await fetch(`${api}?token=${encodeURIComponent(token)}`).catch(() => null);
      if (res?.ok) apply(await res.json());
    }, status === "person" ? 5000 : 20000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, status, api, busy]);

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [messages.length, busy]);

  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(false);
    setMessages(m => [...m, { id: `local-${Date.now()}`, from: "you", body, at: new Date().toISOString() }]);
    setText("");
    try { apply(await post({ token: token ?? undefined, text: body })); }
    catch { setError(true); setText(body); setMessages(m => m.filter(x => !x.id.startsWith("local-"))); }
    finally { setBusy(false); box.current?.focus(); }
  };

  const restart = () => {
    try { localStorage.removeItem(key); } catch { /* private mode */ }
    setToken(null); setMessages([]); setStatus("assistant");
    post({}).then(apply).catch(() => setError(true));
  };

  return (
    <main lang={lang} className={embed ? "talk talk-embed" : "talk"}>
      <header className="talk-head">
        <h1>{t.title(name)}</h1>
        {status === "person" && <p role="status">{t.person(name)}</p>}
      </header>
      <section className="talk-log" aria-live="polite" aria-label={t.title(name)}>
        {messages.map(m => (
          <div key={m.id} className={`talk-msg talk-${m.from}`}>
            <span className="talk-by">{m.from === "you" ? t.you : m.from === "team" ? t.team(name) : t.assistant}</span>
            {m.body}
          </div>
        ))}
        {busy && <div className="talk-msg talk-assistant talk-typing" aria-label={t.sending}><span /><span /><span /></div>}
        <div ref={end} />
      </section>
      <form className="talk-form" onSubmit={e => { e.preventDefault(); void send(); }}>
        <textarea ref={box} value={text} rows={2} maxLength={2000} placeholder={t.placeholder} aria-label={t.placeholder}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} />
        <button type="submit" disabled={busy || !text.trim()}>{busy ? t.sending : t.send}</button>
      </form>
      {error && <p role="alert" className="talk-error">{t.error}</p>}
      {status === "closed" && <button className="talk-restart" onClick={restart}>{t.start}</button>}
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
    </main>
  );
}

// Big type and big targets: many people who use this are on a phone, older,
// or reading in a second language.
const CSS = `
.talk { min-height: 100dvh; max-width: 640px; margin: 0 auto; padding: 24px 16px 16px; display: flex; flex-direction: column; gap: 14px; font-size: 18px; }
.talk-head h1 { font-size: 26px; line-height: 1.2; margin: 0; }
.talk-head p { margin: 6px 0 0; font-size: 16px; color: var(--mute); }
.talk-log { flex: 1; display: flex; flex-direction: column; gap: 12px; }
.talk-msg { max-width: 85%; padding: 12px 14px; border-radius: 16px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
.talk-by { display: block; font-size: 13px; color: var(--mute); margin-bottom: 2px; }
.talk-you { align-self: flex-end; background: var(--text); color: var(--cream); border-bottom-right-radius: 4px; }
.talk-you .talk-by { color: inherit; opacity: .7; }
.talk-assistant, .talk-team { align-self: flex-start; background: var(--surface-2); border-bottom-left-radius: 4px; }
.talk-typing { display: flex; gap: 5px; padding: 16px; }
.talk-typing span { width: 7px; height: 7px; border-radius: 50%; background: var(--mute); animation: talkdot 1s infinite ease-in-out; }
.talk-typing span:nth-child(2) { animation-delay: .15s; } .talk-typing span:nth-child(3) { animation-delay: .3s; }
@keyframes talkdot { 0%, 80%, 100% { opacity: .25; } 40% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .talk-typing span { animation: none; opacity: .6; } }
.talk-form { position: sticky; bottom: 0; display: flex; gap: 8px; align-items: flex-end; padding: 10px 0 calc(10px + env(safe-area-inset-bottom)); background: var(--bg, var(--cream)); }
.talk-form textarea { flex: 1; font: inherit; font-size: 18px; padding: 12px 14px; border-radius: 14px; border: 1px solid var(--hair-strong); background: var(--surface); color: var(--text); resize: none; min-height: 52px; }
.talk-form button, .talk-restart { font: inherit; font-size: 18px; font-weight: 600; min-height: 52px; padding: 0 20px; border-radius: 14px; border: 0; background: var(--text); color: var(--cream); cursor: pointer; }
.talk-form button:disabled { opacity: .4; cursor: default; }
.talk-error { color: var(--err-text); margin: 0; font-size: 16px; }
.talk-restart { align-self: center; }
.talk-embed { padding: 16px 14px 8px; font-size: 17px; gap: 12px; }
.talk-embed .talk-head h1 { font-size: 20px; }
`;
