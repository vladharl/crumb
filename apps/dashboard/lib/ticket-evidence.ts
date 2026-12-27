// The evidence comment Crumb keeps current on linked Linear and Jira tickets:
// how many customers asked, their ARR, the biggest accounts and a few quotes.
// Pure (no db), so the text is unit-tested; lib/ticket-sync.ts gathers the
// numbers and posts it.
import type { EvidenceField } from "./ticket-sync-config";
import { cut } from "@/lib/cut";

export type Evidence = {
  requests: number;
  /** Customers asking and their ARR, each company once (crumb_accounts_arr). */
  customers: number;
  arrCents: number;
  accounts: Array<{ name: string; arrCents: number }>;
  quotes: Array<{ text: string; account: string }>;
  links: Array<{ shortId: string; url: string | null }>;
};

const money = (cents: number) => {
  const d = cents / 100;
  if (d >= 1_000_000) return `$${(d / 1_000_000).toFixed(d >= 10_000_000 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (d >= 1_000) return `$${Math.round(d / 1_000)}k`;
  return `$${Math.round(d)}`;
};

const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${cut(t, max - 1).trimEnd()}…` : t;
};

export const EVIDENCE_HEADING = "Customer evidence from Crumb";

// Markdown: Linear renders it, and Jira's comment gets it one line per paragraph.
export function evidenceText(e: Evidence, fields: EvidenceField[]): string {
  const on = new Set(fields);
  const lines = [`**${EVIDENCE_HEADING}** (Crumb updates this comment)`, ""];
  if (on.has("count")) {
    lines.push(`- ${e.requests} ${e.requests === 1 ? "request" : "requests"} from ${e.customers} ${e.customers === 1 ? "account" : "accounts"}`);
  }
  if (on.has("arr")) lines.push(`- ${money(e.arrCents)} ARR behind it`);
  if (on.has("accounts") && e.accounts.length) {
    const top = [...e.accounts].sort((a, b) => b.arrCents - a.arrCents).slice(0, 5);
    const more = e.accounts.length - top.length;
    const named = top.map(a => (on.has("arr") && a.arrCents ? `${a.name} (${money(a.arrCents)})` : a.name)).join(", ");
    lines.push(`- Top accounts: ${named}${more > 0 ? `, and ${more} more` : ""}`);
  }
  if (on.has("quotes") && e.quotes.length) {
    lines.push("", "Quotes:");
    for (const q of e.quotes.slice(0, 3)) {
      lines.push(on.has("accounts") ? `> "${oneLine(q.text, 200)}" (${q.account})` : `> "${oneLine(q.text, 200)}"`);
    }
  }
  const links = e.links.filter(l => l.url);
  if (links.length) lines.push("", `In Crumb: ${links.slice(0, 5).map(l => `[${l.shortId}](${l.url})`).join(", ")}`);
  return lines.join("\n");
}
