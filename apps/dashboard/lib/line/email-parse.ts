// Pure helpers for Crumb Line by email (no server imports, unit-tested).

// Mail no person wrote: bounces, out-of-office, list mail, no-reply senders.
// The assistant never answers these, so two robots can't write to each other.
export function isAutoMail(m: { from: string; subject?: string | null; headers?: Record<string, string> | null }): boolean {
  const h: Record<string, string> = {};
  for (const [k, v] of Object.entries(m.headers ?? {})) h[k.toLowerCase()] = String(v ?? "").toLowerCase();
  if (h["auto-submitted"] && h["auto-submitted"] !== "no") return true;
  if (/^(bulk|junk|list|auto_reply)$/.test(h["precedence"] ?? "")) return true;
  if (h["x-autoreply"] || h["x-autorespond"] || h["list-id"] || h["list-unsubscribe"]) return true;
  const local = m.from.toLowerCase().split("@")[0] ?? "";
  if (/^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce[s]?|notifications?)([+.-].*)?$/.test(local)) return true;
  const subject = (m.subject ?? "").toLowerCase();
  return /^(auto(matic)?[ -]?reply|out of (the )?office|undeliverable|delivery status notification|respuesta autom|r[ée]ponse automatique|resposta autom)/.test(subject.trim());
}

// What the customer said, from one email: the subject (unless it's only a
// "Re:") above the body. Empty when there's nothing to read.
export function lineEmailText(subject: string | null | undefined, body: string): string {
  const s = (subject ?? "").replace(/^\s*((re|fwd?|aw|sv|rv|enc)\s*:\s*)+/i, "").trim();
  const b = body.trim();
  if (!s) return b;
  if (!b) return s;
  return b.toLowerCase().startsWith(s.toLowerCase()) ? b : `${s}\n\n${b}`;
}

// The email's whole answer: the AI disclosure first on a new conversation,
// then the assistant's lines, each its own paragraph.
export function lineEmailBody(lines: string[], disclosure: string | null): string {
  return [disclosure, ...lines].filter((l): l is string => !!l && !!l.trim()).join("\n\n");
}
