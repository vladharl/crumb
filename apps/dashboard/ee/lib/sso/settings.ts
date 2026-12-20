// Licensed under the Business Source License 1.1 (see ee/LICENSE).
//
// Input checks for the SSO settings page (pure, so they're unit-tested).

// A PEM or bare base64 X.509 certificate, kept as bare base64.
export function cleanCert(v: string): string | null {
  const b = v.replace(/-----(BEGIN|END) CERTIFICATE-----/g, "").replace(/\s+/g, "");
  return b.length > 200 && /^[A-Za-z0-9+/]+={0,2}$/.test(b) ? b : null;
}

// Mail providers anyone can sign up with: no workspace may own them.
const PUBLIC_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "mail.com", "yandex.com", "zoho.com"]);

// A company email domain, or null for a malformed or public-mail one.
export function normalizeDomain(v: string): string | null {
  const d = v.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");
  if (!/^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)) return null;
  return PUBLIC_MAIL.has(d) ? null : d;
}
