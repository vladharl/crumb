// The languages Crumb speaks to a vendor's customers: the public pages (ideas,
// roadmap, changelog), the emails customers get, and the widget. The
// dashboard itself stays English.
//
// A tag is matched exactly, then by its parent ("pt-BR" reads as pt,
// "fr-CA" has its own table that falls back to fr). Anything else is English.

export const LOCALES = ["en", "es", "fr", "fr-CA", "pt", "de", "ja", "zh"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

// Each language named in itself, for the language menus.
export const LOCALE_NAMES: Record<Locale, string> = {
  en: "English",
  es: "Español",
  fr: "Français",
  "fr-CA": "Français (Canada)",
  pt: "Português",
  de: "Deutsch",
  ja: "日本語",
  zh: "中文",
};

const KNOWN = new Map(LOCALES.map(l => [l.toLowerCase(), l]));

// One tag ("pt-BR", "fr_CA", "zh-Hans-CN") to a supported locale, or null.
export function matchLocale(raw: string | null | undefined): Locale | null {
  let tag = "";
  try { tag = Intl.getCanonicalLocales((raw ?? "").trim().replace(/_/g, "-") || [])[0] ?? ""; } catch { return null; }
  for (let k = tag.toLowerCase(); k; k = k.slice(0, Math.max(0, k.lastIndexOf("-")))) {
    const hit = KNOWN.get(k);
    if (hit) return hit;
  }
  return null;
}

// The first tag we have a table for, else `fallback`.
export function pickLocale(tags: ReadonlyArray<string | null | undefined>, fallback: Locale = DEFAULT_LOCALE): Locale {
  for (const t of tags) {
    const hit = matchLocale(t);
    if (hit) return hit;
  }
  return fallback;
}

// An Accept-Language header's tags, most wanted first ("fr-CA,fr;q=0.9,en;q=0.5").
export function acceptLanguageTags(header: string | null | undefined): string[] {
  if (!header) return [];
  return header.split(",")
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map(p => p.trim()).find(p => p.startsWith("q="));
      return { tag: (tag ?? "").trim(), q: q ? Number(q.slice(2)) || 0 : 1, i };
    })
    .filter(x => x.tag && x.tag !== "*" && x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i)
    .map(x => x.tag);
}

// A stored value (workspace default, customer's language) read back safely.
export const cleanLocale = (v: unknown): Locale | null => (typeof v === "string" ? matchLocale(v) : null);

// Plural pick for the languages here: ja and zh have one form, the rest
// one/other (fr treats 0 and 1 as one).
export function plural(locale: Locale, n: number, one: string, other: string): string {
  return new Intl.PluralRules(locale).select(n) === "one" ? one : other;
}

// The language a customer's email goes out in: theirs if on file, else the
// workspace's default for customers, else English.
export const customerLocale = (theirs: string | null | undefined, workspaceDefault?: string | null): Locale =>
  cleanLocale(theirs) ?? cleanLocale(workspaceDefault) ?? DEFAULT_LOCALE;
