// Matches an outside customer record (a Stripe customer, an Intercom company)
// to a Crumb account, for the ARR sources in lib/arr-sources.ts. Pure: the
// caller loads accounts and people once and asks for every record.
//
// In order, the first that finds exactly one account wins:
//   email   the record's email is one of the account's people
//   domain  the record's email or website domain is the work domain of one
//           account's people (free-mail domains never match by domain)
//   name    the names match, ignoring case, punctuation and a company suffix
// Two accounts sharing a domain or a name is no match: a wrong ARR is worse
// than a missing one, and the record lands in "Not matched" for a person.

export const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com",
  "me.com", "proton.me", "protonmail.com", "aol.com", "live.com", "msn.com", "gmx.com",
  "mail.com", "yandex.com", "zoho.com", "hey.com", "fastmail.com",
]);

export type MatchKind = "email" | "domain" | "name";
export type MatchResult = { accountId: string; match: MatchKind } | null;

const SUFFIX = /\b(incorporated|inc|llc|l\.l\.c|ltd|limited|co|corp|corporation|company|gmbh|ag|sa|sas|bv|plc|pty)\b\.?$/;

export function nameKey(name: string | null | undefined): string {
  let n = (name ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").trim();
  n = n.replace(/[,.]+\s*$/, "");
  for (let i = 0; i < 2; i++) n = n.replace(/[\s,]+$/, "").replace(SUFFIX, "").trim();
  return n.replace(/[^a-z0-9]+/g, "");
}

export function emailDomain(email: string | null | undefined): string | null {
  const d = email?.trim().toLowerCase().split("@")[1];
  return d && d.includes(".") ? d : null;
}

// "https://www.acme.com/pricing" → "acme.com".
export function websiteDomain(url: string | null | undefined): string | null {
  const m = /^(?:[a-z]+:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i.exec(url?.trim() ?? "");
  return m ? m[1]!.toLowerCase() : null;
}

export type MatchIndex = {
  byEmail: Map<string, string>;
  byDomain: Map<string, Set<string>>;
  byName: Map<string, Set<string>>;
};

export function buildMatchIndex(
  accounts: Array<{ id: string; name: string }>,
  people: Array<{ accountId: string; email: string }>,
): MatchIndex {
  const byEmail = new Map<string, string>();
  const byDomain = new Map<string, Set<string>>();
  const byName = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, id: string) => {
    if (!k) return;
    const s = m.get(k) ?? new Set<string>();
    s.add(id);
    m.set(k, s);
  };
  for (const a of accounts) add(byName, nameKey(a.name), a.id);
  for (const p of people) {
    const e = p.email.trim().toLowerCase();
    byEmail.set(e, p.accountId);
    const d = emailDomain(e);
    if (d && !FREE_MAIL.has(d)) add(byDomain, d, p.accountId);
  }
  return { byEmail, byDomain, byName };
}

const only = (s: Set<string> | undefined) => (s && s.size === 1 ? [...s][0]! : null);

export function matchAccount(
  index: MatchIndex,
  record: { email?: string | null; website?: string | null; name?: string | null },
): MatchResult {
  const email = record.email?.trim().toLowerCase();
  if (email) {
    const id = index.byEmail.get(email);
    if (id) return { accountId: id, match: "email" };
  }
  for (const d of [emailDomain(email), websiteDomain(record.website)]) {
    if (!d || FREE_MAIL.has(d)) continue;
    const id = only(index.byDomain.get(d));
    if (id) return { accountId: id, match: "domain" };
  }
  const id = only(index.byName.get(nameKey(record.name)));
  return id ? { accountId: id, match: "name" } : null;
}
