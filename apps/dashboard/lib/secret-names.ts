// The names the widget and its recorder redact before sending
// (apps/widget/src/redact.ts; a unit test holds the two together). Matched
// lowercased with separators stripped, so access_token, accessToken and
// X-Api-Key all hit.
// ponytail: errs toward redacting (author, zipcode); an innocently named secret still lands.
const SECRET_PARAM = /pass|pwd|secret|token|auth|key$|code$|credential|signature|session|cookie|jwt|csrf|xsrf|otp|verifier|cvv|cvc|ssn|cardnumber|^(sig|sid|pin)$/;

export function isSecretKey(k: string): boolean {
  let name = k;
  try { name = decodeURIComponent(k.replace(/\+/g, " ")); } catch { /* malformed escape: match it raw */ }
  return SECRET_PARAM.test(name.toLowerCase().replace(/[^a-z0-9]/g, ""));
}

// Secret-looking key=value pairs (query, fragment, ;matrix, form body).
export function redactPairs(s: string): string {
  return s.replace(/(^|[?#&;])([^=&#;?]*)=([^&#;?]*)/g, (m, sep: string, k: string) => (isSecretKey(k) ? `${sep}${k}=[redacted]` : m));
}
