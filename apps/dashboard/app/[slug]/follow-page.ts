import { NextResponse } from "next/server";
import type { Locale } from "@/lib/i18n/locales";
import { publicStrings } from "@/lib/i18n/public";
import { brandDot } from "@/lib/brand-dot";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const HEX = /^#[0-9a-f]{6}$/i;

// Crumb's paper tokens (app/globals.css), inlined: a route handler's page has
// no app shell. Same card as the customer unsubscribe page (api/v1/unsubscribe).
const CSS =
  `:root{--bg:#FAF9F4;--surface:#FFFFFF;--text:#18231D;--text-2:#37443D;--mute:rgba(24,35,29,.70);` +
  `--hair:rgba(24,35,29,.09);--focus-ring:#1D5540;--accent-soft:#E6EEDB}` +
  `*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:16px;` +
  `background:var(--bg);color:var(--text);font:13px/1.5 Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased}` +
  `main{width:380px;max-width:100%;background:var(--surface);border:1px solid var(--hair);border-radius:16px;padding:28px}` +
  `.eyebrow{margin:0 0 8px;font-size:10px;font-weight:500;letter-spacing:.14em;text-transform:uppercase;color:var(--mute)}` +
  `h1{margin:0 0 6px;font:600 20px/1.2 "Plus Jakarta Sans",system-ui,sans-serif;letter-spacing:-.015em}p{margin:0}` +
  `form{margin-top:20px}.note{margin-top:16px;font-size:12px;color:var(--mute)}a{color:var(--text)}` +
  `button{font:500 12px/1.2 Inter,system-ui,sans-serif;padding:8px 14px;border-radius:10px;cursor:pointer;` +
  `border:1px solid var(--text);background:var(--text);color:var(--bg)}button:hover{background:var(--text-2)}` +
  `:focus-visible{outline:2px solid var(--focus-ring);outline-offset:0;box-shadow:0 0 0 5px var(--accent-soft)}`;

// The small page a public follow's confirm and unsubscribe links land on, under
// the vendor's name and Branding dot. Text in, escaped here; `button` posts
// back to the same URL, `link` points somewhere on this origin.
export function followPage(o: {
  locale?: Locale;
  ws?: { name: string; accent: string };
  title: string;
  text: string;
  button?: string;
  link?: { href: string; label: string };
}, status = 200): NextResponse {
  const dot = o.ws && HEX.test(o.ws.accent) ? `<span aria-hidden=true style="color:${brandDot(o.ws.accent)}">&#9679;</span> ` : "";
  const body = `<!doctype html><html lang=${o.locale ?? "en"}><head><meta charset=utf-8>` +
    `<meta name=viewport content="width=device-width,initial-scale=1">` +
    // The URL is a capability: keep it out of search results and Referer headers.
    `<meta name=robots content=noindex><meta name=referrer content=no-referrer>` +
    `<title>${esc(o.title)}</title><style>${CSS}</style></head><body><main>` +
    (o.ws ? `<p class=eyebrow>${dot}${esc(o.ws.name)}</p>` : "") +
    `<h1>${esc(o.title)}</h1><p>${esc(o.text)}</p>` +
    (o.button ? `<form method=post><button>${esc(o.button)}</button></form>` : "") +
    (o.link ? `<p class=note><a href="${esc(o.link.href)}">${esc(o.link.label)}</a></p>` : "") +
    `</main></body></html>`;
  return new NextResponse(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

export const invalidLink = (locale: Locale = "en") => {
  const t = publicStrings(locale);
  return followPage({ locale, title: t.linkBroken, text: t.linkBrokenText }, 400);
};
