"use client";

import { useSyncExternalStore } from "react";
import { formatDate, formatDateTime, formatTime, gmailTime } from "@/lib/timefmt";

const never = () => () => {};

/** False on the server and in the first paint, true once the reader's time zone counts. */
export const useHere = () => useSyncExternalStore(never, () => true, () => false);

/**
 * A date in the reader's own time zone. The server doesn't know that zone, so
 * the first paint reads the calendar in UTC on both sides and the reader's day
 * follows right after. Plain formatDate in a client component would differ
 * between the two near midnight, and React then draws the whole page again. In
 * a server component it would read the server's clock for everyone.
 *
 * `time` adds the time, "only" leaves out the date, and "today" is the time for
 * today and the date before that.
 */
export function LocalDate({ at, time = false, className }: { at: string | Date; time?: boolean | "only" | "today"; className?: string }) {
  const utc = !useHere();
  const text = time === "today" ? gmailTime(at, new Date(), utc)
    : time === "only" ? formatTime(at, { utc })
    : time ? formatDateTime(at, { utc }) : formatDate(at, { utc });
  return <time className={className} dateTime={new Date(at).toISOString()} suppressHydrationWarning={time === "today"}>{text}</time>;
}
