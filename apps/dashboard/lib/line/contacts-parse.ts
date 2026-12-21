// Pure helpers for Crumb Line contacts: phone numbers, the placeholder email
// a phone-only person gets, and pulling an email or a number out of a message.

// "+15551234567". A 10-digit number is read as US/Canada (+1). Anything else
// needs its country code. Null when it can't be a phone number.
export function normalizePhone(raw: string): string | null {
  const trimmed = raw.trim();
  const plus = trimmed.startsWith("+") || trimmed.startsWith("00");
  const digits = trimmed.replace(/\D/g, "").replace(/^00/, "");
  if (plus) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

// account_users.email is required and unique per workspace. Someone known only
// by phone gets this address on the reserved .invalid domain (RFC 2606), which
// the email door (lib/email.ts deliver) refuses to send to.
export function phonePlaceholderEmail(phone: string): string {
  return `phone${phone.replace(/\D/g, "")}@line.invalid`;
}

// A web visitor who never gave a contact.
export function visitorPlaceholderEmail(conversationId: string): string {
  return `visitor-${conversationId.replace(/-/g, "").slice(0, 16)}@line.invalid`;
}

export function isPlaceholderEmail(email: string): boolean {
  return /@line\.invalid$/i.test(email);
}

const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
// A run of digits with the usual separators, 10 to 15 digits long.
const PHONE_IN_TEXT = /(?:\+|00)?\d[\d\s().-]{8,20}\d/g;

// The first email address or phone number someone typed, if any.
export function extractContact(text: string): { email?: string; phone?: string } {
  const out: { email?: string; phone?: string } = {};
  const email = text.match(EMAIL_IN_TEXT)?.[0];
  if (email) out.email = email.toLowerCase();
  for (const m of text.matchAll(PHONE_IN_TEXT)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) continue;
    const phone = normalizePhone(m[0]);
    if (phone) { out.phone = phone; break; }
  }
  return out;
}

// Two letters for the avatar.
export function initialsOf(name: string): string {
  return name.split(/\s+|@/).filter(Boolean).slice(0, 2).map(s => s[0]?.toUpperCase() ?? "").join("").slice(0, 4) || "?";
}

// How the team names someone in Crumb Line: their name, else the name they
// typed, else a real email, else the number.
export function whoLabel(r: { name: string | null; email: string | null; phone: string | null; visitor: { name?: string } | null }): string {
  if (r.name && r.name !== "Visitor") return r.name;
  if (r.visitor?.name) return r.visitor.name;
  if (r.email && !isPlaceholderEmail(r.email)) return r.email;
  if (r.phone) return r.phone;
  return "Visitor";
}
