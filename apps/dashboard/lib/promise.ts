// "I'll write here when it's live": what a teammate told a customer they would
// do, kept as a reminder on the request. It comes back under Waiting on you
// when the day arrives or the work ships. Pure and client-safe.

import { formatDate } from "./timefmt";

/** "ship", or the day as YYYY-MM-DD. */
export type PromiseOn = string;

const DAY = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** A day is stored at noon UTC, so it reads as the same date in most zones. */
export const dayToDate = (day: string): Date => new Date(`${day}T12:00:00.000Z`);

/** A choice from the browser, or null when it isn't one. */
export function cleanPromise(v: unknown): PromiseOn | null {
  if (v === "ship") return v;
  return typeof v === "string" && DAY_RE.test(v) && !Number.isNaN(dayToDate(v).getTime()) && dayOf(dayToDate(v).getTime()) === v ? v : null;
}

export function promiseLabel(on: PromiseOn, now = new Date()): string {
  return on === "ship" ? "When it ships" : formatDate(dayToDate(on), { now, utc: true });
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WILL = /\b(i|we)(['’]ll| will)\b/i;
const SHIPS = /\b(when|once|as soon as|the moment|the minute)\b[^.!?\n]{0,40}\b(live|ships?|shipped|released?|out|ready|fixed|available|lands?)\b/i;
const BACK = /\b(get back to you|let you know|write (back|here|again|to you)|update you|keep you (posted|updated)|follow up|come back to you|report back)\b/i;

/**
 * The reminder a reply asks for, read from its words, or null. It only fills
 * in the menu, where the teammate sees it before sending and can change it.
 */
export function guessPromise(text: string, now = Date.now()): PromiseOn | null {
  for (const s of text.split(/(?<=[.!?])\s+|\n/)) {
    if (!WILL.test(s)) continue;
    if (SHIPS.test(s)) return "ship";
    if (!BACK.test(s)) continue;
    if (/\btomorrow\b/i.test(s)) return dayOf(now + DAY);
    const inN = s.match(/\bin (a|one|two|three|\d{1,2}) (day|week)s?\b/i);
    if (inN) {
      const n = { a: 1, one: 1, two: 2, three: 3 }[inN[1]!.toLowerCase()] ?? Number(inN[1]);
      return dayOf(now + n * (inN[2]!.toLowerCase() === "week" ? 7 : 1) * DAY);
    }
    const wd = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}\\b`, "i").test(s));
    if (wd >= 0) return dayOf(now + (((wd - new Date(now).getUTCDay() + 6) % 7) + 1) * DAY);
    return dayOf(now + 7 * DAY);
  }
  return null;
}
