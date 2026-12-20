import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accountUsers } from "@crumb/db";
import { normalizeLang } from "@/lib/email/customer-i18n";

// Saves the language each contact reads customer emails in, matched by email
// (case ignored). An empty language clears it (back to per-request picking).
// A language Crumb doesn't write counts as invalid and changes nothing.
export async function setContactLangs(
  workspaceId: string,
  rows: Array<{ email: unknown; language: unknown }>,
): Promise<{ updated: number; unknown: number; invalid: number }> {
  const want = new Map<string, string | null>();
  let invalid = 0;
  for (const r of rows) {
    const email = typeof r.email === "string" ? r.email.trim().toLowerCase() : "";
    if (!email.includes("@")) { invalid++; continue; }
    const blank = r.language == null || (typeof r.language === "string" && !r.language.trim());
    const lang = blank ? null : normalizeLang(r.language);
    if (!blank && !lang) { invalid++; continue; }
    want.set(email, lang);
  }
  if (!want.size) return { updated: 0, unknown: 0, invalid };
  const emails = [...want.keys()];
  const found = await db.select({ id: accountUsers.id, email: accountUsers.email, locale: accountUsers.locale })
    .from(accountUsers)
    .where(and(eq(accountUsers.workspaceId, workspaceId), inArray(sql`lower(${accountUsers.email})`, emails)));
  const seen = new Set<string>();
  let updated = 0;
  // Group by target language: one UPDATE per language.
  const byLang = new Map<string | null, string[]>();
  for (const f of found) {
    const e = f.email.toLowerCase();
    seen.add(e);
    const lang = want.get(e) ?? null;
    if ((f.locale ?? null) === lang) continue;
    byLang.set(lang, [...(byLang.get(lang) ?? []), f.id]);
  }
  for (const [lang, ids] of byLang) {
    for (let i = 0; i < ids.length; i += 1000) {
      const part = ids.slice(i, i + 1000);
      await db.update(accountUsers).set({ locale: lang }).where(inArray(accountUsers.id, part));
      updated += part.length;
    }
  }
  return { updated, unknown: emails.filter(e => !seen.has(e)).length, invalid };
}
