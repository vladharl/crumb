// Colors and words for the ready-made screens. No React Native imports, so it
// is tested in any JS runtime. The iOS, Android and Flutter SDKs follow the same rules.
import { CrumbError } from "./core";
import { STRINGS } from "./strings";

export type Look = { fill: string; onFill: string; ground: string; card: string; ink: string; muted: string; line: string; alert: string; mark: string };

// Stored for every workspace that never picked a color (the widget has the same rule).
const STOCK = "#2F5BFF";
const GREEN = "#1D5540";

function hex(s?: string | null): string | null {
  let h = s?.trim().replace(/^#/, "") ?? "";
  if (!s?.trim().startsWith("#")) return null;
  if (h.length === 3) h = [...h].map(c => c + c).join("");
  return /^[0-9a-f]{6}$/i.test(h) ? `#${h.toUpperCase()}` : null;
}

export function contrast(a: string, b: string): number {
  const lum = (c: string) => [1, 3, 5].reduce((sum, at, i) => {
    const v = parseInt(c.slice(at, at + 2), 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][i]! * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function lookOf(accent: string | null | undefined, dark: boolean): Look {
  const own = hex(accent);
  const picked = !own || own === STOCK ? GREEN : own;
  const ground = dark ? "#151816" : "#FFFFFF";
  const ink = dark ? "#EDEFEA" : "#18211C";
  // A color that would vanish on this ground gives way to the ink.
  const fill = contrast(picked, ground) >= 1.25 ? picked : ink;
  const card = dark ? "#212622" : "#F3F4F1";
  return {
    fill, onFill: contrast("#FFFFFF", fill) >= 4.5 ? "#FFFFFF" : "#18211C",
    ground, card, ink,
    muted: dark ? "#A3ABA5" : "#5F6862", line: dark ? "#333A35" : "#DFE2DD", alert: dark ? "#F08A95" : "#B3283A",
    // The unread mark: the fill, unless that is hard to see on a card.
    mark: contrast(fill, card) >= 3 ? fill : ink,
  };
}

export type Words = { tag: string; t: (key: string) => string; error: (e: unknown) => string };

// The words for a language tag ("pt-BR", then "pt", then English).
export function wordsOf(tag: string): Words {
  let k = tag.replace(/_/g, "-").toLowerCase();
  let found: string | undefined;
  while (k && !found) {
    found = Object.keys(STRINGS).find(x => x.toLowerCase() === k);
    k = k.slice(0, Math.max(0, k.lastIndexOf("-")));
  }
  const table = STRINGS[found ?? "en"]!;
  const t = (key: string) => table[key] ?? STRINGS.en![key] ?? key;
  const error = (e: unknown) => {
    const code = e instanceof CrumbError ? e.code : "";
    if (code === "offline") return t("errOffline");
    if (code === "submitter_blocked") return t("errBlocked");
    if (code === "file_too_large") return t("errTooBig");
    if (code === "missing_body") return t("errNoBody");
    if (code === "not_identified" || code.startsWith("jwt_")) return t("errSignIn");
    return t("errServer");
  };
  return { tag: found ?? "en", t, error };
}
