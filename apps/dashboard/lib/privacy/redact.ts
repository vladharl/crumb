// PII and card-number redaction for customer text, run before the text is
// stored or sent to AI (lib/privacy/policy redactForWorkspace). Pure, so the
// unit tests and every intake path share one set of patterns.
//
// Each kind swaps a match for a fixed marker, so a reader still sees that
// something was there:
//   card   13 to 19 digits (spaces or dashes allowed) that pass the Luhn check
//          and start and run like a real card (CARD_ISSUERS), so order numbers
//          and timestamps stay
//   ssn    US social security numbers written 123-45-6789
//   bank   IBANs that pass the mod-97 check, and digits after a label such as
//          "account number", "acct #" or "routing"
//   email  email addresses
//   phone  phone numbers with 10 to 15 digits
//   phi    the 18 HIPAA Safe Harbor identifiers (lib/privacy/phi): names,
//          dates, addresses, record numbers and the rest. Enterprise only
//          (lib/privacy/phi-gate); set from the Health information card.
// ponytail: patterns, not a model. A number written in words, or a bank
// account number with no label, stays.

import { redactPhi } from "./phi";

export const REDACT_KINDS = ["card", "ssn", "bank", "email", "phone", "phi"] as const;
// The kinds the Redaction card lists. "phi" has a card of its own.
export const BASIC_REDACT_KINDS = ["card", "ssn", "bank", "email", "phone"] as const;
export type RedactKind = (typeof REDACT_KINDS)[number];

export const REDACT_MARKERS: Record<RedactKind, string> = {
  card: "[card number removed]",
  ssn: "[SSN removed]",
  bank: "[bank number removed]",
  email: "[email removed]",
  phone: "[phone removed]",
  phi: "[PHI removed]",
};

export function isRedactKind(k: unknown): k is RedactKind {
  return typeof k === "string" && (REDACT_KINDS as readonly string[]).includes(k);
}

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = ch >= "A" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const c of v) rem = (rem * 10 + (c.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Digit groups joined by single spaces or dashes. Not touching a letter or a
// decimal point on either side; a full stop after the last digit is fine.
const DIGIT_RUN = /(?<!\w|\d\.)\d+(?:[ -]\d+)*(?!\w|\.\d)/g;
// How a card is written inside a longer run: unbroken, 4-4-4-4 (and 3 more for
// 19 digits), or 4-6-5 and 4-6-4.
const CARD_SHAPE = /^(?:\d{13,19}|\d{4}(?:[ -]\d{4}){3}(?:[ -]\d{3})?|\d{4}[ -]\d{6}[ -]\d{4,5})$/;
// Issuer prefixes with the lengths they come in, from the issuing-network table
// at https://en.wikipedia.org/wiki/Payment_card_number. The Luhn check alone
// passes one number in ten.
const CARD_ISSUERS = new RegExp(`^(?:${[
  "4(?:\\d{12}|\\d{15}|\\d{18})",                                    // Visa
  "5[1-5]\\d{14}",                                                    // Mastercard
  "(?:222[1-9]|22[3-9]\\d|2[3-6]\\d\\d|27[01]\\d|2720)\\d{12}",     // Mastercard
  "3[47]\\d{13}",                                                     // American Express
  "3[0689]\\d{12,17}",                                                // Diners Club
  "35\\d{14,17}",                                                     // JCB, RuPay, LankaPay
  "31\\d{17}",                                                        // China T-Union
  "(?:5[06-8]|6\\d)\\d{11,17}",                                       // Maestro, Discover, UnionPay, RuPay, Verve
  "220[0-5]\\d{12,15}",                                               // Mir, BORICA
  "(?:8[12]\\d\\d|8600|9860|9792|9704|1946)\\d{12}",                 // RuPay, Uzcard, Humo, Troy, Napas, GPN
  "9704\\d{15}",                                                      // Napas
  "1\\d{14}",                                                         // UATP
].join("|")})$`);

function isCard(written: string): boolean {
  const digits = written.replace(/[ -]/g, "");
  return CARD_ISSUERS.test(digits) && luhnValid(digits);
}

// Swaps the cards in one digit run. The whole run may be a card in any
// grouping. If not, look inside it, since an expiry date, a security code or
// another number can sit right beside the card ("4242 4242 4242 4242 12/27").
function swapCards(run: string, swap: () => string): string {
  if (run.length < 13) return run;
  if (isCard(run)) return swap();
  const parts = run.split(/([ -])/); // group, separator, group, ...
  let out = "";
  for (let i = 0; i < parts.length; i += 2) {
    let end = -1;
    // A card is at most five groups; the longest match wins.
    for (let j = Math.min(i + 8, parts.length - 1); j >= i && end < 0; j -= 2) {
      const written = parts.slice(i, j + 1).join("");
      if (CARD_SHAPE.test(written) && isCard(written)) end = j;
    }
    if (end >= 0) { out += swap(); i = end; } else out += parts[i];
    out += parts[i + 1] ?? "";
  }
  return out;
}

const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g;
const BANK_LABELED = /\b(account|acct|routing|aba|sort code|bsb)(\s*(?:no\.?|number|num|#))?(\s*[:#]?\s*)(\d[\d -]{4,20}\d)/gi;
const SSN = /(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/g;
const PHONE = /(?<![\w+])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]?\d{3,4}(?![\w])/g;

export type RedactResult = { text: string; count: number; kinds: RedactKind[] };

export function redactText(text: string, kinds: readonly string[] | null | undefined): RedactResult {
  const on = new Set((kinds ?? []).filter(isRedactKind));
  if (!text || on.size === 0) return { text, count: 0, kinds: [] };
  let count = 0;
  const hit = new Set<RedactKind>();
  let out = text;
  const swap = (kind: RedactKind) => () => { count++; hit.add(kind); return REDACT_MARKERS[kind]; };

  if (on.has("email")) out = out.replace(EMAIL, swap("email"));
  if (on.has("card")) out = out.replace(DIGIT_RUN, (run) => swapCards(run, swap("card")));
  if (on.has("bank")) {
    out = out.replace(IBAN, (m) => {
      if (!ibanValid(m)) return m;
      count++; hit.add("bank");
      return REDACT_MARKERS.bank;
    });
    out = out.replace(BANK_LABELED, (_m, label: string, suffix: string | undefined, sep: string) => {
      count++; hit.add("bank");
      return `${label}${suffix ?? ""}${sep}${REDACT_MARKERS.bank}`;
    });
  }
  if (on.has("ssn")) out = out.replace(SSN, swap("ssn"));
  if (on.has("phone")) {
    out = out.replace(PHONE, (m) => {
      const n = m.replace(/\D/g, "").length;
      if (n < 10 || n > 15) return m;
      count++; hit.add("phone");
      return REDACT_MARKERS.phone;
    });
  }
  // Last, so a card number is still called a card number.
  if (on.has("phi")) {
    const p = redactPhi(out);
    if (p.count) { out = p.text; count += p.count; hit.add("phi"); }
  }
  return { text: out, count, kinds: [...hit] };
}
