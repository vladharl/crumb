// talk.js: a "Talk to us" button for the vendor's public site that opens the
// Crumb Line chat (/<slug>/talk/embed) in a panel. No sign-in, no form: for
// customers who would never fill one in. Separate from widget.js, which is
// for signed-in users of the vendor's app.
//
//   <script src="https://<crumb host>/talk.js" data-workspace="southbeam" async></script>
//
// Optional: data-label="Questions?" (button text), data-color="#1f6feb"
// (button colour), data-api (the Crumb origin, when talk.js is served from
// elsewhere). window.crumbTalk.open() / .close() drive it from the page.

type Lang = "en" | "es" | "pt" | "fr";

const LABELS: Record<Lang, { open: string; close: string }> = {
  en: { open: "Talk to us", close: "Close chat" },
  es: { open: "Hable con nosotros", close: "Cerrar chat" },
  pt: { open: "Fale com a gente", close: "Fechar chat" },
  fr: { open: "Parlez-nous", close: "Fermer le chat" },
};

export function talkLang(tags: readonly string[]): Lang {
  for (const t of tags) {
    const base = t.toLowerCase().split("-")[0];
    if (base === "en" || base === "es" || base === "pt" || base === "fr") return base;
  }
  return "en";
}

// A colour the page may set: hex or rgb() only, so the attribute can't
// smuggle anything else into the stylesheet.
export function safeColor(c: string | undefined): string | null {
  if (!c) return null;
  const v = c.trim();
  return /^#[0-9a-f]{3,8}$/i.test(v) || /^rgba?\(\s*[\d.\s,%]+\)$/i.test(v) ? v : null;
}

export function embedUrl(api: string, slug: string): string {
  return `${api.replace(/\/+$/, "")}/${encodeURIComponent(slug)}/talk/embed`;
}

const CSS = (color: string) => `
:host { all: initial; }
.btn { position: fixed; right: 20px; bottom: 20px; z-index: 2147483646; display: inline-flex; align-items: center; gap: 8px;
  font: 600 17px/1 system-ui, -apple-system, "Segoe UI", sans-serif; color: #fff; background: ${color};
  border: 0; border-radius: 999px; padding: 15px 20px; min-height: 52px; cursor: pointer; box-shadow: 0 6px 24px rgba(0,0,0,.18); }
.btn:focus-visible { outline: 3px solid ${color}; outline-offset: 3px; }
.btn svg { width: 20px; height: 20px; flex-shrink: 0; }
.panel { position: fixed; right: 20px; bottom: 88px; z-index: 2147483647; width: 380px; height: min(620px, calc(100vh - 120px));
  border-radius: 18px; overflow: hidden; background: #fff; box-shadow: 0 12px 48px rgba(0,0,0,.22); display: none; }
.panel.open { display: block; }
.panel iframe { border: 0; width: 100%; height: 100%; display: block; }
@media (max-width: 520px) {
  .panel { right: 0; bottom: 0; width: 100vw; height: 100dvh; border-radius: 0; }
  .panel.open + .btn { bottom: auto; top: 10px; right: 10px; padding: 10px 14px; min-height: 44px; z-index: 2147483647; }
}
`;

const CHAT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>';

function mount(script: HTMLScriptElement | null): void {
  if (!script) return;
  const slug = script.dataset.workspace ?? "";
  if (!slug) { console.warn("[crumb] talk.js did not mount: missing data-workspace."); return; }
  if (document.querySelector("crumb-talk")) return;
  const api = script.dataset.api || new URL(script.src, location.href).origin;
  const lang = talkLang([document.documentElement.lang, ...(navigator.languages ?? [navigator.language])].filter(Boolean));
  const t = LABELS[lang];
  const label = (script.dataset.label ?? "").trim().slice(0, 40) || t.open;

  const host = document.createElement("crumb-talk");
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = CSS(safeColor(script.dataset.color) ?? "#1d1d1f");
  const panel = document.createElement("div");
  panel.className = "panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", label);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn";
  btn.setAttribute("aria-expanded", "false");
  const text = document.createElement("span");
  btn.innerHTML = CHAT_ICON;
  btn.appendChild(text);
  root.append(style, panel, btn);
  document.body.appendChild(host);

  let frame: HTMLIFrameElement | null = null;
  const set = (open: boolean, focus = true) => {
    if (open && !frame) {
      // Load the chat on first open only: a closed button costs the page nothing.
      frame = document.createElement("iframe");
      frame.src = embedUrl(api, slug);
      frame.title = label;
      frame.setAttribute("allow", "clipboard-write");
      panel.appendChild(frame);
    }
    panel.classList.toggle("open", open);
    btn.setAttribute("aria-expanded", String(open));
    text.textContent = open ? t.close : label;
    if (!open && focus) btn.focus();
  };
  set(false, false);
  btn.addEventListener("click", () => set(!panel.classList.contains("open")));
  document.addEventListener("keydown", e => { if (e.key === "Escape" && panel.classList.contains("open")) set(false); });
  // Escape pressed inside the chat frame never reaches this page, so the
  // button (always visible, also over the full-screen phone panel) closes it.
  (window as unknown as { crumbTalk: { open(): void; close(): void } }).crumbTalk = { open: () => set(true), close: () => set(false) };
}

if (typeof document !== "undefined") {
  // currentScript is only set while this file first runs, so read it now.
  const script = (document.currentScript as HTMLScriptElement | null)
    ?? Array.from(document.scripts).reverse().find(s => s.src.includes("talk.js"))
    ?? null;
  if (document.body) mount(script);
  else document.addEventListener("DOMContentLoaded", () => mount(script));
}
