import { en, type PublicStrings } from "./public-en";
import { es } from "./public-es";
import { fr, frCA } from "./public-fr";
import { pt } from "./public-pt";
import { de } from "./public-de";
import { ja } from "./public-ja";
import { zh } from "./public-zh";
import { formatDate } from "../timefmt";
import { DEFAULT_LOCALE, type Locale } from "./locales";

export type { PublicStrings };

const TABLES: Record<Locale, PublicStrings> = {
  en, es, fr, "fr-CA": { ...fr, ...frCA }, pt, de, ja, zh,
};

// The public-page and customer-email words for a locale (English when unknown).
export function publicStrings(locale: Locale | string | null | undefined): PublicStrings {
  return TABLES[(locale ?? DEFAULT_LOCALE) as Locale] ?? en;
}

// A day on the public pages: "7 Oct" in English (as before), the locale's own
// short date otherwise, with the year when it isn't this one. In UTC, so the
// server and every reader agree.
export function publicDay(locale: Locale, value: Date | string, now = new Date()): string {
  if (locale === "en") return formatDate(value, { utc: true, now });
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const year = d.getUTCFullYear() !== now.getUTCFullYear();
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" }).format(d);
}
