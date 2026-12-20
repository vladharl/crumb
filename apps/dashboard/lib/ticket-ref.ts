// Parse what a teammate pastes to link an existing ticket: a Linear, Jira or
// GitHub issue URL, or a bare key (ENG-42) when exactly one of Linear and Jira
// is connected. Pure, so it is unit-tested on its own.

export type ParsedTicketRef =
  | { provider: "linear"; key: string }
  | { provider: "jira"; key: string; site: string | null }
  | { provider: "github"; repo: string; number: number };

const KEY = /^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/;

export function parseTicketRef(input: string, connected: { linear: boolean; jira: boolean }): ParsedTicketRef | null {
  const raw = input.trim();
  if (!raw) return null;
  if (KEY.test(raw.toUpperCase()) && !raw.includes("/")) {
    if (connected.linear === connected.jira) return null; // ambiguous, or neither
    return connected.linear ? { provider: "linear", key: raw.toUpperCase() } : { provider: "jira", key: raw.toUpperCase(), site: null };
  }
  if (!URL.canParse(raw)) return null;
  const u = new URL(raw);
  if (u.protocol !== "https:") return null;
  const parts = u.pathname.split("/").filter(Boolean);
  if (u.hostname === "linear.app" && parts[1] === "issue" && parts[2] && KEY.test(parts[2].toUpperCase())) {
    return { provider: "linear", key: parts[2].toUpperCase() };
  }
  if (u.hostname === "github.com" && parts.length >= 4 && (parts[2] === "issues" || parts[2] === "pull") && /^\d+$/.test(parts[3])) {
    return { provider: "github", repo: `${parts[0]}/${parts[1]}`, number: Number(parts[3]) };
  }
  // Jira: /browse/KEY, or a board or list URL with ?selectedIssue=KEY.
  const key = parts[0] === "browse" && parts[1] ? parts[1] : u.searchParams.get("selectedIssue");
  if (key && KEY.test(key.toUpperCase())) return { provider: "jira", key: key.toUpperCase(), site: u.origin };
  return null;
}
